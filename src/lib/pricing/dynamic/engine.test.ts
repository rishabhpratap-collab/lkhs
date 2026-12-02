import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, parseConfig, type PricingConfig, type PricingLimits } from "./config";
import { applyMinMax, evaluate, type EngineInput } from "./engine";

// 2026-12-03 is a Thursday. Dec 4 Fri, Dec 5 Sat, Dec 6 Sun, Dec 7 Mon.
const AS_OF = "2026-12-03";

const LIMITS: PricingLimits = {
  minPrice: 2000,
  maxPrice: 6000,
  roundingStep: 50,
  maxChangePct: 100,
  maxPremiumPct: 40,
  maxDiscountPct: 30,
};

const NEUTRAL_OCCUPANCY = { portfolioPct: 50, nearbyPct: 50, occupancyPct: 50 };

function input(overrides: Partial<EngineInput> = {}, config: Partial<PricingConfig> = {}): EngineInput {
  return {
    date: "2026-12-21", // Monday, 18 days out
    asOf: AS_OF,
    basePrice: 3000,
    currentPrice: null,
    limits: LIMITS,
    config: { ...DEFAULT_CONFIG, ...config },
    sellable: true,
    lock: null,
    occupancy: NEUTRAL_OCCUPANCY,
    pace: null,
    events: [],
    competitor: null,
    ...overrides,
  };
}

