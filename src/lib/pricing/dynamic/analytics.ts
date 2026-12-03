import "server-only";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { bucketKey, dayCount, periodBuckets, periodDateFilter, type Period } from "@/lib/finance/period";
import { onOperatingUnit } from "@/lib/property/back-office";
import { daysBetween, todayInZone } from "./time";

/**
 * Revenue-management numbers for the pricing section. Uses the same
 * definitions as Reports (src/lib/queries/admin-metrics.ts) so the two never
 * disagree: a sold night is an InventoryNight with a reservation, and its
 * room revenue is that reservation's subtotal spread evenly over its nights.
 */

export type PropertyPerformance = {
  id: string;
  name: string;
  basePrice: number;
  nightsSold: number;
  availableNights: number;
  occupancyPct: number;
  revenue: number;
  adr: number;
  revPan: number;
  /** The same sold nights at the flat base rate. */
  baselineRevenue: number;
  /** Sold nights whose website price at booking time was an approved dynamic price. */
  dynamicNights: number;
};

export type TrendPoint = { bucket: string; nightsSold: number; occupancy: number; revenue: number; adr: number };

const LEAD_BANDS = [
  { label: "Same day", max: 0 },
  { label: "1-3 days", max: 3 },
  { label: "4-7 days", max: 7 },
  { label: "8-14 days", max: 14 },
  { label: "15-30 days", max: 30 },
  { label: "31-60 days", max: 60 },
  { label: "Over 60 days", max: Infinity },
];

