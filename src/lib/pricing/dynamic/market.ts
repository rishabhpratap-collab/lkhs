import "server-only";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { onOperatingUnit } from "@/lib/property/back-office";
import { DEFAULT_CONFIG, HORIZON_DAYS, parseConfig } from "./config";
import { livePrices } from "./run";
import { competitorFor, indexBookedNights, paceFor, type BookedNight } from "./signals";
import { todayInZone } from "./time";

const WEEKS = Math.ceil(HORIZON_DAYS / 7);

export type DemandWeek = {
  start: string;
  end: string;
  /** Portfolio nights already sold that week. */
  sold: number;
  capacity: number;
  occupancyPct: number;
  /** Nights typically sold this far ahead, or null without enough history. */
  typical: number | null;
  avgDemand: number | null;
  pending: number;
};

/**
 * The next 13 weeks for the whole portfolio: nights sold so far, what's
 * typical this far out, and the average demand score of current
 * recommendations. Built from the same signals the engine uses.
 */
export async function getDemandTrends(): Promise<DemandWeek[]> {
  const asOf = todayInZone();
  const end = addDays(asOf, WEEKS * 7 - 1);

  const [units, inventory, recs] = await Promise.all([
    db.unit.count({ where: { property: { excludeFromBackOffice: false, status: "ACTIVE" } } }),
    db.inventoryNight.findMany({
      where: { date: { gte: addDays(asOf, -190), lte: end }, reservationId: { not: null }, ...onOperatingUnit },
      select: {
        date: true,
        unit: { select: { propertyId: true } },
        reservation: { select: { status: true, createdAt: true, checkIn: true } },
      },
    }),
    db.priceRecommendation.findMany({
      where: { date: { gte: asOf, lte: end }, status: { not: "SUPERSEDED" } },
      orderBy: { createdAt: "desc" },
      select: { propertyId: true, date: true, demandScore: true, status: true },
    }),
  ]);

  const sold: BookedNight[] = inventory
    .filter((n) => n.reservation && (n.reservation.status === "CONFIRMED" || n.reservation.status === "COMPLETED"))
    .map((n) => ({
      propertyId: n.unit.propertyId,
      date: toISODate(n.date),
      bookedAt: n.reservation!.createdAt,
      backfilled: n.reservation!.createdAt.getTime() > addDays(n.reservation!.checkIn, 1).getTime(),
    }));
  const byDate = indexBookedNights(sold);

  const standing = new Map<string, (typeof recs)[number]>();
  for (const r of recs) {
    const key = `${r.propertyId}:${toISODate(r.date)}`;
    if (!standing.has(key)) standing.set(key, r);
  }
  const latest = [...standing.values()];

  const weeks: DemandWeek[] = [];
  for (let w = 0; w < WEEKS; w++) {
    const start = addDays(asOf, w * 7);
    const last = addDays(start, 6);
    const startIso = toISODate(start);
    const lastIso = toISODate(last);
    let soldNights = 0;
    for (let d = 0; d < 7; d++) soldNights += (byDate.get(toISODate(addDays(start, d))) ?? []).length;
    // paceFor looks at the 7 nights centred on a date - the middle of this week.
    const pace = paceFor(toISODate(addDays(start, 3)), asOf, byDate, DEFAULT_CONFIG.thresholds.minPaceSample);
    const inWeek = latest.filter((r) => {
      const iso = toISODate(r.date);
      return iso >= startIso && iso <= lastIso;
    });
    const capacity = units * 7;
    weeks.push({
      start: startIso,
      end: lastIso,
      sold: soldNights,
      capacity,
      occupancyPct: capacity ? Math.round((soldNights / capacity) * 100) : 0,
      typical: pace ? pace.expected : null,
      avgDemand: inWeek.length ? Math.round(inWeek.reduce((s, r) => s + r.demandScore, 0) / inWeek.length) : null,
      pending: inWeek.filter((r) => r.status === "PENDING").length,
    });
  }
  return weeks;
}

