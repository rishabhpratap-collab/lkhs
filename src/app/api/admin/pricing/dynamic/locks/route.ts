import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { PRICE_APPROVE_ROLES } from "@/lib/auth/roles";
import { parseISODate } from "@/lib/dates";
import { createLock, DecisionError, releaseLock } from "@/lib/pricing/dynamic/decisions";
import { PricingRunInProgressError, runDynamicPricing } from "@/lib/pricing/dynamic/run";

export const maxDuration = 60;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");

const createSchema = z.object({
  propertyId: z.string().min(1),
  startDate: isoDate,
  endDate: isoDate,
  price: z.number().positive().nullable().optional(),
  reason: z.string().trim().max(200).optional(),
});

const deleteSchema = z.object({ id: z.string().min(1) });

/**
 * Recalculates the property so the calendar reflects the change straight
 * away. If a run is already going, the next one picks it up - the lock
 * itself is saved either way.
 */
async function refresh(propertyId: string, userId: string) {
  try {
    await runDynamicPricing({ trigger: "MANUAL", userId, propertyIds: [propertyId] });
    return true;
  } catch (error) {
    if (!(error instanceof PricingRunInProgressError)) console.error("[pricing] refresh after lock failed:", error);
    return false;
  }
}

/** Lock nights at a fixed price (or at whatever is live). Admin-only. */
export async function POST(request: Request) {
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the lock details." }, { status: 400 });
  }
  const auth = await guardApi(PRICE_APPROVE_ROLES, "Only admins can lock prices.");
  if ("error" in auth) return auth.error;
  const { user } = auth;
  const data = parsed.data;

  const property = await db.property.findUnique({ where: { id: data.propertyId }, select: { name: true } });
  if (!property) return NextResponse.json({ error: "That property no longer exists." }, { status: 404 });

  try {
    const lock = await createLock(
      {
        propertyId: data.propertyId,
        startDate: parseISODate(data.startDate),
        endDate: parseISODate(data.endDate),
        price: data.price ?? null,
        reason: data.reason || null,
      },
      user,
    );
    await db.auditLog.create({
      data: {
        userId: user.id,
        userName: user.name,
        action: "PRICE_LOCKED",
        entityType: "PriceLock",
        entityId: lock.id,
        summary: `${property.name} · ${data.startDate} to ${data.endDate} locked${data.price ? ` at ₹${data.price}` : ""}`,
      },
    });
    const refreshed = await refresh(data.propertyId, user.id);
    return NextResponse.json({ id: lock.id, refreshed });
  } catch (error) {
    if (error instanceof DecisionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[pricing] lock failed:", error);
    return NextResponse.json({ error: "The lock didn't save. Try again." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "We couldn't read that request." }, { status: 400 });
  const auth = await guardApi(PRICE_APPROVE_ROLES, "Only admins can unlock prices.");
  if ("error" in auth) return auth.error;
  const { user } = auth;

  try {
    const lock = await releaseLock(parsed.data.id, user);
    await db.auditLog.create({
      data: {
        userId: user.id,
        userName: user.name,
        action: "PRICE_UNLOCKED",
        entityType: "PriceLock",
        entityId: lock.id,
        summary: `Unlocked ${lock.startDate.toISOString().slice(0, 10)} to ${lock.endDate.toISOString().slice(0, 10)}`,
      },
    });
    const refreshed = await refresh(lock.propertyId, user.id);
    return NextResponse.json({ ok: true, refreshed });
  } catch (error) {
    if (error instanceof DecisionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[pricing] unlock failed:", error);
    return NextResponse.json({ error: "The lock wasn't removed. Try again." }, { status: 500 });
  }
}
