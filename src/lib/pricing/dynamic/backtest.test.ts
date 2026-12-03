import { describe, expect, it } from "vitest";
import { parseISODate } from "@/lib/dates";
import { DEFAULT_CONFIG } from "./config";
import { runBacktest, summarise, type BacktestInput, type SoldNight } from "./backtest";

const PROPERTY = {
  id: "p1",
  name: "Test home",
  propertyType: "HOME" as const,
  maxGuests: 4,
  basePrice: 3000,
  limits: { minPrice: 2000, maxPrice: 5000, roundingStep: 50, maxChangePct: 15, maxPremiumPct: 40, maxDiscountPct: 30 },
  config: DEFAULT_CONFIG,
};

function input(sold: SoldNight[], overrides: Partial<BacktestInput> = {}): BacktestInput {
  return {
    from: "2026-11-10",
    to: "2026-11-10", // a Tuesday
    leadDays: 7,
    properties: [PROPERTY, { ...PROPERTY, id: "p2", name: "Neighbour" }],
    operatingUnits: 2,
    sold,
    blocked: [],
    events: [],
    competitorRates: [],
    ...overrides,
  };
}

const night = (propertyId: string, date: string, bookedAt: string, rate = 3200, backfilled = false): SoldNight => ({
  propertyId, date, bookedAt: parseISODate(bookedAt), backfilled, rate,
});

describe("runBacktest", () => {
  it("never uses bookings made after the as-of day", () => {
    // As-of day is 3 Nov (7 days before 10 Nov). The neighbour's booking that
    // night was only made on 8 Nov, so it must not count as occupancy.
    const late = runBacktest(input([night("p2", "2026-11-10", "2026-11-08")]));
    const none = runBacktest(input([]));
    const p1Late = late.nights.find((n) => n.propertyId === "p1")!;
    const p1None = none.nights.find((n) => n.propertyId === "p1")!;
    expect(p1Late.recommended).toBe(p1None.recommended);
    expect(p1Late.demandScore).toBe(p1None.demandScore);

    // Booked by 1 Nov, it was known - occupancy that night is now 50%.
    const early = runBacktest(input([night("p2", "2026-11-10", "2026-11-01")]));
    expect(early.nights.find((n) => n.propertyId === "p1")!.demandScore).toBeGreaterThan(p1None.demandScore);
  });

  it("scores nights by what happened later, and leaves out ones already sold", () => {
    const { nights, summary } = runBacktest(input([
      night("p1", "2026-11-10", "2026-11-08", 3500), // sold after the as-of day
      night("p2", "2026-11-10", "2026-10-20", 2800), // already sold by then - excluded
    ]));
    expect(summary.excluded).toBe(1);
    expect(nights).toHaveLength(1);
    expect(nights[0]).toMatchObject({ propertyId: "p1", outcome: "SOLD", actualRate: 3500 });
  });

  it("counts typed-in-later bookings as sold, never as known in advance", () => {
    const { nights } = runBacktest(input([night("p1", "2026-11-10", "2026-11-20", 3100, true)]));
    expect(nights.find((n) => n.propertyId === "p1")).toMatchObject({ outcome: "SOLD", actualRate: 3100 });
  });

  it("leaves out blocked nights", () => {
    const { summary } = runBacktest(input([], { blocked: [{ propertyId: "p1", date: "2026-11-10" }] }));
    expect(summary.excluded).toBe(1);
    expect(summary.nights).toBe(1);
  });

  it("is deterministic", () => {
    const data = input([night("p2", "2026-11-09", "2026-10-25"), night("p1", "2026-11-10", "2026-11-09")], { to: "2026-11-20" });
    expect(runBacktest(data)).toEqual(runBacktest(structuredClone(data)));
  });
});

describe("summarise", () => {
  it("adds up revenue at actual, recommended and base prices for sold nights", () => {
    const s = summarise([
      { propertyId: "p", date: "a", basePrice: 3000, recommended: 3600, demandScore: 70, outcome: "SOLD", actualRate: 3000 },
      { propertyId: "p", date: "b", basePrice: 3000, recommended: 2700, demandScore: 40, outcome: "SOLD", actualRate: 3000 },
      { propertyId: "p", date: "c", basePrice: 3000, recommended: 2700, demandScore: 30, outcome: "UNSOLD", actualRate: null },
    ]);
    expect(s).toMatchObject({
      sold: 2,
      unsold: 1,
      actualRevenue: 6000,
      recommendedRevenue: 6300,
      baseRevenue: 6000,
      askedMore: 1,
      askedLess: 1,
      avgDemandSold: 55,
      avgDemandUnsold: 30,
    });
    expect(s.unsoldVsBase).toBeCloseTo(-0.1);
  });
});
