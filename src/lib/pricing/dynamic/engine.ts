import type { DemandLevel } from "@prisma/client";
import { parseISODate } from "@/lib/dates";
import { ENGINE_VERSION, type PricingConfig, type PricingLimits } from "./config";
import type { ActiveEvent, CompetitorInput, OccupancyInput, PaceInput } from "./signals";
import { daysBetween } from "./time";

/**
 * The dynamic pricing engine: one property, one night in, one explained
 * recommendation out. Pure and deterministic - no clock, no database. The
 * same input always gives the same output, which is what makes
 * recommendations reproducible (inputs are hashed and stored per run).
 *
 * Order of operations - the hard limits always come last, so nothing can
 * push a price past them:
 *   1. score demand from whichever signals have data
 *   2. collect the configured adjustments that apply, each with a reason
 *   3. add them up and cap the total (no blind stacking)
 *   4. base price x (1 + total)
 *   5. cap the move from the current live price
 *   6. round to the configured step
 *   7. clamp to the property's minimum and maximum
 */

export type EngineInput = {
  date: string; // YYYY-MM-DD
  asOf: string; // YYYY-MM-DD, IST "today"
  basePrice: number;
  /** Live price for this night today, if known. */
  currentPrice: number | null;
  limits: PricingLimits;
  config: PricingConfig;
  /** False when the night is booked or blocked. */
  sellable: boolean;
  lock: { price: number | null; reason: string | null } | null;
  occupancy: OccupancyInput;
  pace: PaceInput | null;
  events: ActiveEvent[];
  competitor: CompetitorInput | null;
};

export type SignalKey = "occupancy" | "pace" | "dayOfWeek" | "events" | "competitor" | "leadTime";

export type Signal = {
  key: SignalKey;
  label: string;
  /** 0-100, or null when there's no data - never treated as zero demand. */
  score: number | null;
  weight: number;
  /** Weight after redistributing the weight of missing signals. */
  effectiveWeight: number;
  detail: string;
};

export type Adjustment = {
  key: string;
  label: string;
  pct: number;
  reason: string;
};

export type Step = { label: string; price: number };