export async function getEvents() {
  const events = await db.localEvent.findMany({
    orderBy: [{ isActive: "desc" }, { startDate: "asc" }],
    include: { createdBy: { select: { name: true } } },
  });
  const today = toISODate(todayInZone());
  return events.map((e) => ({
    id: e.id,
    name: e.name,
    location: e.location,
    startDate: toISODate(e.startDate),
    endDate: toISODate(e.endDate),
    impact: e.impact,
    adjustmentPct: Number(e.adjustmentPct),
    confidence: e.confidence,
    propertyTypes: e.propertyTypes,
    recurrence: e.recurrence,
    isActive: e.isActive,
    notes: e.notes,
    createdBy: e.createdBy?.name ?? null,
    past: e.recurrence === "NONE" && toISODate(e.endDate) < today,
  }));
}

export type EventRow = Awaited<ReturnType<typeof getEvents>>[number];

export async function getCompetitors() {
  const competitors = await db.competitor.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: {
      _count: { select: { rates: true } },
      rates: { orderBy: { observedOn: "desc" }, take: 1, select: { observedOn: true } },
    },
  });
  return competitors.map((c) => ({
    id: c.id,
    name: c.name,
    propertyType: c.propertyType,
    locationArea: c.locationArea,
    maxGuests: c.maxGuests,
    bedrooms: c.bedrooms,
    listingUrl: c.listingUrl,
    isActive: c.isActive,
    rateCount: c._count.rates,
    lastObserved: c.rates[0] ? toISODate(c.rates[0].observedOn) : null,
  }));
}

export type CompetitorRow = Awaited<ReturnType<typeof getCompetitors>>[number];

export type ComparisonNight = {
  date: string;
  livePrice: number;
  recommended: number | null;
  marketMedian: number | null;
  marketCount: number;
};

/**
 * Next 30 nights for one property next to the median of comparable listings
 * - the same comparison the engine makes, shown so staff can sanity-check it.
 */
export async function getMarketComparison(propertyId: string) {
  const asOf = todayInZone();
  const days = 30;
  const end = addDays(asOf, days - 1);

  const [property, rates, recs] = await Promise.all([
    db.property.findUnique({
      where: { id: propertyId },
      include: {
        pricingSettings: { select: { config: true } },
        pricingRules: { where: { isActive: true } },
        dailyRates: { where: { date: { gte: asOf, lte: end } } },
      },
    }),
    db.competitorRate.findMany({
      where: { stayDate: { gte: asOf, lte: end }, observedOn: { gte: addDays(asOf, -90) }, competitor: { isActive: true } },
      select: { competitorId: true, stayDate: true, observedOn: true, price: true, competitor: { select: { maxGuests: true } } },
    }),
    db.priceRecommendation.findMany({
      where: { propertyId, date: { gte: asOf, lte: end }, status: { not: "SUPERSEDED" } },
      orderBy: { createdAt: "desc" },
      select: { date: true, recommendedPrice: true, decidedPrice: true, status: true },
    }),
  ]);
  if (!property) return null;

  const thresholds = parseConfig(property.pricingSettings?.config ?? DEFAULT_CONFIG).thresholds;
  // Show any data at all here, even one listing; the engine still needs its minimum.
  const display = { ...thresholds, minCompetitorRates: 1 };
  const observations = rates.map((r) => ({
    competitorId: r.competitorId,
    maxGuests: r.competitor.maxGuests,
    stayDate: toISODate(r.stayDate),
    observedOn: toISODate(r.observedOn),
    price: Number(r.price),
  }));
  const live = livePrices(property, asOf, days);
  const recByDate = new Map<string, (typeof recs)[number]>();
  for (const r of recs) if (!recByDate.has(toISODate(r.date))) recByDate.set(toISODate(r.date), r);

  const nights: ComparisonNight[] = [];
  for (let i = 0; i < days; i++) {
    const date = toISODate(addDays(asOf, i));
    const market = competitorFor(date, property.maxGuests, asOf, observations, display);
    const rec = recByDate.get(date);
    nights.push({
      date,
      livePrice: live.get(date) ?? Number(property.basePrice),
      recommended: rec && rec.status !== "BOOKED"
        ? Number(rec.status === "APPROVED" && rec.decidedPrice !== null ? rec.decidedPrice : rec.recommendedPrice)
        : null,
      marketMedian: market?.median ?? null,
      marketCount: market?.count ?? 0,
    });
  }
  return {
    property: { id: property.id, name: property.name, maxGuests: property.maxGuests },
    minRates: thresholds.minCompetitorRates,
    nights,
  };
}
