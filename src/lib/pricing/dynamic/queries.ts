import "server-only";
import type { ChannelCode, DemandLevel, PricePublishStatus, RecommendationStatus } from "@prisma/client";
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
    decidedPrice: number | null;
    decidedBy: string | null;
    decidedAt: string | null;
    /** Already sent (or queued) to a channel - undo no longer applies. */
    published: boolean;
    /** Latest publishing state per channel for this recommendation. */
    publish: { channel: ChannelCode; status: PricePublishStatus; source: string }[];
  } | null;
  lock: { id: string; price: number | null; reason: string | null } | null;
};

export type ActiveLock = {
  id: string;
  startDate: string;
  endDate: string;
  price: number | null;
  reason: string | null;
  createdBy: string | null;
};

/**
 * The 90-night window for one property: today's live website price, whether
 * the night is sold, and the newest recommendation still in play for it.
 */
export async function getPricingCalendar(propertyId: string) {
  const asOf = todayInZone();
  const end = addDays(asOf, HORIZON_DAYS - 1);

  const [property, recs, nights, lastRun, locks] = await Promise.all([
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
      include: {
        decidedBy: { select: { name: true } },
        _count: { select: { history: true } },
        history: { orderBy: { createdAt: "desc" }, select: { channel: true, publishStatus: true, source: true } },
      },
    }),
    db.inventoryNight.findMany({
      where: { unit: { propertyId }, date: { gte: asOf, lte: end } },
      select: { date: true },
    }),
    db.pricingRun.findFirst({ orderBy: { startedAt: "desc" } }),
    db.priceLock.findMany({
      where: { propertyId, releasedAt: null, endDate: { gte: asOf } },
      orderBy: { startDate: "asc" },
      include: { createdBy: { select: { name: true } } },
    }),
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
    const night = addDays(asOf, i);
    const lock = locks.find((l) => l.startDate <= night && l.endDate >= night);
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
            decidedPrice: r.decidedPrice === null ? null : Number(r.decidedPrice),
            decidedBy: r.decidedBy?.name ?? null,
            decidedAt: r.decidedAt?.toISOString() ?? null,
            published: r._count.history > 0,
            publish: r.history.filter((h, i, all) => all.findIndex((x) => x.channel === h.channel) === i)
              .map((h) => ({ channel: h.channel, status: h.publishStatus, source: h.source })),
          }
        : null,
      lock: lock ? { id: lock.id, price: lock.price === null ? null : Number(lock.price), reason: lock.reason } : null,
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
    locks: locks.map((l): ActiveLock => ({
      id: l.id,
      startDate: toISODate(l.startDate),
      endDate: toISODate(l.endDate),
      price: l.price === null ? null : Number(l.price),
      reason: l.reason,
      createdBy: l.createdBy?.name ?? null,
    })),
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

export type HistoryEntry = {
  id: string;
  at: string;
  who: string;
  kind: "DECISION" | "LOCK" | "UNLOCK";
  action: string;
  property: string;
  propertyId: string;
  nights: string;
  livePrice: number | null;
  recommendedPrice: number | null;
  price: number | null;
  note: string | null;
  publishStatus: string | null;
};

/**
 * Every approval decision and lock change, newest first - the audit trail
 * for pricing. Rows here are never edited, so this is a faithful record.
 */
export async function getPricingHistory(propertyId?: string, take = 200): Promise<HistoryEntry[]> {
  const [decisions, locks] = await Promise.all([
    db.priceDecision.findMany({
      where: propertyId ? { recommendation: { propertyId } } : {},
      orderBy: { createdAt: "desc" },
      take,
      include: {
        recommendation: {
          select: {
            date: true,
            propertyId: true,
            currentPrice: true,
            recommendedPrice: true,
            property: { select: { name: true } },
            history: { orderBy: { createdAt: "desc" }, take: 1, select: { publishStatus: true } },
          },
        },
      },
    }),
    db.priceLock.findMany({
      where: propertyId ? { propertyId } : {},
      orderBy: { createdAt: "desc" },
      take,
      include: {
        property: { select: { name: true } },
        createdBy: { select: { name: true } },
        releasedBy: { select: { name: true } },
      },
    }),
  ]);

  const entries: HistoryEntry[] = decisions.map((d) => ({
    id: d.id,
    at: d.createdAt.toISOString(),
    who: d.userName,
    kind: "DECISION",
    action: d.action,
    property: d.recommendation.property.name,
    propertyId: d.recommendation.propertyId,
    nights: toISODate(d.recommendation.date),
    livePrice: Number(d.recommendation.currentPrice),
    recommendedPrice: Number(d.recommendation.recommendedPrice),
    price: d.price === null ? null : Number(d.price),
    note: d.note,
    publishStatus: d.recommendation.history[0]?.publishStatus ?? null,
  }));

  for (const l of locks) {
    const nights = l.startDate.getTime() === l.endDate.getTime()
      ? toISODate(l.startDate)
      : `${toISODate(l.startDate)} to ${toISODate(l.endDate)}`;
    const base = {
      kind: "LOCK" as const,
      property: l.property.name,
      propertyId: l.propertyId,
      nights,
      livePrice: null,
      recommendedPrice: null,
      price: l.price === null ? null : Number(l.price),
      note: l.reason,
      publishStatus: null,
    };
    entries.push({ ...base, id: `${l.id}:lock`, at: l.createdAt.toISOString(), who: l.createdBy?.name ?? "Unknown", action: "LOCK" });
    if (l.releasedAt) {
      entries.push({
        ...base,
        kind: "UNLOCK",
        id: `${l.id}:unlock`,
        at: l.releasedAt.toISOString(),
        who: l.releasedBy?.name ?? "Unknown",
        action: "UNLOCK",
      });
    }
  }

  return entries.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, take);
}
