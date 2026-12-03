import { createHash } from "node:crypto";
import type { PricingRule, PricingRunTrigger, Prisma, RecommendationStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { buildQuote } from "@/lib/pricing/engine";
import { onOperatingUnit } from "@/lib/property/back-office";
import { ENGINE_VERSION, HORIZON_DAYS, parseConfig, type PricingLimits } from "./config";
import { evaluate, type EngineInput, type EngineResult } from "./engine";
import {
  competitorFor, eventsFor, indexBookedNights, occupancyFor, paceFor,
  type BookedNight, type CompetitorObservation, type EventRecord,
} from "./signals";
import { daysBetween, todayInZone } from "./time";

/**
 * Loads everything the engine needs, prices every enabled property for the
 * next 90 nights and stores the results as a PricingRun. Nothing here
 * publishes a price: recommendations land as PENDING for a person to act on.
 *
 * No `server-only` import - the BullMQ worker (scripts/worker.ts) runs this
 * too, outside Next's bundler.
 */

/** A run still marked RUNNING after this long is assumed to have died. */
const STALE_RUN_MS = 15 * 60_000;
const PACE_HISTORY_DAYS = 190;
const COMPETITOR_LOOKBACK_DAYS = 90;
const SIGNAL_STATUSES = ["CONFIRMED", "COMPLETED"] as const;

export class PricingRunInProgressError extends Error {
  constructor() {
    super("A pricing recalculation is already running. Try again in a few minutes.");
  }
}

export type RunOptions = {
  trigger: PricingRunTrigger;
  userId?: string | null;
  /** Limit to these properties; default is every enabled property. */
  propertyIds?: string[];
  now?: Date;
};

export type RunSummary = {
  properties: number;
  nights: number;
  pending: number;
  unchanged: number;
  locked: number;
  booked: number;
  /** Nights skipped because an approval or rejection still stands. */
  held: number;
  /** Limits and config each property was priced with, for reproduction. */
  settings: Record<string, { limits: PricingLimits; config: unknown }>;
};

export async function runDynamicPricing({ trigger, userId = null, propertyIds, now = new Date() }: RunOptions) {
  const asOf = todayInZone(now);
  const horizonEnd = addDays(asOf, HORIZON_DAYS - 1);

  await db.pricingRun.updateMany({
    where: { status: "RUNNING", startedAt: { lt: new Date(now.getTime() - STALE_RUN_MS) } },
    data: { status: "FAILED", error: "Stopped responding - marked failed by a later run.", finishedAt: now },
  });
  const running = await db.pricingRun.findFirst({ where: { status: "RUNNING" }, select: { id: true } });
  if (running) throw new PricingRunInProgressError();

  const run = await db.pricingRun.create({
    data: { trigger, engineVersion: ENGINE_VERSION, asOfDate: asOf, triggeredById: userId },
  });

  try {
    const summary = await priceAll(run.id, asOf, horizonEnd, propertyIds);
    return db.pricingRun.update({
      where: { id: run.id },
      data: { status: "SUCCESS", summary: summary as unknown as Prisma.InputJsonValue, finishedAt: new Date() },
    });
  } catch (error) {
    await db.pricingRun.update({
      where: { id: run.id },
      data: {
        status: "FAILED",
        error: error instanceof Error ? error.message.slice(0, 1000) : "Unknown error",
        finishedAt: new Date(),
      },
    });
    throw error;
  }
}

async function priceAll(runId: string, asOf: Date, horizonEnd: Date, propertyIds?: string[]): Promise<RunSummary> {
  const properties = await db.property.findMany({
    where: {
      status: "ACTIVE",
      excludeFromBackOffice: false,
      pricingSettings: { enabled: true },
      ...(propertyIds ? { id: { in: propertyIds } } : {}),
    },
    include: {
      pricingSettings: true,
      units: { select: { id: true } },
      pricingRules: { where: { isActive: true } },
      dailyRates: { where: { date: { gte: asOf, lte: horizonEnd } } },
    },
  });

  const summary: RunSummary = {
    properties: properties.length, nights: 0, pending: 0, unchanged: 0, locked: 0, booked: 0, held: 0, settings: {},
  };
  if (properties.length === 0) return summary;

  const historyStart = addDays(asOf, -PACE_HISTORY_DAYS);
  const ids = properties.map((p) => p.id);

  const [operatingUnits, inventory, locks, events, competitorRates, current] = await Promise.all([
    db.unit.count({ where: { property: { excludeFromBackOffice: false, status: "ACTIVE" } } }),
    db.inventoryNight.findMany({
      where: { date: { gte: historyStart, lte: addDays(horizonEnd, 3) }, ...onOperatingUnit },
      select: {
        date: true,
        unit: { select: { propertyId: true } },
        reservation: { select: { status: true, createdAt: true, checkIn: true } },
      },
    }),
    db.priceLock.findMany({
      where: { propertyId: { in: ids }, releasedAt: null, startDate: { lte: horizonEnd }, endDate: { gte: asOf } },
      orderBy: { createdAt: "desc" },
    }),
    db.localEvent.findMany({
      where: {
        isActive: true,
        OR: [{ recurrence: "YEARLY" }, { startDate: { lte: horizonEnd }, endDate: { gte: asOf } }],
      },
    }),
    db.competitorRate.findMany({
      where: {
        stayDate: { gte: asOf, lte: horizonEnd },
        observedOn: { gte: addDays(asOf, -COMPETITOR_LOOKBACK_DAYS) },
        competitor: { isActive: true },
      },
      select: { competitorId: true, stayDate: true, observedOn: true, price: true, competitor: { select: { maxGuests: true } } },
    }),
    // The recommendation currently standing for each night, newest first.
    db.priceRecommendation.findMany({
      where: { propertyId: { in: ids }, date: { gte: asOf, lte: horizonEnd }, status: { not: "SUPERSEDED" } },
      orderBy: { createdAt: "desc" },
      select: {
        propertyId: true,
        date: true,
        status: true,
        recommendedPrice: true,
        _count: { select: { history: true } },
      },
    }),
  ]);

  const standing = new Map<string, (typeof current)[number]>();
  for (const r of current) {
    const key = `${r.propertyId}:${toISODate(r.date)}`;
    if (!standing.has(key)) standing.set(key, r);
  }

  // Every unavailable night (booked or blocked), by property.
  const unavailable = new Set(inventory.map((n) => `${n.unit.propertyId}:${toISODate(n.date)}`));

  // Sold nights feed occupancy and pace; owner blocks and payment holds don't.
  const sold: BookedNight[] = inventory
    .filter((n) => n.reservation && (SIGNAL_STATUSES as readonly string[]).includes(n.reservation.status))
    .map((n) => ({
      propertyId: n.unit.propertyId,
      date: toISODate(n.date),
      bookedAt: n.reservation!.createdAt,
      // Typed in more than a day after check-in: tells us nothing about pace.
      backfilled: n.reservation!.createdAt.getTime() > addDays(n.reservation!.checkIn, 1).getTime(),
    }));
  const byDate = indexBookedNights(sold);

  const eventRecords: EventRecord[] = events.map((e) => ({
    id: e.id,
    name: e.name,
    startDate: toISODate(e.startDate),
    endDate: toISODate(e.endDate),
    impact: e.impact,
    adjustmentPct: Number(e.adjustmentPct),
    confidence: e.confidence,
    propertyTypes: e.propertyTypes,
    recurrence: e.recurrence,
  }));

  const observations: CompetitorObservation[] = competitorRates.map((r) => ({
    competitorId: r.competitorId,
    maxGuests: r.competitor.maxGuests,
    stayDate: toISODate(r.stayDate),
    observedOn: toISODate(r.observedOn),
    price: Number(r.price),
  }));

  const asOfIso = toISODate(asOf);
  const rows: Prisma.PriceRecommendationCreateManyInput[] = [];

  for (const property of properties) {
    const settings = property.pricingSettings!;
    const config = parseConfig(settings.config);
    const limits: PricingLimits = {
      minPrice: Number(settings.minPrice),
      maxPrice: Number(settings.maxPrice),
      roundingStep: settings.roundingStep,
      maxChangePct: Number(settings.maxChangePct),
      maxPremiumPct: Number(settings.maxPremiumPct),
      maxDiscountPct: Number(settings.maxDiscountPct),
    };
    summary.settings[property.id] = { limits, config };

    const basePrice = Number(property.basePrice);
    const live = livePrices(property, asOf, HORIZON_DAYS);
    const propertyLocks = locks.filter((l) => l.propertyId === property.id);
    const units = Math.max(operatingUnits, 1);

    for (let i = 0; i < HORIZON_DAYS; i++) {
      const night = addDays(asOf, i);
      const date = toISODate(night);
      const lock = propertyLocks.find((l) => l.startDate <= night && l.endDate >= night);

      const input: EngineInput = {
        date,
        asOf: asOfIso,
        basePrice,
        currentPrice: live.get(date) ?? null,
        limits,
        config,
        sellable: !unavailable.has(`${property.id}:${date}`),
        lock: lock ? { price: lock.price === null ? null : Number(lock.price), reason: lock.reason } : null,
        occupancy: occupancyFor(date, property.id, byDate, units),
        pace: paceFor(date, asOf, byDate, config.thresholds.minPaceSample),
        events: eventsFor(date, property.propertyType, eventRecords),
        competitor: config.features.competitorPricing
          ? competitorFor(date, property.maxGuests, asOf, observations, config.thresholds)
          : null,
      };
      const result = evaluate(input);
      const status = statusFor(result, input.currentPrice);
      summary.nights++;

      // Respect decisions people have made. An approval waiting to be
      // published stands until it's published or undone - unless the night
      // has since been booked or locked, which wins. A rejected price isn't
      // asked about again unless the recommendation changes.
      const prior = standing.get(`${property.id}:${date}`);
      const waitingApproval = prior?.status === "APPROVED" && prior._count.history === 0;
      const sameRejected = prior?.status === "REJECTED" && Number(prior.recommendedPrice) === result.recommendedPrice;
      if (
        (waitingApproval && (status === "PENDING" || status === "UNCHANGED")) ||
        (sameRejected && status === "PENDING")
      ) {
        summary.held++;
        continue;
      }
      if (status === "PENDING") summary.pending++;
      else if (status === "UNCHANGED") summary.unchanged++;
      else if (status === "LOCKED") summary.locked++;
      else if (status === "BOOKED") summary.booked++;

      rows.push({
        runId,
        propertyId: property.id,
        date: night,
        basePrice,
        currentPrice: input.currentPrice ?? basePrice,
        recommendedPrice: result.recommendedPrice,
        demandScore: result.demandScore,
        demandLevel: result.demandLevel,
        occupancyPct: result.occupancyPct,
        factors: factorsJson(input, result),
        inputsHash: hashInput(input),
        status,
      });
    }
  }

  // Every night that gets a new row has all its earlier rows marked
  // SUPERSEDED in the same transaction, so a night always has exactly one
  // standing recommendation. Held nights (above) are left alone. Superseded
  // rows - including decided ones, whose decisions live on in PriceDecision -
  // are kept as history, never deleted.
  const datesByProperty = new Map<string, Date[]>();
  for (const r of rows) {
    const list = datesByProperty.get(r.propertyId) ?? [];
    list.push(r.date as Date);
    datesByProperty.set(r.propertyId, list);
  }
  await db.$transaction([
    ...[...datesByProperty.entries()].map(([propertyId, dates]) =>
      db.priceRecommendation.updateMany({
        where: { propertyId, date: { in: dates }, status: { not: "SUPERSEDED" } },
        data: { status: "SUPERSEDED" },
      }),
    ),
    db.priceRecommendation.createMany({ data: rows }),
  ]);

  return summary;
}

function statusFor(result: EngineResult, currentPrice: number | null): RecommendationStatus {
  if (result.outcome === "UNAVAILABLE") return "BOOKED";
  if (result.outcome === "LOCKED") return "LOCKED";
  return currentPrice !== null && result.recommendedPrice === currentPrice ? "UNCHANGED" : "PENDING";
}

/**
 * What a guest is charged for each night on the direct website today:
 * existing PricingRules plus any DailyRate override. Priced one night at a
 * time, so stay-length rules (long-stay discounts) don't leak in.
 */
export function livePrices(
  property: {
    basePrice: Prisma.Decimal | number;
    pricingRules: PricingRule[];
    dailyRates: { date: Date; price: Prisma.Decimal | number }[];
  },
  from: Date,
  days: number,
) {
  const overrides = Object.fromEntries(property.dailyRates.map((r) => [toISODate(r.date), Number(r.price)]));
  const prices = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const night = addDays(from, i);
    const quote = buildQuote({
      basePrice: Number(property.basePrice),
      cleaningFee: 0,
      checkIn: night,
      checkOut: addDays(night, 1),
      rules: property.pricingRules,
      dailyRateOverrides: overrides,
    });
    prices.set(toISODate(night), quote.nights[0].price);
  }
  return prices;
}

function factorsJson(input: EngineInput, result: EngineResult): Prisma.InputJsonValue {
  return {
    engineVersion: result.engineVersion,
    outcome: result.outcome,
    signals: result.signals,
    adjustments: result.adjustments,
    rawTotalPct: result.rawTotalPct,
    totalPct: result.totalPct,
    steps: result.steps,
    notes: result.notes,
    leadDays: daysBetween(new Date(`${input.asOf}T00:00:00Z`), new Date(`${input.date}T00:00:00Z`)),
    inputs: {
      currentPrice: input.currentPrice,
      sellable: input.sellable,
      lock: input.lock,
      occupancy: input.occupancy,
      pace: input.pace,
      events: input.events,
      competitor: input.competitor,
    },
  } as unknown as Prisma.InputJsonValue;
}

/** Same input, same hash - lets a recommendation be checked for reproducibility. */
export function hashInput(input: EngineInput) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 32);
}
