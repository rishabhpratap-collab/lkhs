import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { buildQuote } from "@/lib/pricing/engine";
import { DEFAULT_CONFIG } from "../config";
import { approveOrReject, DecisionError } from "../decisions";
import { runPricingWhenFree } from "../testing";
import { todayInZone } from "../time";
import type { PriceChannelAdapter } from "./adapters";
import {
  confirmManualJob, processDueJobs, queueApprovedPrices, restoreWebsitePrice, retryJob,
} from "./publisher";

/**
 * Publishing against a real database: only approved prices go out, nothing
 * is sent twice, failures retry and then stop, a newer approval always wins,
 * website prices are read back, and a published price can be restored.
 */
describe("price publishing", () => {
  const marker = `vitest-publish-${Date.now()}`;
  let propertyId: string;
  let admin: User;
  const WEBSITE = ["WEBSITE"] as const;

  const failing: PriceChannelAdapter = {
    channel: "WEBSITE",
    publish: async () => ({ kind: "failed", message: "Channel is down", retryable: true }),
  };

  async function approveNights(n: number, offset = 5) {
    const recs = await db.priceRecommendation.findMany({
      where: { propertyId, status: "PENDING", date: { gte: addDays(todayInZone(), offset) } },
      orderBy: { date: "asc" },
      take: n,
    });
    expect(recs.length).toBe(n);
    await approveOrReject("APPROVE", { recommendationIds: recs.map((r) => r.id) }, admin);
    return recs;
  }

  /** What a guest would be charged on the website tonight for that night. */
  async function websitePrice(date: Date) {
    const property = await db.property.findUniqueOrThrow({
      where: { id: propertyId },
      include: { pricingRules: { where: { isActive: true } }, dailyRates: true },
    });
    return buildQuote({
      basePrice: Number(property.basePrice),
      cleaningFee: 0,
      checkIn: date,
      checkOut: addDays(date, 1),
      rules: property.pricingRules,
      dailyRateOverrides: Object.fromEntries(property.dailyRates.map((d) => [toISODate(d.date), Number(d.price)])),
    }).nights[0].price;
  }

  beforeAll(async () => {
    admin = await db.user.create({ data: { name: `Admin ${marker}`, email: `${marker}@example.test`, role: "ADMIN" } });
    const property = await db.property.create({
      data: {
        slug: marker,
        name: `Publish test ${marker}`,
        description: "Fixture property for the publishing test.",
        locationArea: "Test Area",
        addressLine: "1 Test Lane",
        maxGuests: 4,
        bedrooms: 2,
        bathrooms: 1,
        beds: 2,
        basePrice: 3000,
        units: { create: [{ name: "Unit A", maxGuests: 4, bedrooms: 2, bathrooms: 1, beds: 2 }] },
        pricingSettings: {
          create: { enabled: true, minPrice: 2000, maxPrice: 5000, maxChangePct: 50, config: DEFAULT_CONFIG },
        },
      },
    });
    propertyId = property.id;
    await runPricingWhenFree({ trigger: "MANUAL", userId: admin.id, propertyIds: [propertyId] });
  });

  afterAll(async () => {
    delete process.env.PRICE_PUBLISHING_CHANNELS;
    await db.priceSyncJob.deleteMany({ where: { propertyId } });
    await db.pricingRun.deleteMany({ where: { triggeredById: admin.id } });
    await db.property.delete({ where: { id: propertyId } });
    await db.user.delete({ where: { id: admin.id } });
  });

  it("publishes nothing while publishing is switched off", async () => {
    await approveNights(1, 5);
    expect(await queueApprovedPrices({ propertyIds: [propertyId], channels: [] })).toEqual({ jobs: 0, nights: 0 });
    expect(await processDueJobs({ channels: [] })).toMatchObject({ processed: 0 });
    expect(await db.priceSyncJob.count({ where: { propertyId } })).toBe(0);
  });

  it("publishes approved prices to the website once, and checks them", async () => {
    const queued = await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE], actorId: admin.id });
    expect(queued.jobs).toBe(1);
    // Queuing again finds nothing new - no duplicate job, no duplicate rows.
    expect(await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE] })).toEqual({ jobs: 0, nights: 0 });

    // Two processors at once: the job is claimed by exactly one.
    const [a, b] = await Promise.all([
      processDueJobs({ channels: [...WEBSITE] }),
      processDueJobs({ channels: [...WEBSITE] }),
    ]);
    expect(a.processed + b.processed).toBe(1);

    const job = await db.priceSyncJob.findFirstOrThrow({ where: { propertyId }, include: { history: true } });
    expect(job.status).toBe("SUCCEEDED");
    expect(job.verifiedAt).not.toBeNull();
    expect(job.history.every((h) => h.publishStatus === "VERIFIED")).toBe(true);

    const rec = await db.priceRecommendation.findUniqueOrThrow({ where: { id: job.history[0].recommendationId! } });
    expect(await websitePrice(rec.date)).toBe(Number(rec.decidedPrice));
  });

  it("retries a failing channel with growing gaps, then stops", async () => {
    const [rec] = await approveNights(1, 20);
    await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE] });
    const job = await db.priceSyncJob.findFirstOrThrow({ where: { propertyId, status: "QUEUED" } });

    let now = new Date();
    const first = await processDueJobs({ channels: [...WEBSITE], adapters: { WEBSITE: failing }, now });
    expect(first.retrying).toBe(1);
    let saved = await db.priceSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(saved.status).toBe("QUEUED");
    expect(saved.nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());

    // Not due yet - nothing happens.
    expect((await processDueJobs({ channels: [...WEBSITE], adapters: { WEBSITE: failing }, now })).processed).toBe(0);

    for (let i = 0; i < 4; i++) {
      now = new Date(now.getTime() + 4 * 60 * 60_000);
      await processDueJobs({ channels: [...WEBSITE], adapters: { WEBSITE: failing }, now });
    }
    saved = await db.priceSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(saved.status).toBe("FAILED");
    expect(saved.attempts).toBe(5);
    expect(saved.lastError).toMatch(/down/);
    const history = await db.priceHistory.findFirstOrThrow({ where: { syncJobId: job.id } });
    expect(history.publishStatus).toBe("FAILED");
    // The website price wasn't touched (an approved price always differs from the live one).
    expect(await websitePrice(rec.date)).not.toBe(Number(rec.recommendedPrice));

    await retryJob(job.id);
    await expect(retryJob(job.id)).rejects.toBeInstanceOf(DecisionError);
    await processDueJobs({ channels: [...WEBSITE] });
    saved = await db.priceSyncJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(saved.status).toBe("SUCCEEDED");
    expect(await websitePrice(rec.date)).toBe(Number(rec.recommendedPrice));
  });

  it("never lets an older queued price overwrite a newer approval", async () => {
    const [older] = await approveNights(1, 30);
    await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE] });
    const olderJob = await db.priceSyncJob.findFirstOrThrow({ where: { propertyId, status: "QUEUED" } });
    await processDueJobs({ channels: [...WEBSITE], adapters: { WEBSITE: failing } }); // fails, will retry

    // A newer approval for the same night, at a different price.
    const run = await db.pricingRun.create({
      data: { trigger: "MANUAL", engineVersion: "test", asOfDate: todayInZone(), triggeredById: admin.id, status: "SUCCESS" },
    });
    const newer = await db.priceRecommendation.create({
      data: {
        runId: run.id, propertyId, date: older.date, basePrice: 3000, currentPrice: 3000,
        recommendedPrice: 4444, demandScore: 80, demandLevel: "VERY_HIGH", factors: {}, inputsHash: "test",
        status: "APPROVED", decidedPrice: 4444, decidedById: admin.id, decidedAt: new Date(),
      },
    });
    await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE] });

    // The old job comes due again later and works this time - it must not send.
    await processDueJobs({ channels: [...WEBSITE], now: new Date(Date.now() + 2 * 60 * 60_000) });
    const oldHistory = await db.priceHistory.findFirstOrThrow({ where: { syncJobId: olderJob.id } });
    expect(oldHistory.publishStatus).toBe("SUPERSEDED");
    const newHistory = await db.priceHistory.findFirstOrThrow({ where: { recommendationId: newer.id } });
    expect(newHistory.publishStatus).toBe("VERIFIED");
    expect(await websitePrice(older.date)).toBe(4444);
  });

  it("restores the website price from before publishing, once", async () => {
    process.env.PRICE_PUBLISHING_CHANNELS = "WEBSITE";
    const [rec] = await approveNights(1, 45);
    const before = await websitePrice(rec.date);
    await queueApprovedPrices({ propertyIds: [propertyId], channels: [...WEBSITE] });
    await processDueJobs({ channels: [...WEBSITE] });
    expect(await websitePrice(rec.date)).toBe(Number((await db.priceRecommendation.findUniqueOrThrow({ where: { id: rec.id } })).decidedPrice));

    await restoreWebsitePrice(rec.id, admin);
    await processDueJobs({ channels: [...WEBSITE] });
    expect(await websitePrice(rec.date)).toBe(before);
    // No DailyRate was set before, so restoring removes it rather than pinning a price.
    expect(await db.dailyRate.count({ where: { propertyId, date: rec.date } })).toBe(0);
    await expect(restoreWebsitePrice(rec.id, admin)).rejects.toBeInstanceOf(DecisionError);
    delete process.env.PRICE_PUBLISHING_CHANNELS;
  });

  it("holds booking-site prices for manual entry until someone confirms", async () => {
    const channel = await db.channel.upsert({
      where: { code: "AIRBNB" },
      create: { code: "AIRBNB", name: "Airbnb" },
      update: {},
    });
    await db.channelProperty.create({ data: { channelId: channel.id, propertyId, externalListingId: "123" } });
    const [rec] = await approveNights(1, 50);

    await queueApprovedPrices({ propertyIds: [propertyId], channels: ["WEBSITE", "AIRBNB"] });
    const manual = await db.priceSyncJob.findFirstOrThrow({ where: { propertyId, channel: "AIRBNB" }, include: { history: true } });
    expect(manual.status).toBe("MANUAL_PENDING");
    expect(manual.history.map((h) => h.recommendationId)).toContain(rec.id);
    // The sweep doesn't touch manual batches.
    await processDueJobs({ channels: ["WEBSITE", "AIRBNB"] });
    expect((await db.priceSyncJob.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe("MANUAL_PENDING");

    expect(await confirmManualJob(manual.id)).toEqual({ nights: manual.history.length });
    const confirmed = await db.priceHistory.findMany({ where: { syncJobId: manual.id } });
    expect(confirmed.every((h) => h.publishStatus === "MANUAL_CONFIRMED")).toBe(true);
    await expect(confirmManualJob(manual.id)).rejects.toBeInstanceOf(DecisionError);
  });
});