export async function getPricingAnalytics(period: Period) {
  const [properties, nights, reservations, published] = await Promise.all([
    db.property.findMany({
      where: { excludeFromBackOffice: false },
      select: { id: true, name: true, basePrice: true, _count: { select: { units: true } } },
      orderBy: { name: "asc" },
    }),
    db.inventoryNight.findMany({
      where: { date: periodDateFilter(period), reservationId: { not: null }, ...onOperatingUnit },
      select: {
        date: true,
        unit: { select: { propertyId: true } },
        reservation: { select: { subtotal: true, nights: true, createdAt: true } },
      },
    }),
    db.reservation.findMany({
      where: {
        checkIn: periodDateFilter(period),
        status: { in: ["CONFIRMED", "COMPLETED"] },
        property: { excludeFromBackOffice: false },
      },
      select: { checkIn: true, createdAt: true },
    }),
    db.priceHistory.findMany({
      where: { channel: "WEBSITE", publishStatus: "VERIFIED", date: periodDateFilter(period) },
      orderBy: { createdAt: "asc" },
      select: { propertyId: true, date: true, source: true, createdAt: true },
    }),
  ]);

  const days = dayCount(period.from, period.to);

  // Website price in force when each night was booked: was it a dynamic one?
  const publishedByNight = new Map<string, { source: string; createdAt: Date }[]>();
  for (const p of published) {
    const key = `${p.propertyId}:${toISODate(p.date)}`;
    const list = publishedByNight.get(key) ?? [];
    list.push(p);
    publishedByNight.set(key, list);
  }
  const wasDynamic = (propertyId: string, date: Date, bookedAt: Date) => {
    const list = publishedByNight.get(`${propertyId}:${toISODate(date)}`) ?? [];
    const inForce = list.filter((p) => p.createdAt <= bookedAt).at(-1);
    return inForce?.source === "DYNAMIC";
  };

  const perProperty = new Map<string, PropertyPerformance>(
    properties.map((p) => [p.id, {
      id: p.id,
      name: p.name,
      basePrice: Number(p.basePrice),
      nightsSold: 0,
      availableNights: p._count.units * days,
      occupancyPct: 0,
      revenue: 0,
      adr: 0,
      revPan: 0,
      baselineRevenue: 0,
      dynamicNights: 0,
    }]),
  );
  const buckets = new Map<string, { sold: number; revenue: number }>();
  let dynamicRevenue = 0;

  for (const n of nights) {
    const row = perProperty.get(n.unit.propertyId);
    if (!row || !n.reservation || n.reservation.nights <= 0) continue;
    const rate = Number(n.reservation.subtotal) / n.reservation.nights;
    row.nightsSold++;
    row.revenue += rate;
    row.baselineRevenue += row.basePrice;
    if (wasDynamic(row.id, n.date, n.reservation.createdAt)) {
      row.dynamicNights++;
      dynamicRevenue += rate;
    }
    const key = bucketKey(n.date, period.bucket);
    const b = buckets.get(key) ?? { sold: 0, revenue: 0 };
    b.sold++;
    b.revenue += rate;
    buckets.set(key, b);
  }

  const rows = [...perProperty.values()].map((r) => ({
    ...r,
    occupancyPct: r.availableNights ? (r.nightsSold / r.availableNights) * 100 : 0,
    adr: r.nightsSold ? r.revenue / r.nightsSold : 0,
    revPan: r.availableNights ? r.revenue / r.availableNights : 0,
  }));

  const total = rows.reduce(
    (t, r) => ({
      nightsSold: t.nightsSold + r.nightsSold,
      availableNights: t.availableNights + r.availableNights,
      revenue: t.revenue + r.revenue,
      baselineRevenue: t.baselineRevenue + r.baselineRevenue,
      dynamicNights: t.dynamicNights + r.dynamicNights,
    }),
    { nightsSold: 0, availableNights: 0, revenue: 0, baselineRevenue: 0, dynamicNights: 0 },
  );

  const unitCount = properties.reduce((s, p) => s + p._count.units, 0);
  const trend: TrendPoint[] = periodBuckets(period).map((start) => {
    const key = bucketKey(start, period.bucket);
    const b = buckets.get(key) ?? { sold: 0, revenue: 0 };
    const end = period.bucket === "day" ? start : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const from = start < period.from ? period.from : start;
    const to = end > period.to ? period.to : end;
    const available = unitCount * dayCount(from, to);
    return {
      bucket: key,
      nightsSold: b.sold,
      occupancy: available ? (b.sold / available) * 100 : 0,
      revenue: b.revenue,
      adr: b.sold ? b.revenue / b.sold : 0,
    };
  });

  // Lead time: days between booking and check-in, for bookings whose booking
  // date we actually know (typed in after the stay = unknown, left out).
  const leads = reservations
    .map((r) => daysBetween(todayInZone(r.createdAt), r.checkIn))
    .filter((d) => d >= -1)
    .map((d) => Math.max(0, d))
    .sort((a, b) => a - b);
  const leadBands = LEAD_BANDS.map((band, i) => {
    const min = i === 0 ? 0 : LEAD_BANDS[i - 1].max + 1;
    const count = leads.filter((d) => d >= min && d <= band.max).length;
    return { label: band.label, count, pct: leads.length ? (count / leads.length) * 100 : 0 };
  });

  return {
    properties: rows,
    total: {
      ...total,
      occupancyPct: total.availableNights ? (total.nightsSold / total.availableNights) * 100 : 0,
      adr: total.nightsSold ? total.revenue / total.nightsSold : 0,
      revPan: total.availableNights ? total.revenue / total.availableNights : 0,
      dynamicAdr: total.dynamicNights ? dynamicRevenue / total.dynamicNights : 0,
      otherAdr: total.nightsSold - total.dynamicNights
        ? (total.revenue - dynamicRevenue) / (total.nightsSold - total.dynamicNights)
        : 0,
    },
    trend,
    lead: {
      bookings: leads.length,
      excluded: reservations.length - leads.length,
      median: leads.length ? leads[Math.floor(leads.length / 2)] : null,
      mean: leads.length ? leads.reduce((s, d) => s + d, 0) / leads.length : null,
      bands: leadBands,
    },
  };
}

export type PricingAnalytics = Awaited<ReturnType<typeof getPricingAnalytics>>;

/** The nights a backtest may look at: inside the period, and already past. */
export function backtestWindow(period: Period, maxDays = 180) {
  const yesterday = addDays(todayInZone(), -1);
  const to = period.to < yesterday ? period.to : yesterday;
  const earliest = addDays(to, -(maxDays - 1));
  const from = period.from > earliest ? period.from : earliest;
  return from <= to ? { from, to } : null;
}
