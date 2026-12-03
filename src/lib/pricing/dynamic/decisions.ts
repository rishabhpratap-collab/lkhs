import { Prisma, type PriceDecisionAction, type User } from "@prisma/client";
import { db } from "@/lib/db";
import { toISODate } from "@/lib/dates";
import { todayInZone } from "./time";

/**
 * The approval step - the only way a recommendation becomes a price that may
 * be published. Every change writes a PriceDecision row (who, when, what
 * price) alongside the recommendation's own status, and only PENDING rows for
 * tonight or later can be decided, so a stale screen can't approve a night
 * that's already passed or been replaced.
 *
 * Approving does not publish anything: publishing picks up APPROVED rows
 * separately, and only once it's switched on.
 */

export class DecisionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

type Actor = Pick<User, "id" | "name">;

/** Upper bound on one bulk action - 90 nights x 5 properties with headroom. */
export const MAX_BULK = 500;

export type DecisionTarget =
  | { recommendationIds: string[] }
  | { propertyId: string; allPending: true };

export async function approveOrReject(
  action: "APPROVE" | "REJECT",
  target: DecisionTarget,
  actor: Actor,
  note?: string,
) {
  const today = todayInZone();
  const status = action === "APPROVE" ? "APPROVED" : "REJECTED";
  const filter = "recommendationIds" in target
    ? Prisma.sql`id = ANY(${target.recommendationIds}::text[])`
    : Prisma.sql`"propertyId" = ${target.propertyId}`;

  if ("recommendationIds" in target && target.recommendationIds.length > MAX_BULK) {
    throw new DecisionError(`Select at most ${MAX_BULK} nights at a time.`);
  }

  return db.$transaction(async (tx) => {
    // One statement, so two people acting at once can't both decide a row:
    // whoever's UPDATE lands second finds it no longer PENDING.
    const decided = await tx.$queryRaw<{ id: string; recommendedPrice: Prisma.Decimal }[]>`
      UPDATE "PriceRecommendation"
      SET status = ${status}::"RecommendationStatus",
          "decidedPrice" = ${action === "APPROVE" ? Prisma.sql`"recommendedPrice"` : Prisma.sql`NULL`},
          "decidedById" = ${actor.id},
          "decidedAt" = now()
      WHERE status = 'PENDING' AND date >= ${toISODate(today)}::date AND ${filter}
      RETURNING id, "recommendedPrice"`;

    if (decided.length > 0) {
      await tx.priceDecision.createMany({
        data: decided.map((r) => ({
          recommendationId: r.id,
          action: action as PriceDecisionAction,
          price: action === "APPROVE" ? r.recommendedPrice : null,
          note: note ?? null,
          userId: actor.id,
          userName: actor.name,
        })),
      });
    }
    const requested = "recommendationIds" in target ? target.recommendationIds.length : decided.length;
    return { decided: decided.length, skipped: Math.max(0, requested - decided.length) };
  });
}

/** Approve one night at a price the admin typed in instead of the recommendation. */
export async function approveEdited(recommendationId: string, price: number, actor: Actor, note?: string) {
  const rec = await db.priceRecommendation.findUnique({
    where: { id: recommendationId },
    select: { status: true, date: true, property: { select: { pricingSettings: true } } },
  });
  if (!rec) throw new DecisionError("That recommendation no longer exists.", 404);
  if (rec.status !== "PENDING") throw new DecisionError("That night has already been decided or replaced. Refresh and try again.", 409);
  if (rec.date < todayInZone()) throw new DecisionError("That night has already passed.", 409);
  assertWithinLimits(price, rec.property.pricingSettings);

  return db.$transaction(async (tx) => {
    const { count } = await tx.priceRecommendation.updateMany({
      where: { id: recommendationId, status: "PENDING" },
      data: { status: "APPROVED", decidedPrice: price, decidedById: actor.id, decidedAt: new Date() },
    });
    if (count === 0) throw new DecisionError("Someone else decided that night first. Refresh to see it.", 409);
    await tx.priceDecision.create({
      data: { recommendationId, action: "EDIT_AND_APPROVE", price, note: note ?? null, userId: actor.id, userName: actor.name },
    });
    return { decided: 1, skipped: 0 };
  });
}

