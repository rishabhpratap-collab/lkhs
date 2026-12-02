import type { PricingRun } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays } from "@/lib/dates";
import type { RunSummary } from "./run";
import { todayInZone } from "./time";

/**
 * The morning note after the scheduled run: how many prices are waiting and
 * how busy the next fortnight looks. In-app only (the bell) - it isn't
 * urgent enough for a push or an email. Nothing is sent when there's nothing
 * to review.
 */
export async function notifyPricingSummary(run: PricingRun) {
  const summary = run.summary as unknown as RunSummary | null;
  if (run.status !== "SUCCESS" || !summary) return null;

  const pending = await db.priceRecommendation.findMany({
    where: { status: "PENDING", date: { gte: todayInZone() } },
    select: { propertyId: true },
  });
  if (pending.length === 0) return null;

  const properties = new Set(pending.map((p) => p.propertyId)).size;
  const today = todayInZone();
  const busy = await db.priceRecommendation.count({
    where: {
      runId: run.id,
      demandLevel: { in: ["HIGH", "VERY_HIGH"] },
      date: { gte: today, lte: addDays(today, 13) },
      status: { notIn: ["BOOKED"] },
    },
  });

  return db.notification.create({
    data: {
      type: "PRICING_RECOMMENDATION",
      title: `${pending.length} price${pending.length === 1 ? "" : "s"} to review`,
      body:
        `Across ${properties} propert${properties === 1 ? "y" : "ies"}.` +
        (busy > 0 ? ` ${busy} unsold night${busy === 1 ? "" : "s"} in the next two weeks look${busy === 1 ? "s" : ""} busy.` : ""),
      severity: "INFO",
      link: "/admin/pricing",
    },
  });
}

/** A scheduled run that failed shouldn't fail silently. */
export async function notifyPricingFailure(error: unknown) {
  return db.notification.create({
    data: {
      type: "PRICING_RECOMMENDATION",
      title: "Daily pricing recalculation failed",
      body: `${error instanceof Error ? error.message.slice(0, 200) : "Unknown error"}. Prices weren't changed. Try "Recalculate now" on the Pricing page.`,
      severity: "WARNING",
      link: "/admin/pricing",
    },
  });
}
