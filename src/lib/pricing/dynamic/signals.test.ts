import { describe, expect, it } from "vitest";
import { addDays, parseISODate, toISODate } from "@/lib/dates";
import { DEFAULT_CONFIG } from "./config";
import {
  competitorFor, eventsFor, indexBookedNights, occupancyFor, paceFor,
  type BookedNight, type EventRecord,
} from "./signals";
import { todayInZone } from "./time";

const AS_OF = parseISODate("2026-12-03");

describe("todayInZone", () => {
  it("uses the India date, not the UTC date, after midnight IST", () => {
    // 20:00 UTC on 2 Dec is 01:30 IST on 3 Dec.
    expect(toISODate(todayInZone(new Date("2026-12-02T20:00:00Z")))).toBe("2026-12-03");
    expect(toISODate(todayInZone(new Date("2026-12-02T18:00:00Z")))).toBe("2026-12-02");
  });
});

describe("occupancyFor", () => {
  it("blends portfolio occupancy that night with this property's nearby nights", () => {
    const nights: BookedNight[] = [
      { propertyId: "a", date: "2026-12-10", bookedAt: AS_OF, backfilled: false },
      { propertyId: "b", date: "2026-12-10", bookedAt: AS_OF, backfilled: false },
      { propertyId: "a", date: "2026-12-09", bookedAt: AS_OF, backfilled: false },
      { propertyId: "a", date: "2026-12-11", bookedAt: AS_OF, backfilled: false },
      { propertyId: "a", date: "2026-12-12", bookedAt: AS_OF, backfilled: false },
    ];
    const occ = occupancyFor("2026-12-10", "c", indexBookedNights(nights), 4);
    expect(occ.portfolioPct).toBe(50); // 2 of 4 units
    expect(occ.nearbyPct).toBe(0); // property c has nothing nearby
    const occA = occupancyFor("2026-12-10", "a", indexBookedNights(nights), 4);
    expect(occA.nearbyPct).toBe(50); // 3 of 6 neighbouring nights
    expect(occA.occupancyPct).toBe(50);
  });
});

describe("paceFor", () => {
  it("is unavailable when history is too thin", () => {
    const nights: BookedNight[] = [
      { propertyId: "a", date: "2026-11-01", bookedAt: parseISODate("2026-10-01"), backfilled: false },
    ];
    expect(paceFor("2026-12-20", AS_OF, indexBookedNights(nights), 10)).toBeNull();
  });

  it("compares what's sold now with what was sold at the same lead time", () => {
    const nights: BookedNight[] = [];
    // History: every past night was booked exactly 30 days ahead.
    for (let d = addDays(AS_OF, -190); d < AS_OF; d = addDays(d, 1)) {
      nights.push({ propertyId: "a", date: toISODate(d), bookedAt: addDays(d, -30), backfilled: false });
    }
    // Ten days out, 30-days-ahead bookings would all be in: expect 7 per window.
    const tenOut = paceFor("2026-12-13", AS_OF, indexBookedNights(nights), 10);
    expect(tenOut?.expected).toBe(7);
    expect(tenOut?.current).toBe(0);
    // Sixty days out, none would have been booked yet.
    expect(paceFor("2027-02-01", AS_OF, indexBookedNights(nights), 10)?.expected).toBe(0);
  });

  it("ignores bookings typed in after the stay", () => {
    const nights: BookedNight[] = [];
    for (let d = addDays(AS_OF, -190); d < AS_OF; d = addDays(d, 1)) {
      nights.push({ propertyId: "a", date: toISODate(d), bookedAt: addDays(d, 5), backfilled: true });
    }
    expect(paceFor("2026-12-13", AS_OF, indexBookedNights(nights), 10)).toBeNull();
  });
});

describe("eventsFor", () => {
  const base: Omit<EventRecord, "startDate" | "endDate" | "recurrence"> = {
    id: "e", name: "Event", impact: "HIGH", adjustmentPct: 10, confidence: "HIGH", propertyTypes: [],
  };

  it("matches one-off events by date range", () => {
    const events = [{ ...base, startDate: "2026-12-10", endDate: "2026-12-12", recurrence: "NONE" as const }];
    expect(eventsFor("2026-12-11", "HOME", events)).toHaveLength(1);
    expect(eventsFor("2026-12-13", "HOME", events)).toHaveLength(0);
  });

  it("repeats yearly events, including ones that cross New Year", () => {
    const events = [{ ...base, startDate: "2024-12-31", endDate: "2025-01-01", recurrence: "YEARLY" as const }];
    expect(eventsFor("2026-12-31", "HOME", events)).toHaveLength(1);
    expect(eventsFor("2027-01-01", "HOME", events)).toHaveLength(1);
    expect(eventsFor("2027-01-02", "HOME", events)).toHaveLength(0);
  });

  it("respects affected property types", () => {
    const events = [{ ...base, startDate: "2026-12-10", endDate: "2026-12-10", recurrence: "NONE" as const, propertyTypes: ["VILLA" as const] }];
    expect(eventsFor("2026-12-10", "APARTMENT", events)).toHaveLength(0);
    expect(eventsFor("2026-12-10", "VILLA", events)).toHaveLength(1);
  });
});

describe("competitorFor", () => {
  const t = DEFAULT_CONFIG.thresholds;
  const obs = (competitorId: string, price: number, observedOn = "2026-12-01", maxGuests = 4) => ({
    competitorId, maxGuests, stayDate: "2026-12-19", observedOn, price,
  });

  it("takes the median of the latest comparable rates", () => {
    const r = competitorFor("2026-12-19", 4, AS_OF, [
      obs("a", 3000), obs("a", 9999, "2026-11-25"), obs("b", 4000), obs("c", 5000),
    ], t);
    expect(r).toEqual({ median: 4000, count: 3 });
  });

  it("ignores stale rates and listings of a different size", () => {
    const r = competitorFor("2026-12-19", 4, AS_OF, [
      obs("a", 3000), obs("b", 4000, "2026-11-01"), obs("c", 5000, "2026-12-01", 10),
    ], t);
    expect(r).toBeNull();
  });
});
