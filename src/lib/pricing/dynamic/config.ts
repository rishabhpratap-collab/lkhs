import { z } from "zod";

/**
 * Bump when the calculation changes in a way that would give a different
 * price for the same inputs. Stored on every PricingRun so any past
 * recommendation can be reproduced with the code that made it.
 */
export const ENGINE_VERSION = "1.0.0";

/** How far ahead recommendations are generated. */
export const HORIZON_DAYS = 90;

const pct = z.number().min(-90).max(200);

/**
 * Everything an admin can tune per property, beyond the hard limits that
 * live in their own PricingSettings columns. Percentages are whole numbers
 * (10 = +10%).
 */
export const pricingConfigSchema = z.object({
  adjustments: z.object({
    friday: pct,
    saturday: pct,
    sunday: pct,
    /** Monday-Thursday nights. */
    weekday: pct,
    highOccupancy: pct,
    lowOccupancy: pct,
    paceAboveTarget: pct,
    lastMinute: pct,
    advanceBooking: pct,
    /** Used for an event that has no adjustment of its own. */
    highDemandEvent: pct,
    competitorHigher: pct,
  }),
  thresholds: z.object({
    highOccupancyPct: z.number().min(1).max(100),
    lowOccupancyPct: z.number().min(0).max(99),
    /** Low-occupancy discount only applies this close to the date - far-out
     * dates are always emptier, which isn't a sign of weak demand. */
    lowOccupancyWithinDays: z.number().int().min(0).max(90),
    /** Beyond this, occupancy is only counted if something is already booked. */
    occupancyHorizonDays: z.number().int().min(1).max(365),
    lastMinuteDays: z.number().int().min(0).max(30),
    advanceBookingDays: z.number().int().min(1).max(365),
    paceAboveTargetPct: z.number().min(0).max(500),
    /** Fewer past bookings than this and pace is reported as unavailable. */
    minPaceSample: z.number().int().min(1).max(1000),
    competitorHigherPct: z.number().min(0).max(500),
    minCompetitorRates: z.number().int().min(1).max(50),
    competitorMaxAgeDays: z.number().int().min(1).max(90),
  }),
  features: z.object({
    occupancyPricing: z.boolean(),
    eventPricing: z.boolean(),
    competitorPricing: z.boolean(),
  }),
  weights: z.object({
    occupancy: z.number().min(0).max(100),
    pace: z.number().min(0).max(100),
    dayOfWeek: z.number().min(0).max(100),
    events: z.number().min(0).max(100),
    competitor: z.number().min(0).max(100),
    leadTime: z.number().min(0).max(100),
  }),
}).refine((c) => c.thresholds.lowOccupancyPct < c.thresholds.highOccupancyPct, {
  message: "Low-occupancy threshold must be below the high-occupancy threshold.",
  path: ["thresholds", "lowOccupancyPct"],
}).refine((c) => Object.values(c.weights).some((w) => w > 0), {
  message: "At least one demand weight must be above zero.",
  path: ["weights"],
});

export type PricingConfig = z.infer<typeof pricingConfigSchema>;

export const DEFAULT_CONFIG: PricingConfig = {
  adjustments: {
    friday: 10,
    saturday: 20,
    sunday: 5,
    weekday: 0,
    highOccupancy: 15,
    lowOccupancy: -10,
    paceAboveTarget: 10,
    lastMinute: -15,
    advanceBooking: 0,
    highDemandEvent: 15,
    competitorHigher: 5,
  },
  thresholds: {
    highOccupancyPct: 80,
    lowOccupancyPct: 25,
    lowOccupancyWithinDays: 14,
    occupancyHorizonDays: 30,
    lastMinuteDays: 3,
    advanceBookingDays: 60,
    paceAboveTargetPct: 20,
    minPaceSample: 10,
    competitorHigherPct: 15,
    minCompetitorRates: 3,
    competitorMaxAgeDays: 14,
  },
  features: {
    occupancyPricing: true,
    eventPricing: true,
    competitorPricing: true,
  },
  weights: {
    occupancy: 25,
    pace: 20,
    dayOfWeek: 15,
    events: 15,
    competitor: 15,
    leadTime: 10,
  },
};

/**
 * Reads a stored config, filling any keys added in later versions from the
 * defaults so older rows keep working. Invalid stored values fall back to
 * defaults rather than crashing a scheduled run.
 */
export function parseConfig(raw: unknown): PricingConfig {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof PricingConfig, object>>;
  const merged = {
    adjustments: { ...DEFAULT_CONFIG.adjustments, ...(obj.adjustments ?? {}) },
    thresholds: { ...DEFAULT_CONFIG.thresholds, ...(obj.thresholds ?? {}) },
    features: { ...DEFAULT_CONFIG.features, ...(obj.features ?? {}) },
    weights: { ...DEFAULT_CONFIG.weights, ...(obj.weights ?? {}) },
  };
  const parsed = pricingConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_CONFIG;
}

/** Hard limits that sit in their own PricingSettings columns. */
export type PricingLimits = {
  minPrice: number;
  maxPrice: number;
  roundingStep: number;
  maxChangePct: number;
  maxPremiumPct: number;
  maxDiscountPct: number;
};

export const pricingLimitsSchema = z.object({
  minPrice: z.number().positive("Minimum price must be above zero."),
  maxPrice: z.number().positive(),
  roundingStep: z.number().int().min(1).max(1000),
  maxChangePct: z.number().min(1).max(100),
  maxPremiumPct: z.number().min(0).max(300),
  maxDiscountPct: z.number().min(0).max(90),
}).refine((l) => l.minPrice <= l.maxPrice, {
  message: "Minimum price can't be above the maximum.",
  path: ["minPrice"],
});

/** Sensible starting limits for a property that hasn't been set up yet. */
export function defaultLimitsFor(basePrice: number): PricingLimits {
  return {
    minPrice: Math.round((basePrice * 0.7) / 50) * 50,
    maxPrice: Math.round((basePrice * 1.6) / 50) * 50,
    roundingStep: 50,
    maxChangePct: 15,
    maxPremiumPct: 40,
    maxDiscountPct: 30,
  };
}