export type EngineResult = {
  engineVersion: string;
  outcome: "PRICED" | "LOCKED" | "UNAVAILABLE";
  recommendedPrice: number;
  demandScore: number;
  demandLevel: DemandLevel;
  /** null when the date is too far out for occupancy to mean anything. */
  occupancyPct: number | null;
  signals: Signal[];
  adjustments: Adjustment[];
  rawTotalPct: number;
  totalPct: number;
  steps: Step[];
  notes: string[];
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const IMPACT_SCORE: Record<ActiveEvent["impact"], number> = {
  LOW: 60,
  MEDIUM: 70,
  HIGH: 85,
  VERY_HIGH: 100,
};

const CONFIDENCE_FACTOR: Record<ActiveEvent["confidence"], number> = {
  LOW: 1 / 3,
  MEDIUM: 2 / 3,
  HIGH: 1,
};

export function demandLevelFor(score: number): DemandLevel {
  if (score < 35) return "LOW";
  if (score < 55) return "MODERATE";
  if (score < 75) return "HIGH";
  return "VERY_HIGH";
}

export function evaluate(input: EngineInput): EngineResult {
  const { config, limits } = input;
  const { adjustments: adj, thresholds: t, features } = config;
  const target = parseISODate(input.date);
  const lead = daysBetween(parseISODate(input.asOf), target);
  const dow = target.getUTCDay();
  const notes: string[] = [];

  // ── Signals ─────────────────────────────────────────────────────────────
  const dayPct = dayOfWeekPct(dow, adj);

  const occupancyKnown = lead <= t.occupancyHorizonDays || input.occupancy.occupancyPct > 0;
  const occupancyScore = occupancyKnown
    ? lead <= t.occupancyHorizonDays
      ? input.occupancy.occupancyPct
      // Far out, any booking at all is a positive sign; an empty calendar isn't negative.
      : Math.min(100, 50 + input.occupancy.occupancyPct / 2)
    : null;

  const paceRatio = input.pace
    ? input.pace.expected > 0
      ? input.pace.current / input.pace.expected
      : input.pace.current > 0 ? Infinity : 1
    : null;
  const paceScore = paceRatio === null ? null : clamp(Math.round(50 * Math.min(paceRatio, 2)), 0, 100);

  const topEvent = [...input.events].sort((a, b) => IMPACT_SCORE[b.impact] - IMPACT_SCORE[a.impact])[0];
  const eventsScore = features.eventPricing ? (topEvent ? IMPACT_SCORE[topEvent.impact] : 50) : null;

  const competitorRatio = features.competitorPricing && input.competitor
    ? input.competitor.median / input.basePrice
    : null;
  const competitorScore = competitorRatio === null ? null : clamp(Math.round(50 + (competitorRatio - 1) * 100), 0, 100);

  const leadScore = Math.min(60, 20 + Math.max(0, lead) * 2);

  const rawSignals: Omit<Signal, "effectiveWeight">[] = [
    {
      key: "occupancy",
      label: "Occupancy",
      score: occupancyScore,
      weight: config.weights.occupancy,
      detail: occupancyKnown
        ? `${input.occupancy.occupancyPct}% (portfolio ${input.occupancy.portfolioPct}% that night, this property ${input.occupancy.nearbyPct}% of nearby nights)`
        : `Too early to read - ${lead} days out, nothing booked nearby yet`,
    },
    {
      key: "pace",
      label: "Booking pace",
      score: paceScore,
      weight: config.weights.pace,
      detail: input.pace
        ? `${input.pace.current} nights sold around this date vs ${input.pace.expected} usually sold ${lead} days ahead`
        : "Not enough booking history yet",
    },
    {
      key: "dayOfWeek",
      label: "Day of week",
      score: clamp(Math.round(50 + dayPct * 2.5), 0, 100),
      weight: config.weights.dayOfWeek,
      detail: `${DAY_NAMES[dow]} night`,
    },
    {
      key: "events",
      label: "Events & holidays",
      score: eventsScore,
      weight: config.weights.events,
      detail: !features.eventPricing
        ? "Event pricing switched off"
        : topEvent
          ? input.events.map((e) => e.name).join(", ")
          : "No events on this date",
    },
    {
      key: "competitor",
      label: "Competitor prices",
      score: competitorScore,
      weight: config.weights.competitor,
      detail: !features.competitorPricing
        ? "Competitor pricing switched off"
        : input.competitor
          ? `Median of ${input.competitor.count} comparable listings: ₹${Math.round(input.competitor.median)}`
          : "Not enough recent competitor rates",
    },
    {
      key: "leadTime",
      label: "Lead time",
      score: leadScore,
      weight: config.weights.leadTime,
      detail: lead === 0 ? "Tonight" : `${lead} days away`,
    },
  ];

  // Missing signals hand their weight to the others in proportion.
  const availableWeight = rawSignals.reduce((s, x) => s + (x.score === null ? 0 : x.weight), 0);
  const signals: Signal[] = rawSignals.map((s) => ({
    ...s,
    effectiveWeight: s.score === null || availableWeight === 0 ? 0 : round2((s.weight / availableWeight) * 100),
  }));
  const demandScore = availableWeight === 0
    ? 50
    : Math.round(rawSignals.reduce((sum, s) => sum + (s.score === null ? 0 : s.score * s.weight), 0) / availableWeight);
  const demandLevel = demandLevelFor(demandScore);
  const occupancyPct = occupancyKnown ? input.occupancy.occupancyPct : null;

  const base = {
    engineVersion: ENGINE_VERSION,
    demandScore,
    demandLevel,
    occupancyPct,
    signals,
  };

  // ── Not for sale / locked ───────────────────────────────────────────────
  if (!input.sellable) {
    const price = input.currentPrice ?? input.basePrice;
    return {
      ...base,
      outcome: "UNAVAILABLE",
      recommendedPrice: price,
      adjustments: [],
      rawTotalPct: 0,
      totalPct: 0,
      steps: [{ label: "Night is booked or blocked - price left as is", price }],
      notes,
    };
  }

  if (input.lock) {
    const price = input.lock.price ?? input.currentPrice ?? input.basePrice;
    return {
      ...base,
      outcome: "LOCKED",
      recommendedPrice: price,
      adjustments: [],
      rawTotalPct: 0,
      totalPct: 0,
      steps: [{ label: `Locked${input.lock.reason ? ` - ${input.lock.reason}` : ""}`, price }],
      notes,
    };
  }

  // ── Adjustments ─────────────────────────────────────────────────────────
  const adjustments: Adjustment[] = [];
  const add = (key: string, label: string, pct: number, reason: string) => {
    if (pct !== 0) adjustments.push({ key, label, pct, reason });
  };

  add("dayOfWeek", DAY_NAMES[dow], dayPct, `${DAY_NAMES[dow]} night`);

  if (features.occupancyPricing && occupancyKnown) {
    const occ = input.occupancy.occupancyPct;
    if (occ > t.highOccupancyPct) {
      add("highOccupancy", "High occupancy", adj.highOccupancy, `Occupancy ${occ}% is above ${t.highOccupancyPct}%`);
    } else if (occ < t.lowOccupancyPct && lead <= t.lowOccupancyWithinDays) {
      add("lowOccupancy", "Low occupancy", adj.lowOccupancy, `Occupancy ${occ}% is below ${t.lowOccupancyPct}% with ${lead} days to go`);
    }
  }

  if (paceRatio !== null && paceRatio >= 1 + t.paceAboveTargetPct / 100) {
    add(
      "paceAboveTarget",
      "Booking faster than usual",
      adj.paceAboveTarget,
      Number.isFinite(paceRatio)
        ? `Pace is ${Math.round(paceRatio * 100)}% of normal for this lead time`
        : "Bookings already in where there usually are none this early",
    );
  }

  if (lead <= t.lastMinuteDays) {
    add("lastMinute", "Last-minute vacancy", adj.lastMinute, `Still empty ${lead === 0 ? "tonight" : `${lead} day${lead === 1 ? "" : "s"} out`}`);
  } else if (lead >= t.advanceBookingDays) {
    add("advanceBooking", "Advance booking", adj.advanceBooking, `${lead} days ahead`);
  }

  if (features.eventPricing && input.events.length > 0) {
    // One event counts - the strongest - so overlapping festivals don't stack.
    const strongest = [...input.events]
      .map((e) => ({ e, pct: e.adjustmentPct || adj.highDemandEvent }))
      .sort((a, b) => b.pct - a.pct)[0];
    // An event alone doesn't raise prices: it needs bookings agreeing with it.
    const supported = (occupancyScore !== null && occupancyScore >= 50) || (paceRatio !== null && paceRatio >= 1);
    let factor = CONFIDENCE_FACTOR[strongest.e.confidence];
    let why = `${strongest.e.name} (${strongest.e.confidence.toLowerCase()} confidence)`;
    if (!supported && strongest.pct > 0) {
      if (strongest.e.confidence === "HIGH") {
        factor = 0.5;
        why += " - halved until bookings confirm the demand";
      } else {
        factor = 0;
        notes.push(`${strongest.e.name}: premium held back until bookings confirm the demand`);
      }
    }
    add("event", "Local event", round2(strongest.pct * factor), why);
  }

  if (competitorRatio !== null && competitorRatio >= 1 + t.competitorHigherPct / 100) {
    add(
      "competitorHigher",
      "Market priced higher",
      adj.competitorHigher,
      `Comparable listings are ${Math.round((competitorRatio - 1) * 100)}% above our base price`,
    );
  }

  // ── Combine and guard ───────────────────────────────────────────────────
  const rawTotalPct = round2(adjustments.reduce((s, a) => s + a.pct, 0));
  const totalPct = clamp(rawTotalPct, -limits.maxDiscountPct, limits.maxPremiumPct);
  if (totalPct !== rawTotalPct) {
    notes.push(`Combined adjustment ${fmtPct(rawTotalPct)} capped at ${fmtPct(totalPct)}`);
  }

  const steps: Step[] = [{ label: "Base price", price: input.basePrice }];
  let price = input.basePrice * (1 + totalPct / 100);
  steps.push({ label: `Adjustments ${fmtPct(totalPct)}`, price: round2(price) });

  if (input.currentPrice !== null && input.currentPrice > 0) {
    const lo = input.currentPrice * (1 - limits.maxChangePct / 100);
    const hi = input.currentPrice * (1 + limits.maxChangePct / 100);
    if (price < lo || price > hi) {
      price = clamp(price, lo, hi);
      steps.push({ label: `Limited to ±${limits.maxChangePct}% of the live ₹${input.currentPrice}`, price: round2(price) });
    }
  }

  price = roundToStep(price, limits.roundingStep);
  steps.push({ label: `Rounded to nearest ₹${limits.roundingStep}`, price });

  const bounded = applyMinMax(price, limits);
  if (bounded !== price) {
    steps.push({ label: bounded > price ? `Raised to minimum ₹${limits.minPrice}` : `Lowered to maximum ₹${limits.maxPrice}`, price: bounded });
  }

  return {
    ...base,
    outcome: "PRICED",
    recommendedPrice: bounded,
    adjustments,
    rawTotalPct,
    totalPct,
    steps,
    notes,
  };
}

function dayOfWeekPct(dow: number, adj: PricingConfig["adjustments"]) {
  if (dow === 5) return adj.friday;
  if (dow === 6) return adj.saturday;
  if (dow === 0) return adj.sunday;
  return adj.weekday;
}

export function roundToStep(price: number, step: number) {
  return Math.round(price / step) * step;
}

/**
 * Hard floor and ceiling. Rounds inward to the step where it can, so a
 * ₹2,030 minimum with ₹50 steps gives ₹2,050 - never ₹2,000.
 */
export function applyMinMax(price: number, { minPrice, maxPrice, roundingStep }: PricingLimits) {
  if (price < minPrice) {
    const up = Math.ceil(minPrice / roundingStep) * roundingStep;
    return up <= maxPrice ? up : minPrice;
  }
  if (price > maxPrice) {
    const down = Math.floor(maxPrice / roundingStep) * roundingStep;
    return down >= minPrice ? down : maxPrice;
  }
  return price;
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function fmtPct(n: number) {
  return `${n > 0 ? "+" : ""}${n}%`;
}
