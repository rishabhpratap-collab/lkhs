import "server-only";
import type { DemandLevel, RecommendationStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { HORIZON_DAYS } from "./config";
import type { Adjustment, Signal, Step } from "./engine";
import { livePrices } from "./run";
import { todayInZone } from "./time";

/** Properties the pricing screens can switch between. */
export async function getPricingProperties() {
  const properties = await db.property.findMany({
    where: { excludeFromBackOffice: false },
    select: {
      id: true,
      name: true,
      status: true,
      basePrice: true,
      pricingSettings: { select: { enabled: true } },
    },
    orderBy: { name: "asc" },
  });
  return properties.map((p) => ({
    id: p.id,
    name: p.name,
    active: p.status === "ACTIVE",
    basePrice: Number(p.basePrice),
    enabled: p.pricingSettings?.enabled ?? false,
  }));
}

export type CalendarFactors = {
  signals: Signal[];
  adjustments: Adjustment[];
  steps: Step[];
  notes: string[];
  rawTotalPct: number;
  totalPct: number;
  leadDays: number;
  engineVersion: string;
};

export type PricingDay = {
  date: string;
  livePrice: number;
  booked: boolean;
  recommendation: {
    id: string;
    recommendedPrice: number;
    currentPrice: number;
    demandScore: number;
    demandLevel: DemandLevel;
    occupancyPct: number | null;
    status: RecommendationStatus;
    createdAt: string;
    factors: CalendarFactors;
  } | null;
};

/**
 * The 90-night window for one property: today's live website price, whether
 * the night is sold, and the newest recommendation still in play for it.
 */
export async function getPricingCalendar(propertyId: string) {
  const asOf = todayInZone();
  const end = addDays(asOf, HORIZON_DAYS - 1);

  const [property, recs, nights, lastRun] = await Promise.all([
    db.property.findUnique({
      where: { id: propertyId },
      include: {
        pricingSettings: true,
        units: { select: { id: true } },
        pricingRules: { where: { isActive: true } },
        dailyRates: { where: { date: { gte: asOf, lte: end } } },
      },
    }),
    db.priceRecommendation.findMany({
      where: { propertyId, date: { gte: asOf, lte: end }, status: { not: "SUPERSEDED" } },
      orderBy: { createdAt: "desc" },
    }),
    db.inventoryNight.findMany({
      where: { unit: { propertyId }, date: { gte: asOf, lte: end } },
      select: { date: true },
    }),
    db.pricingRun.findFirst({ orderBy: { startedAt: "desc" } }),
  ]);
  if (!property) return null;

  const live = livePrices(property, asOf, HORIZON_DAYS);
  const unavailable = new Set(nights.map((n) => toISODate(n.date)));

  const latest = new Map<string, (typeof recs)[number]>();
  for (const r of recs) {
    const key = toISODate(r.date);
    if (!latest.has(key)) latest.set(key, r);
  }

  const days: PricingDay[] = [];
  for (let i = 0; i < HORIZON_DAYS; i++) {
    const date = toISODate(addDays(asOf, i));
    const r = latest.get(date);
    days.push({
      date,
      livePrice: live.get(date) ?? Number(property.basePrice),
      booked: unavailable.has(date),
      recommendation: r
        ? {
            id: r.id,
            recommendedPrice: Number(r.recommendedPrice),
            currentPrice: Number(r.currentPrice),
            demandScore: r.demandScore,
            demandLevel: r.demandLevel,
            occupancyPct: r.occupancyPct === null ? null : Number(r.occupancyPct),
            status: r.status,
            createdAt: r.createdAt.toISOString(),
            factors: r.factors as unknown as CalendarFactors,
          }
        : null,
    });
  }

  return {
    property: {
      id: property.id,
      name: property.name,
      basePrice: Number(property.basePrice),
      enabled: property.pricingSettings?.enabled ?? false,
      minPrice: property.pricingSettings ? Number(property.pricingSettings.minPrice) : null,
      maxPrice: property.pricingSettings ? Number(property.pricingSettings.maxPrice) : null,
    },
    asOf: toISODate(asOf),
    days,
    lastRun: lastRun
      ? {
          status: lastRun.status,
          trigger: lastRun.trigger,
          startedAt: lastRun.startedAt.toISOString(),
          error: lastRun.error,
        }
      : null,
  };
}

export type PricingCalendarData = NonNullable<Awaited<ReturnType<typeof getPricingCalendar>>>;
