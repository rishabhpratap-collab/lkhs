import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { parseISODate } from "@/lib/dates";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");

const fields = z.object({
  name: z.string().trim().min(2, "Name the event.").max(120),
  location: z.string().trim().min(1).max(120).default("Indore"),
  startDate: isoDate,
  endDate: isoDate,
  impact: z.enum(["LOW", "MEDIUM", "HIGH", "VERY_HIGH"]),
  adjustmentPct: z.number().min(-50, "Keep the adjustment between -50% and +100%.").max(100, "Keep the adjustment between -50% and +100%."),
  confidence: z.enum(["LOW", "MEDIUM", "HIGH"]),
  propertyTypes: z.array(z.enum(["VILLA", "APARTMENT", "HOME", "COTTAGE"])).default([]),
  recurrence: z.enum(["NONE", "YEARLY"]),
  notes: z.string().trim().max(500).optional(),
}).refine((e) => e.endDate >= e.startDate, { message: "The end date can't be before the start date.", path: ["endDate"] })
  .refine((e) => e.recurrence === "NONE" || daysBetween(e.startDate, e.endDate) <= 31, {
    message: "A yearly event can last at most a month.",
    path: ["endDate"],
  });

function daysBetween(a: string, b: string) {
  return (parseISODate(b).getTime() - parseISODate(a).getTime()) / 86_400_000;
}

const patchSchema = z.object({ id: z.string().min(1), isActive: z.boolean() });
const deleteSchema = z.object({ id: z.string().min(1) });

async function guard() {
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth;
  if (auth.scope) {
    return { error: NextResponse.json({ error: "The event calendar is managed portfolio-wide." }, { status: 403 }) };
  }
  return auth;
}

function badRequest(error: z.ZodError) {
  return NextResponse.json({ error: error.issues[0]?.message ?? "Check the event details." }, { status: 400 });
}

/**
 * Indore demand calendar. Events feed the next recalculation; they never
 * change a live price directly, and the engine only applies an event's
 * premium when bookings back it up.
 */
export async function POST(request: Request) {
  const parsed = fields.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const auth = await guard();
  if ("error" in auth) return auth.error;
  const { user } = auth;
  const e = parsed.data;

  const event = await db.localEvent.create({
    data: {
      ...e,
      notes: e.notes || null,
      startDate: parseISODate(e.startDate),
      endDate: parseISODate(e.endDate),
      createdById: user.id,
    },
  });
  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "PRICING_EVENT_CREATED",
      entityType: "LocalEvent",
      entityId: event.id,
      summary: `${e.name} · ${e.startDate} to ${e.endDate} (${e.adjustmentPct > 0 ? "+" : ""}${e.adjustmentPct}%)`,
    },
  });
  return NextResponse.json({ id: event.id });
}

export async function PATCH(request: Request) {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const auth = await guard();
  if ("error" in auth) return auth.error;
  const { user } = auth;

  const event = await db.localEvent.update({
    where: { id: parsed.data.id },
    data: { isActive: parsed.data.isActive },
  }).catch(() => null);
  if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });

  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "PRICING_EVENT_UPDATED",
      entityType: "LocalEvent",
      entityId: event.id,
      summary: `${event.name} ${event.isActive ? "switched on" : "switched off"}`,
    },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const auth = await guard();
  if ("error" in auth) return auth.error;
  const { user } = auth;

  const event = await db.localEvent.delete({ where: { id: parsed.data.id } }).catch(() => null);
  if (!event) return NextResponse.json({ error: "That event no longer exists." }, { status: 404 });

  // Past recommendations keep their own copy of the event in `factors`, so
  // removing it here doesn't erase why an old price was suggested.
  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "PRICING_EVENT_DELETED",
      entityType: "LocalEvent",
      entityId: event.id,
      summary: `${event.name} removed`,
      metadata: { name: event.name, startDate: event.startDate, endDate: event.endDate, adjustmentPct: Number(event.adjustmentPct) },
    },
  });
  return NextResponse.json({ ok: true });
}
