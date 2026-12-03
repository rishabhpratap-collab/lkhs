import { addDays, parseISODate, toISODate } from "@/lib/dates";
import type { PropertyType } from "@prisma/client";
import type { PricingConfig, PricingLimits } from "./config";
import { evaluate } from "./engine";
import {
  competitorFor, eventsFor, indexBookedNights, occupancyFor, paceFor,
  type BookedNight, type CompetitorObservation, type EventRecord,
} from "./signals";

/**
 * Replays the engine over past nights: each night is priced as if it were
 * `leadDays` before it, using only what was known on that day - bookings made
 * by then, events, and competitor rates observed by then. What happened
 * afterwards (did it sell, at what rate) is used only to score the result.
 *
 * What it can't know: how demand would have responded to different prices.
 * Comparisons with actual revenue therefore assume the same bookings would
 * have happened - useful for direction and sanity, not a forecast.
 *
 * Pure: the loader (backtest-loader.ts) fetches the data.
 */

export type BacktestProperty = {
  id: string;
  name: string;
  propertyType: PropertyType;
  maxGuests: number;
  basePrice: number;
  limits: PricingLimits;
  config: PricingConfig;
};

/** One sold night, with the room rate it actually earned. */
export type SoldNight = BookedNight & { rate: number };

export type BacktestInput = {
  from: string;
  to: string;
  leadDays: number;
  properties: BacktestProperty[];
  operatingUnits: number;
  sold: SoldNight[];
  /** Nights blocked without a booking (owner stays, maintenance). */
  blocked: { propertyId: string; date: string }[];
  events: EventRecord[];
  competitorRates: CompetitorObservation[];
};

export type BacktestNight = {
  propertyId: string;
  date: string;
  basePrice: number;
  recommended: number;
  demandScore: number;
  outcome: "SOLD" | "UNSOLD";
  actualRate: number | null;
};

export type BacktestSummary = {
  nights: number;
  sold: number;
  unsold: number;
  /** Booked before the as-of day (price already settled) or blocked - left out. */
  excluded: number;
  actualRevenue: number;
  recommendedRevenue: number;
  baseRevenue: number;
  askedMore: number;
  askedLess: number;
  avgDemandSold: number | null;
  avgDemandUnsold: number | null;
  /** Average recommendation on unsold nights relative to base (e.g. -0.08 = 8% below). */
  unsoldVsBase: number | null;
};

const TOLERANCE = 0.05;

export function runBacktest(input: BacktestInput) {
  const blocked = new Set(input.blocked.map((b) => `${b.propertyId}:${b.date}`));
  const soldByKey = new Map(input.sold.map((n) => [`${n.propertyId}:${n.date}`, n]));
  const nights: BacktestNight[] = [];
  let excluded = 0;

  const start = parseISODate(input.from);
  const end = parseISODate(input.to);

  for (let d = start; d <= end; d = addDays(d, 1)) {
    const date = toISODate(d);
    const asOf = addDays(d, -input.leadDays);
    const asOfIso = toISODate(asOf);
    // Only bookings that existed on the as-of day. Typed-in-later bookings
    // have no trustworthy booking date, so they never count as known.
    const known = indexBookedNights(input.sold.filter((n) => !n.backfilled && n.bookedAt.getTime() <= asOf.getTime() + 86_399_999));
    const observations = input.competitorRates.filter((o) => o.observedOn <= asOfIso);

    for (const p of input.properties) {
      const key = `${p.id}:${date}`;
      const sold = soldByKey.get(key);
      const alreadyBooked = sold && !sold.backfilled && sold.bookedAt.getTime() <= asOf.getTime() + 86_399_999;
      if (blocked.has(key) || alreadyBooked) {
        excluded++;
        continue;
      }

      const result = evaluate({
        date,
        asOf: asOfIso,
        basePrice: p.basePrice,
        // The live price back then isn't recorded, so the per-run change
        // limit can't be applied; every other guard is.
        currentPrice: null,
        limits: p.limits,
        config: p.config,
        sellable: true,
        lock: null,
        occupancy: occupancyFor(date, p.id, known, input.operatingUnits),
        pace: paceFor(date, asOf, known, p.config.thresholds.minPaceSample),
        events: eventsFor(date, p.propertyType, input.events),
        competitor: p.config.features.competitorPricing
          ? competitorFor(date, p.maxGuests, asOf, observations, p.config.thresholds)
          : null,
      });

      nights.push({
        propertyId: p.id,
        date,
        basePrice: p.basePrice,
        recommended: result.recommendedPrice,
        demandScore: result.demandScore,
        outcome: sold ? "SOLD" : "UNSOLD",
        actualRate: sold ? sold.rate : null,
      });
    }
  }

  return { nights, summary: summarise(nights, excluded) };
}

export function summarise(nights: BacktestNight[], excluded = 0): BacktestSummary {
  const sold = nights.filter((n) => n.outcome === "SOLD");
  const unsold = nights.filter((n) => n.outcome === "UNSOLD");
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  return {
    nights: nights.length,
    sold: sold.length,
    unsold: unsold.length,
    excluded,
    actualRevenue: sold.reduce((s, n) => s + n.actualRate!, 0),
    recommendedRevenue: sold.reduce((s, n) => s + n.recommended, 0),
    baseRevenue: sold.reduce((s, n) => s + n.basePrice, 0),
    askedMore: sold.filter((n) => n.recommended > n.actualRate! * (1 + TOLERANCE)).length,
    askedLess: sold.filter((n) => n.recommended < n.actualRate! * (1 - TOLERANCE)).length,
    avgDemandSold: avg(sold.map((n) => n.demandScore)),
    avgDemandUnsold: avg(unsold.map((n) => n.demandScore)),
    unsoldVsBase: avg(unsold.map((n) => n.recommended / n.basePrice - 1)),
  };
}
