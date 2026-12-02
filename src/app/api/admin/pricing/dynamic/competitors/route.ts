import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { safeHttpUrl } from "@/lib/safe-url";

const createSchema = z.object({
  name: z.string().trim().min(2, "Name the listing.").max(120),
  propertyType: z.enum(["VILLA", "APARTMENT", "HOME", "COTTAGE"]),
  locationArea: z.string().trim().min(2, "Add the area.").max(120),
  maxGuests: z.number().int().min(1).max(50),
  bedrooms: z.number().int().min(0).max(20).nullable().optional(),
  listingUrl: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(500).optional(),
});

const patchSchema = z.object({ id: z.string().min(1), isActive: z.boolean() });

/**
 * Comparable listings, entered by hand. The listing link is for staff to
 * look the place up themselves - nothing here ever fetches it.
 */
export async function POST(request: Request) {
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the listing details." }, { status: 400 });
  }
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  if (scope) return NextResponse.json({ error: "Competitors are managed portfolio-wide." }, { status: 403 });

  const data = parsed.data;
  const url = data.listingUrl ? safeHttpUrl(data.listingUrl) : null;
  if (data.listingUrl && !url) {
    return NextResponse.json({ error: "The listing link should be a normal web address starting with https://." }, { status: 400 });
  }
  const exists = await db.competitor.findFirst({
    where: { name: { equals: data.name, mode: "insensitive" } },
    select: { id: true },
  });
  if (exists) return NextResponse.json({ error: "A competitor with that name already exists." }, { status: 409 });

  const competitor = await db.competitor.create({
    data: {
      name: data.name,
      propertyType: data.propertyType,
      locationArea: data.locationArea,
      maxGuests: data.maxGuests,
      bedrooms: data.bedrooms ?? null,
      listingUrl: url,
      notes: data.notes || null,
    },
  });
  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "COMPETITOR_CREATED",
      entityType: "Competitor",
      entityId: competitor.id,
      summary: `${competitor.name} added (${competitor.locationArea}, sleeps ${competitor.maxGuests})`,
    },
  });
  return NextResponse.json({ id: competitor.id });
}

export async function PATCH(request: Request) {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "We couldn't read that request." }, { status: 400 });
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  if (scope) return NextResponse.json({ error: "Competitors are managed portfolio-wide." }, { status: 403 });

  const competitor = await db.competitor.update({
    where: { id: parsed.data.id },
    data: { isActive: parsed.data.isActive },
  }).catch(() => null);
  if (!competitor) return NextResponse.json({ error: "That competitor no longer exists." }, { status: 404 });

  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "COMPETITOR_UPDATED",
      entityType: "Competitor",
      entityId: competitor.id,
      summary: `${competitor.name} ${competitor.isActive ? "tracked again" : "no longer tracked"}`,
    },
  });
  return NextResponse.json({ ok: true });
}
