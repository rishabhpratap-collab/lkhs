import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { DEFAULT_CONFIG } from "./config";
import {
  approveEdited, approveOrReject, createLock, DecisionError, releaseLock, undoDecision,
} from "./decisions";
import { runPricingWhenFree } from "./testing";
import { todayInZone } from "./time";

/**
 * The approval workflow against a real database: decisions are recorded with
 * who and when, nothing is decided twice, and the nightly run respects
 * approvals, rejections and locks. Uses its own throwaway property and admin.
 */
describe("pricing decisions", () => {
  const marker = `vitest-pricing-${Date.now()}`;
  let propertyId: string;
  let admin: User;

  async function recalc() {
    return runPricingWhenFree({ trigger: "MANUAL", userId: admin.id, propertyIds: [propertyId] });
  }

  /** The standing (newest, not superseded) recommendation for each night. */
  async function standing() {
    const recs = await db.priceRecommendation.findMany({
      where: { propertyId, status: { not: "SUPERSEDED" } },
      orderBy: { createdAt: "desc" },
    });
    const byDate = new Map<string, (typeof recs)[number]>();
    for (const r of recs) if (!byDate.has(toISODate(r.date))) byDate.set(toISODate(r.date), r);
    return byDate;
  }

  async function pendingIds(n: number) {
    const recs = await db.priceRecommendation.findMany({
      where: { propertyId, status: "PENDING", date: { gte: addDays(todayInZone(), 5) } },
      orderBy: { date: "asc" },
      take: n,
    });
    expect(recs.length).toBe(n);
    return recs;
  }

  beforeAll(async () => {
    admin = await db.user.create({ data: { name: `Admin ${marker}`, email: `${marker}@example.test`, role: "ADMIN" } });
    const property = await db.property.create({
      data: {
        slug: marker,
        name: `Pricing test ${marker}`,
        description: "Fixture property for the pricing decisions test.",
        locationArea: "Test Area",
        addressLine: "1 Test Lane",
        maxGuests: 4,
        bedrooms: 2,
        bathrooms: 1,
        beds: 2,
        basePrice: 3000,
        units: { create: [{ name: "Unit A", maxGuests: 4, bedrooms: 2, bathrooms: 1, beds: 2 }] },
        pricingSettings: {
          create: {
            enabled: true,
            minPrice: 2000,
            maxPrice: 5000,
            maxChangePct: 50,
            config: DEFAULT_CONFIG,
          },
        },
      },
    });
    propertyId = property.id;
    await recalc();
  });

  afterAll(async () => {
    await db.pricingRun.deleteMany({ where: { triggeredById: admin.id } });
    await db.property.delete({ where: { id: propertyId } });
    await db.user.delete({ where: { id: admin.id } });
  });

  it("approves selected nights once, recording who and when", async () => {
    const recs = await pendingIds(2);
    const ids = recs.map((r) => r.id);

    const first = await approveOrReject("APPROVE", { recommendationIds: ids }, admin);
    expect(first).toEqual({ decided: 2, skipped: 0 });

    const saved = await db.priceRecommendation.findMany({ where: { id: { in: ids } }, include: { decisions: true } });
    for (const r of saved) {
      expect(r.status).toBe("APPROVED");
      expect(Number(r.decidedPrice)).toBe(Number(r.recommendedPrice));
      expect(r.decidedById).toBe(admin.id);
      expect(r.decidedAt).not.toBeNull();
      expect(r.decisions).toHaveLength(1);
      expect(r.decisions[0].userName).toBe(admin.name);
    }

    // A second click (or a second admin) finds nothing left to decide.
    expect(await approveOrReject("APPROVE", { recommendationIds: ids }, admin)).toEqual({ decided: 0, skipped: 2 });
    expect(await db.priceDecision.count({ where: { recommendationId: { in: ids } } })).toBe(2);
  });

  it("never lets two simultaneous approvals both win", async () => {
    const [rec] = await pendingIds(1);
    const results = await Promise.all([
      approveOrReject("APPROVE", { recommendationIds: [rec.id] }, admin),
      approveOrReject("APPROVE", { recommendationIds: [rec.id] }, admin),
    ]);
    expect(results.reduce((s, r) => s + r.decided, 0)).toBe(1);
    expect(await db.priceDecision.count({ where: { recommendationId: rec.id } })).toBe(1);
  });

  it("keeps approved and rejected nights out of the next recalculation", async () => {
    const [toApprove, toReject] = await pendingIds(2);
    await approveOrReject("APPROVE", { recommendationIds: [toApprove.id] }, admin);
    await approveOrReject("REJECT", { recommendationIds: [toReject.id] }, admin);

    const run = await recalc();
    expect((run.summary as { held: number }).held).toBeGreaterThanOrEqual(2);

    const now = await standing();
    expect(now.get(toISODate(toApprove.date))?.id).toBe(toApprove.id);
    expect(now.get(toISODate(toReject.date))?.id).toBe(toReject.id);
  });

  it("leaves exactly one standing recommendation per night after repeated runs", async () => {
    await recalc();
    await recalc();
    const rows = await db.priceRecommendation.groupBy({
      by: ["date"],
      where: { propertyId, status: { not: "SUPERSEDED" } },
      _count: true,
    });
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.filter((r) => r._count > 1)).toEqual([]);
  });

  it("keeps a waiting approval even when the new calculation says 'no change'", async () => {
    const [rec] = await pendingIds(1);
    await approveOrReject("APPROVE", { recommendationIds: [rec.id] }, admin);
    // The live price now matches the approved price, so a fresh calculation
    // for this night would come out as UNCHANGED.
    await db.dailyRate.create({ data: { propertyId, date: rec.date, price: rec.recommendedPrice } });
    await recalc();
    const rows = await db.priceRecommendation.findMany({ where: { propertyId, date: rec.date, status: { not: "SUPERSEDED" } } });
    expect(rows.map((r) => r.id)).toEqual([rec.id]);
    await db.dailyRate.deleteMany({ where: { propertyId, date: rec.date } });
  });

  it("lets a booking replace an approval that hasn't been published", async () => {
    const [rec] = await pendingIds(1);
    await approveOrReject("APPROVE", { recommendationIds: [rec.id] }, admin);
    const unit = await db.unit.findFirstOrThrow({ where: { propertyId } });
    await db.inventoryNight.create({ data: { unitId: unit.id, date: rec.date, blockReason: "Test block" } });
    await recalc();
    const rows = await db.priceRecommendation.findMany({ where: { propertyId, date: rec.date, status: { not: "SUPERSEDED" } } });
    expect(rows.map((r) => r.status)).toEqual(["BOOKED"]);
    // The decision itself is still on record.
    expect(await db.priceDecision.count({ where: { recommendationId: rec.id, action: "APPROVE" } })).toBe(1);
    await db.inventoryNight.deleteMany({ where: { unitId: unit.id, date: rec.date } });
  });

  it("only accepts an edited price inside the property's limits", async () => {
    const [rec] = await pendingIds(1);
    await expect(approveEdited(rec.id, 9000, admin)).rejects.toBeInstanceOf(DecisionError);
    await expect(approveEdited(rec.id, 1500, admin)).rejects.toThrow(/between/);

    await approveEdited(rec.id, 3333, admin, "Owner asked");
    const saved = await db.priceRecommendation.findUnique({ where: { id: rec.id }, include: { decisions: true } });
    expect(saved?.status).toBe("APPROVED");
    expect(Number(saved?.decidedPrice)).toBe(3333);
    expect(saved?.decisions[0]).toMatchObject({ action: "EDIT_AND_APPROVE", note: "Owner asked" });
  });

  it("undoes a decision back to review, once", async () => {
    const [rec] = await pendingIds(1);
    await approveOrReject("APPROVE", { recommendationIds: [rec.id] }, admin);
    await undoDecision(rec.id, admin);

    const saved = await db.priceRecommendation.findUnique({ where: { id: rec.id }, include: { decisions: { orderBy: { createdAt: "asc" } } } });
    expect(saved?.status).toBe("PENDING");
    expect(saved?.decidedPrice).toBeNull();
    expect(saved?.decisions.map((d) => d.action)).toEqual(["APPROVE", "UNDO"]);
    await expect(undoDecision(rec.id, admin)).rejects.toBeInstanceOf(DecisionError);
  });

  it("locks nights at a fixed price and releases them", async () => {
    const start = addDays(todayInZone(), 40);
    const end = addDays(start, 1);
    await expect(
      createLock({ propertyId, startDate: start, endDate: end, price: 99999, reason: null }, admin),
    ).rejects.toBeInstanceOf(DecisionError);

    const lock = await createLock({ propertyId, startDate: start, endDate: end, price: 4200, reason: "Owner rate" }, admin);
    await recalc();
    let now = await standing();
    for (const d of [start, end]) {
      const r = now.get(toISODate(d));
      expect(r?.status).toBe("LOCKED");
      expect(Number(r?.recommendedPrice)).toBe(4200);
    }

    await releaseLock(lock.id, admin);
    await expect(releaseLock(lock.id, admin)).rejects.toBeInstanceOf(DecisionError);
    await recalc();
    now = await standing();
    expect(now.get(toISODate(start))?.status).not.toBe("LOCKED");
  });

  it("refuses to decide nights that have already passed", async () => {
    const run = await db.pricingRun.create({
      data: { trigger: "MANUAL", engineVersion: "test", asOfDate: addDays(todayInZone(), -3), triggeredById: admin.id, status: "SUCCESS" },
    });
    const past = await db.priceRecommendation.create({
      data: {
        runId: run.id,
        propertyId,
        date: addDays(todayInZone(), -1),
        basePrice: 3000,
        currentPrice: 3000,
        recommendedPrice: 3300,
        demandScore: 50,
        demandLevel: "MODERATE",
        factors: {},
        inputsHash: "test",
        status: "PENDING",
      },
    });
    expect(await approveOrReject("APPROVE", { recommendationIds: [past.id] }, admin)).toEqual({ decided: 0, skipped: 1 });
    await expect(approveEdited(past.id, 3000, admin)).rejects.toThrow(/passed/);
  });
});