describe("dynamic pricing engine", () => {
  it("leaves an ordinary weekday at the base price and explains it", () => {
    const r = evaluate(input());
    expect(r.outcome).toBe("PRICED");
    expect(r.recommendedPrice).toBe(3000);
    expect(r.adjustments).toEqual([]);
    expect(r.steps[0]).toEqual({ label: "Base price", price: 3000 });
  });

  it("applies the configured day-of-week adjustments", () => {
    expect(evaluate(input({ date: "2026-12-18" })).recommendedPrice).toBe(3300); // Fri +10%
    expect(evaluate(input({ date: "2026-12-19" })).recommendedPrice).toBe(3600); // Sat +20%
    expect(evaluate(input({ date: "2026-12-20" })).recommendedPrice).toBe(3150); // Sun +5%
  });

  it("uses configured values rather than hardcoded ones", () => {
    const config = { ...DEFAULT_CONFIG, adjustments: { ...DEFAULT_CONFIG.adjustments, saturday: 30 } };
    expect(evaluate(input({ date: "2026-12-19", config })).recommendedPrice).toBe(3900);
  });

  it("never goes above the maximum price", () => {
    const r = evaluate(input({ date: "2026-12-19", limits: { ...LIMITS, maxPrice: 3300 } }));
    expect(r.recommendedPrice).toBe(3300);
    expect(r.steps.at(-1)?.label).toMatch(/maximum/);
  });

  it("never goes below the minimum price, rounding inward", () => {
    const limits = { ...LIMITS, minPrice: 2930 };
    const r = evaluate(input({ date: "2026-12-04", basePrice: 3000, occupancy: { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 } }, {}));
    // Fri +10, low occupancy -10, last minute -15 = -15% -> 2550, under a 2930 floor
    const floored = evaluate({ ...input({ date: "2026-12-04", occupancy: { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 } }), limits });
    expect(r.recommendedPrice).toBe(2550);
    expect(floored.recommendedPrice).toBe(2950);
    expect(floored.recommendedPrice).toBeGreaterThanOrEqual(limits.minPrice);
  });

  it("falls back to the exact limit when no rounding step fits inside the range", () => {
    expect(applyMinMax(100, { ...LIMITS, minPrice: 2010, maxPrice: 2040 })).toBe(2010);
    expect(applyMinMax(9000, { ...LIMITS, minPrice: 2010, maxPrice: 2040 })).toBe(2040);
  });

  it("caps the combined adjustment instead of stacking everything", () => {
    const r = evaluate(input({
      date: "2026-12-19", // Sat +20
      occupancy: { portfolioPct: 100, nearbyPct: 100, occupancyPct: 100 }, // +15
      pace: { current: 10, expected: 4, sample: 50 }, // +10
      events: [{ id: "e", name: "Festival", impact: "HIGH", adjustmentPct: 15, confidence: "HIGH" }], // +15
      competitor: { median: 4500, count: 5 }, // +5
    }));
    expect(r.rawTotalPct).toBe(65);
    expect(r.totalPct).toBe(40);
    expect(r.recommendedPrice).toBe(4200);
    expect(r.notes.join(" ")).toMatch(/capped/);
  });

  it("limits how far one recalculation can move the live price", () => {
    const r = evaluate(input({
      date: "2026-12-19",
      currentPrice: 3000,
      limits: { ...LIMITS, maxChangePct: 10 },
    }));
    expect(r.recommendedPrice).toBe(3300);
    expect(r.steps.some((s) => s.label.includes("±10%"))).toBe(true);
  });

  it("keeps a locked date at its locked price", () => {
    const r = evaluate(input({ date: "2026-12-19", lock: { price: 2800, reason: "Owner request" } }));
    expect(r.outcome).toBe("LOCKED");
    expect(r.recommendedPrice).toBe(2800);
  });

  it("keeps a lock without a price at the live price", () => {
    const r = evaluate(input({ date: "2026-12-19", currentPrice: 3100, lock: { price: null, reason: null } }));
    expect(r.recommendedPrice).toBe(3100);
  });

  it("does not reprice booked nights", () => {
    const r = evaluate(input({ date: "2026-12-19", sellable: false, currentPrice: 3200 }));
    expect(r.outcome).toBe("UNAVAILABLE");
    expect(r.recommendedPrice).toBe(3200);
  });

  it("discounts last-minute vacancies", () => {
    const r = evaluate(input({ date: "2026-12-03" })); // Thursday, tonight
    expect(r.adjustments.map((a) => a.key)).toContain("lastMinute");
    expect(r.recommendedPrice).toBe(2550);
  });

  it("does not discount far-out dates just because they're empty", () => {
    const r = evaluate(input({ date: "2027-01-25", occupancy: { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 } }));
    expect(r.adjustments.map((a) => a.key)).not.toContain("lowOccupancy");
    expect(r.occupancyPct).toBeNull();
  });

  it("redistributes the weight of missing signals instead of scoring them as zero", () => {
    const r = evaluate(input({ date: "2027-01-25", occupancy: { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 } }));
    const missing = r.signals.filter((s) => s.score === null).map((s) => s.key);
    expect(missing).toEqual(expect.arrayContaining(["occupancy", "pace", "competitor"]));
    const total = r.signals.reduce((s, x) => s + x.effectiveWeight, 0);
    expect(Math.round(total)).toBe(100);
    // Day of week 50, events 50, lead time 60 -> no artificial "zero demand".
    expect(r.demandScore).toBeGreaterThanOrEqual(50);
  });

  it("holds back an event premium until bookings support it", () => {
    const empty = { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 };
    const medium = evaluate(input({ occupancy: empty, events: [{ id: "e", name: "Expo", impact: "HIGH", adjustmentPct: 20, confidence: "MEDIUM" }] }));
    expect(medium.adjustments.find((a) => a.key === "event")).toBeUndefined();
    expect(medium.notes.join(" ")).toMatch(/held back/);

    const high = evaluate(input({ occupancy: empty, events: [{ id: "e", name: "Expo", impact: "HIGH", adjustmentPct: 20, confidence: "HIGH" }] }));
    expect(high.adjustments.find((a) => a.key === "event")?.pct).toBe(10);

    const supported = evaluate(input({ events: [{ id: "e", name: "Expo", impact: "HIGH", adjustmentPct: 20, confidence: "HIGH" }] }));
    expect(supported.adjustments.find((a) => a.key === "event")?.pct).toBe(20);
  });

  it("counts only the strongest of overlapping events", () => {
    const r = evaluate(input({
      events: [
        { id: "a", name: "A", impact: "MEDIUM", adjustmentPct: 10, confidence: "HIGH" },
        { id: "b", name: "B", impact: "HIGH", adjustmentPct: 25, confidence: "HIGH" },
      ],
    }));
    expect(r.adjustments.filter((a) => a.key === "event")).toHaveLength(1);
    expect(r.adjustments.find((a) => a.key === "event")?.pct).toBe(25);
  });

  it("classifies demand into four levels", () => {
    const hot = evaluate(input({
      date: "2026-12-19",
      occupancy: { portfolioPct: 100, nearbyPct: 100, occupancyPct: 100 },
      pace: { current: 10, expected: 4, sample: 50 },
      events: [{ id: "e", name: "Festival", impact: "VERY_HIGH", adjustmentPct: 15, confidence: "HIGH" }],
    }));
    expect(hot.demandLevel).toBe("VERY_HIGH");
    const cold = evaluate(input({ date: "2026-12-03", occupancy: { portfolioPct: 0, nearbyPct: 0, occupancyPct: 0 } }));
    expect(cold.demandLevel).toBe("LOW");
  });

  it("is deterministic", () => {
    const i = input({ date: "2026-12-19", pace: { current: 3, expected: 2, sample: 20 } });
    expect(evaluate(i)).toEqual(evaluate(structuredClone(i)));
  });
});

describe("parseConfig", () => {
  it("fills keys missing from an older stored config", () => {
    const parsed = parseConfig({ adjustments: { saturday: 25 } });
    expect(parsed.adjustments.saturday).toBe(25);
    expect(parsed.adjustments.friday).toBe(DEFAULT_CONFIG.adjustments.friday);
  });

  it("falls back to defaults for invalid stored values", () => {
    expect(parseConfig({ thresholds: { lowOccupancyPct: 90, highOccupancyPct: 50 } })).toEqual(DEFAULT_CONFIG);
    expect(parseConfig(null)).toEqual(DEFAULT_CONFIG);
  });
});
