import type { Confidence, EventImpact, EventRecurrence, PropertyType } from "@prisma/client";
import { addDays, parseISODate, toISODate } from "@/lib/dates";
import type { PricingConfig } from "./config";
import { daysBetween } from "./time";

/**
 * Turns raw bookings, events and competitor rates into the per-date inputs
 * the engine needs. Pure - callers load the data (see run.ts) and pass it in,
 * which is what lets tests and backtests replay any day exactly.
 *
 * Every property has a single unit, so "occupancy" for one property on one
 * night is just booked / not booked. The occupancy signal therefore blends
 * the whole portfolio that night with this property's neighbouring nights.
 */

/** A sold night: which property, which date, and when it was booked. */
export type BookedNight = {
  propertyId: string;
  date: string; // YYYY-MM-DD
  bookedAt: Date;
  /** Entered after the stay began (typed in afterwards) - no use for pace. */
  backfilled: boolean;
};

export type OccupancyInput = {
  portfolioPct: number;
  nearbyPct: number;
  /** Blend of the two, 0-100 - what the thresholds compare against. */
  occupancyPct: number;
};

const NEARBY_RADIUS = 3;

export function indexBookedNights(nights: BookedNight[]) {
  const byDate = new Map<string, BookedNight[]>();
  for (const n of nights) {
    const list = byDate.get(n.date) ?? [];
    list.push(n);
    byDate.set(n.date, list);
  }
  return byDate;
}

export function occupancyFor(
  date: string,
  propertyId: string,
  byDate: Map<string, BookedNight[]>,
  operatingUnits: number,
): OccupancyInput {
  const sameNight = byDate.get(date) ?? [];
  const portfolioPct = operatingUnits > 0
    ? Math.min(100, (new Set(sameNight.map((n) => n.propertyId)).size / operatingUnits) * 100)
    : 0;

  const d = parseISODate(date);
  let nearbyBooked = 0;
  for (let offset = -NEARBY_RADIUS; offset <= NEARBY_RADIUS; offset++) {
    if (offset === 0) continue;
    const key = toISODate(addDays(d, offset));
    if ((byDate.get(key) ?? []).some((n) => n.propertyId === propertyId)) nearbyBooked++;
  }
  const nearbyPct = (nearbyBooked / (NEARBY_RADIUS * 2)) * 100;

  return {
    portfolioPct: round1(portfolioPct),
    nearbyPct: round1(nearbyPct),
    occupancyPct: round1((portfolioPct + nearbyPct) / 2),
  };
}

export type PaceInput = {
  /** Portfolio nights already sold in the 7-night window around the date. */
  current: number;
  /** Average sold at the same lead time, over past dates. */
  expected: number;
  /** Past bookings the expectation is built from. */
  sample: number;
};

const PACE_HISTORY_DAYS = 180;

/**
 * Compares how many nights around `date` are already sold with how many were
 * typically sold the same number of days ahead, over the last six months.
 * Returns null when there isn't enough history to say.
 */
export function paceFor(
  date: string,
  asOf: Date,
  byDate: Map<string, BookedNight[]>,
  minSample: number,
): PaceInput | null {
  const target = parseISODate(date);
  const lead = daysBetween(asOf, target);

  let current = 0;
  for (let offset = -NEARBY_RADIUS; offset <= NEARBY_RADIUS; offset++) {
    current += (byDate.get(toISODate(addDays(target, offset))) ?? []).length;
  }

  // Past stay dates whose whole 7-night window has finished.
  const historyStart = addDays(asOf, -PACE_HISTORY_DAYS);
  const historyEnd = addDays(asOf, -NEARBY_RADIUS - 1);
  let total = 0;
  let samples = 0;
  const contributing = new Set<string>();

  for (let p = historyStart; p <= historyEnd; p = addDays(p, 1)) {
    const cutoff = addDays(p, -lead);
    let soldAtLead = 0;
    for (let offset = -NEARBY_RADIUS; offset <= NEARBY_RADIUS; offset++) {
      const key = toISODate(addDays(p, offset));
      for (const n of byDate.get(key) ?? []) {
        if (n.backfilled) continue;
        contributing.add(`${n.propertyId}:${n.date}`);
        if (n.bookedAt.getTime() <= cutoff.getTime() + 86_399_999) soldAtLead++;
      }
    }
    total += soldAtLead;
    samples++;
  }

  // Sample size is counted in distinct sold nights in the history window.
  const sample = contributing.size;
  if (samples === 0 || sample < minSample) return null;
  return { current, expected: round1(total / samples), sample };
}

export type EventRecord = {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  impact: EventImpact;
  adjustmentPct: number;
  confidence: Confidence;
  propertyTypes: PropertyType[];
  recurrence: EventRecurrence;
};

export type ActiveEvent = Pick<EventRecord, "id" | "name" | "impact" | "adjustmentPct" | "confidence">;

/** Events covering `date` that apply to this property type. */
export function eventsFor(date: string, propertyType: PropertyType, events: EventRecord[]): ActiveEvent[] {
  const target = parseISODate(date);
  return events
    .filter((e) => e.propertyTypes.length === 0 || e.propertyTypes.includes(propertyType))
    .filter((e) => {
      if (e.recurrence === "NONE") {
        return target >= parseISODate(e.startDate) && target <= parseISODate(e.endDate);
      }
      // Yearly: move the event onto the target's year (and the year before,
      // for ranges that cross 31 December).
      const start = parseISODate(e.startDate);
      const end = parseISODate(e.endDate);
      const span = daysBetween(start, end);
      for (const year of [target.getUTCFullYear() - 1, target.getUTCFullYear()]) {
        const s = new Date(Date.UTC(year, start.getUTCMonth(), start.getUTCDate()));
        if (target >= s && target <= addDays(s, span)) return true;
      }
      return false;
    })
    .map(({ id, name, impact, adjustmentPct, confidence }) => ({ id, name, impact, adjustmentPct, confidence }));
}

export type CompetitorObservation = {
  competitorId: string;
  maxGuests: number;
  stayDate: string;
  observedOn: string;
  price: number;
};

export type CompetitorInput = { median: number; count: number };

const CAPACITY_TOLERANCE = 2;

/**
 * Median of the latest observed rate per comparable competitor for `date`.
 * Comparable = similar guest capacity, observed recently. Null when there
 * aren't enough rates - the engine then simply leaves this signal out.
 */
export function competitorFor(
  date: string,
  maxGuests: number,
  asOf: Date,
  observations: CompetitorObservation[],
  thresholds: PricingConfig["thresholds"],
): CompetitorInput | null {
  const oldest = addDays(asOf, -thresholds.competitorMaxAgeDays);
  const latest = new Map<string, CompetitorObservation>();
  for (const o of observations) {
    if (o.stayDate !== date) continue;
    if (Math.abs(o.maxGuests - maxGuests) > CAPACITY_TOLERANCE) continue;
    if (parseISODate(o.observedOn) < oldest) continue;
    const prev = latest.get(o.competitorId);
    if (!prev || o.observedOn > prev.observedOn) latest.set(o.competitorId, o);
  }
  const prices = [...latest.values()].map((o) => o.price).sort((a, b) => a - b);
  if (prices.length < thresholds.minCompetitorRates) return null;
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  return { median, count: prices.length };
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}
