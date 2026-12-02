import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { pricingConfigSchema, pricingLimitsSchema } from "@/lib/pricing/dynamic/config";

const schema = z.object({
  propertyId: z.string().min(1),
  enabled: z.boolean(),
  minStay: z.number().int().min(1).max(30),
  limits: pricingLimitsSchema,
  config: pricingConfigSchema,
});

/**
 * Saves one property's dynamic-pricing settings. Changing settings never
 * changes a live price by itself - it only affects the next recalculation.
 */
export async function PUT(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Check the pricing settings." },
      { status: 400 },
    );
  }
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  if (scope) return NextResponse.json({ error: "Pricing is managed portfolio-wide." }, { status: 403 });

  const { propertyId, enabled, minStay, limits, config } = parsed.data;
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { name: true, basePrice: true, pricingSettings: true },
  });
  if (!property) {
    return NextResponse.json({ error: "That property no longer exists." }, { status: 404 });
  }

  const base = Number(property.basePrice);
  if (base < limits.minPrice || base > limits.maxPrice) {
    return NextResponse.json(
      { error: `The base rate (₹${base}) must sit between the minimum and maximum price.` },
      { status: 400 },
    );
  }

  const data = {
    enabled,
    minStay,
    minPrice: limits.minPrice,
    maxPrice: limits.maxPrice,
    roundingStep: limits.roundingStep,
    maxChangePct: limits.maxChangePct,
    maxPremiumPct: limits.maxPremiumPct,
    maxDiscountPct: limits.maxDiscountPct,
    config: config as Prisma.InputJsonValue,
    updatedById: user.id,
  };

  const saved = await db.pricingSettings.upsert({
    where: { propertyId },
    create: { propertyId, ...data },
    update: data,
  });

  const before = property.pricingSettings;
  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "PRICING_SETTINGS_UPDATED",
      entityType: "PricingSettings",
      entityId: saved.id,
      summary: `${property.name} · dynamic pricing ${enabled ? "on" : "off"}, ₹${limits.minPrice}-₹${limits.maxPrice}`,
      metadata: {
        before: before
          ? {
              enabled: before.enabled,
              minStay: before.minStay,
              minPrice: Number(before.minPrice),
              maxPrice: Number(before.maxPrice),
              roundingStep: before.roundingStep,
              maxChangePct: Number(before.maxChangePct),
              maxPremiumPct: Number(before.maxPremiumPct),
              maxDiscountPct: Number(before.maxDiscountPct),
              config: before.config,
            }
          : null,
        after: { enabled, minStay, ...limits, config },
      } as Prisma.InputJsonValue,
    },
  });

  return NextResponse.json({ ok: true });
}
