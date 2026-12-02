import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { PricingRunInProgressError, runDynamicPricing, type RunSummary } from "@/lib/pricing/dynamic/run";

// Ten properties x 90 nights is well under a second of maths; most of this
// budget is database round trips over the pooler.
export const maxDuration = 60;

const schema = z.object({ propertyId: z.string().min(1).optional() });

/**
 * "Recalculate now". Runs in the request rather than on the queue so it works
 * even when the worker is down. Only produces recommendations - never
 * publishes a price.
 */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "We couldn't start that recalculation." }, { status: 400 });
  }
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  // Pricing is a portfolio screen; property-scoped managers don't run it.
  if (scope) return NextResponse.json({ error: "Pricing is managed portfolio-wide." }, { status: 403 });

  try {
    const run = await runDynamicPricing({
      trigger: "MANUAL",
      userId: user.id,
      propertyIds: parsed.data.propertyId ? [parsed.data.propertyId] : undefined,
    });
    const summary = run.summary as unknown as RunSummary;

    await db.auditLog.create({
      data: {
        userId: user.id,
        userName: user.name,
        action: "PRICING_RUN",
        entityType: "PricingRun",
        entityId: run.id,
        summary: `Recalculated ${summary.properties} propert${summary.properties === 1 ? "y" : "ies"} - ${summary.pending} prices to review`,
      },
    });

    return NextResponse.json({
      runId: run.id,
      properties: summary.properties,
      pending: summary.pending,
      unchanged: summary.unchanged,
    });
  } catch (error) {
    if (error instanceof PricingRunInProgressError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error("[pricing] manual run failed:", error);
    return NextResponse.json({ error: "The recalculation failed. It's been logged - try again shortly." }, { status: 500 });
  }
}