/**
 * Puts an approved or rejected night back to "needs review". Only while the
 * decision is still the current one for that night and nothing has been
 * published from it - restoring an already-published price is a new
 * publish, handled by the publishing step.
 */
export async function undoDecision(recommendationId: string, actor: Actor, note?: string) {
  const rec = await db.priceRecommendation.findUnique({
    where: { id: recommendationId },
    select: {
      status: true,
      date: true,
      propertyId: true,
      createdAt: true,
      _count: { select: { history: true } },
    },
  });
  if (!rec) throw new DecisionError("That recommendation no longer exists.", 404);
  if (rec.status !== "APPROVED" && rec.status !== "REJECTED") {
    throw new DecisionError("Only an approved or rejected night can be undone.", 409);
  }
  if (rec.date < todayInZone()) throw new DecisionError("That night has already passed.", 409);
  if (rec._count.history > 0) throw new DecisionError("This price has already gone to the publishing queue, so it can't be undone here - restore the earlier price instead.", 409);

  const newer = await db.priceRecommendation.count({
    where: {
      propertyId: rec.propertyId,
      date: rec.date,
      createdAt: { gt: rec.createdAt },
      status: { not: "SUPERSEDED" },
    },
  });
  if (newer > 0) throw new DecisionError("A newer recommendation has replaced this one - decide that one instead.", 409);

  return db.$transaction(async (tx) => {
    const { count } = await tx.priceRecommendation.updateMany({
      where: { id: recommendationId, status: rec.status },
      data: { status: "PENDING", decidedPrice: null, decidedById: null, decidedAt: null },
    });
    if (count === 0) throw new DecisionError("That night changed while you were looking. Refresh and try again.", 409);
    await tx.priceDecision.create({
      data: { recommendationId, action: "UNDO", note: note ?? null, userId: actor.id, userName: actor.name },
    });
    return { decided: 1, skipped: 0 };
  });
}

type Limits = { minPrice: Prisma.Decimal; maxPrice: Prisma.Decimal } | null;

export function assertWithinLimits(price: number, settings: Limits) {
  if (!Number.isFinite(price) || price <= 0) throw new DecisionError("Enter a price above zero.");
  if (!settings) throw new DecisionError("Set up this property's pricing limits first.");
  const min = Number(settings.minPrice);
  const max = Number(settings.maxPrice);
  if (price < min || price > max) {
    throw new DecisionError(`The price must be between ₹${min} and ₹${max}, this property's limits.`);
  }
}

/**
 * Locks a range of nights. Recommendations nobody has acted on - and
 * approvals that haven't been published - give way to the lock; the caller
 * then recalculates so the calendar shows the locked price.
 */
export async function createLock(
  input: { propertyId: string; startDate: Date; endDate: Date; price: number | null; reason: string | null },
  actor: Actor,
) {
  if (input.endDate < input.startDate) throw new DecisionError("The end date can't be before the start date.");
  if (input.endDate < todayInZone()) throw new DecisionError("Those nights have already passed.");
  const settings = await db.pricingSettings.findUnique({ where: { propertyId: input.propertyId } });
  if (input.price !== null) assertWithinLimits(input.price, settings);

  return db.$transaction(async (tx) => {
    const lock = await tx.priceLock.create({ data: { ...input, createdById: actor.id } });
    await tx.priceRecommendation.updateMany({
      where: {
        propertyId: input.propertyId,
        date: { gte: input.startDate, lte: input.endDate },
        OR: [{ status: "PENDING" }, { status: "APPROVED", history: { none: {} } }],
      },
      data: { status: "SUPERSEDED" },
    });
    return lock;
  });
}

export async function releaseLock(lockId: string, actor: Actor) {
  const lock = await db.priceLock.findUnique({ where: { id: lockId } });
  if (!lock || lock.releasedAt) throw new DecisionError("That lock has already been removed.", 404);
  return db.$transaction(async (tx) => {
    const released = await tx.priceLock.update({
      where: { id: lockId },
      data: { releasedAt: new Date(), releasedById: actor.id },
    });
    // The LOCKED placeholders make way for fresh recommendations.
    await tx.priceRecommendation.updateMany({
      where: {
        propertyId: lock.propertyId,
        date: { gte: lock.startDate, lte: lock.endDate },
        status: "LOCKED",
      },
      data: { status: "SUPERSEDED" },
    });
    return released;
  });
}
