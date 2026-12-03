import "server-only";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { onOperatingUnit } from "@/lib/property/back-office";
import { DEFAULT_CONFIG, defaultLimitsFor, parseConfig } from "./config";
import { runBacktest, summarise, type BacktestProperty, type SoldNight } from "./backtest";

/**
 * Loads history and runs the backtest for every operating property, using
 * each property's current pricing settings (or the suggested defaults for
 * one that isn't set up yet).
 */
export async function loadBacktest(window: { from: Date; to: Date }, leadDays: number) {
  const historyFrom = addDays(window.from, -(leadDays + 200));

  const [properties, operatingUnits, inventory, events, rates] = await Promise.all([
    db.property.findMany({
      where: { excludeFromBackOffice: false, status: "ACTIVE" },
      include: { pricingSettings: true },
      orderBy: { name: "asc" },
    }),
    db.unit.count({ where: { property: { excludeFromBackOffice: false, status: "ACTIVE" } } }),
    db.inventoryNight.findMany({
      where: { date: { gte: historyFrom, lte: addDays(window.to, 3) }, ...onOperatingUnit },
      select: {
        date: true,
        unit: { select: { propertyId: true } },
        reservation: { select: { status: true, createdAt: true, checkIn: true, subtotal: true, nights: true } },
      },
    }),
    db.localEvent.findMany({ where: { isActive: true } }),
    db.competitorRate.findMany({
      where: { stayDate: { gte: window.from, lte: window.to }, competitor: { isActive: true } },
      select: { competitorId: true, stayDate: true, observedOn: true, price: true, competitor: { select: { maxGuests: true } } },
    }),
  ]);

  const btProperties: BacktestProperty[] = properties.map((p) => {
    const s = p.pricingSettings;
    return {
      id: p.id,
      name: p.name,
      propertyType: p.propertyType,
      maxGuests: p.maxGuests,
      basePrice: Number(p.basePrice),
      limits: s
        ? {
            minPrice: Number(s.minPrice),
            maxPrice: Number(s.maxPrice),
            roundingStep: s.roundingStep,
            maxChangePct: Number(s.maxChangePct),
            maxPremiumPct: Number(s.maxPremiumPct),
            maxDiscountPct: Number(s.maxDiscountPct),
          }
        : defaultLimitsFor(Number(p.basePrice)),
      config: s ? parseConfig(s.config) : DEFAULT_CONFIG,
    };
  });

  const sold: SoldNight[] = [];
  const blocked: { propertyId: string; date: string }[] = [];
  for (const n of inventory) {
    const date = toISODate(n.date);
    const r = n.reservation;
    if (!r) {
      blocked.push({ propertyId: n.unit.propertyId, date });
      continue;
    }
    if (r.status !== "CONFIRMED" && r.status !== "COMPLETED") continue;
    sold.push({
      propertyId: n.unit.propertyId,
      date,
      bookedAt: r.createdAt,
      backfilled: r.createdAt.getTime() > addDays(r.checkIn, 1).getTime(),
      rate: r.nights > 0 ? Number(r.subtotal) / r.nights : 0,
    });
  }

  const { nights, summary } = runBacktest({
    from: toISODate(window.from),
    to: toISODate(window.to),
    leadDays,
    properties: btProperties,
    operatingUnits,
    sold,
    blocked,
    events: events.map((e) => ({
      id: e.id,
      name: e.name,
      startDate: toISODate(e.startDate),
      endDate: toISODate(e.endDate),
      impact: e.impact,
      adjustmentPct: Number(e.adjustmentPct),
      confidence: e.confidence,
      propertyTypes: e.propertyTypes,
      recurrence: e.recurrence,
    })),
    competitorRates: rates.map((r) => ({
      competitorId: r.competitorId,
      maxGuests: r.competitor.maxGuests,
      stayDate: toISODate(r.stayDate),
      observedOn: toISODate(r.observedOn),
      price: Number(r.price),
    })),
  });

  const byProperty = btProperties.map((p) => ({
    id: p.id,
    name: p.name,
    configured: properties.find((x) => x.id === p.id)?.pricingSettings !== null,
    ...summarise(nights.filter((n) => n.propertyId === p.id)),
  }));

  return { summary, byProperty, leadDays, from: toISODate(window.from), to: toISODate(window.to) };
}
