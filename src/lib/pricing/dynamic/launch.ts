import "server-only";
import { db } from "@/lib/db";
import { addDays } from "@/lib/dates";
import { enabledPublishChannels, CHANNEL_NAMES } from "./publishing/adapters";
import { todayInZone } from "./time";

export type CheckState = "done" | "todo" | "warning" | "info";
export type LaunchCheck = { key: string; state: CheckState; title: string; detail: string };

/**
 * Readiness before (and health after) switching publishing on, worked out
 * from live data rather than ticked by hand.
 */
export async function getLaunchChecklist(): Promise<LaunchCheck[]> {
  const now = new Date();
  const today = todayInZone();
  const channels = enabledPublishChannels();

  const [properties, lastScheduled, failedRuns, decisions, upcomingEvents, failedJobs, lastWebsiteJob, otaLinks] =
    await Promise.all([
      db.property.findMany({
        where: { excludeFromBackOffice: false, status: "ACTIVE" },
        select: { id: true, pricingSettings: { select: { enabled: true } } },
      }),
      db.pricingRun.findFirst({ where: { trigger: "SCHEDULED" }, orderBy: { startedAt: "desc" } }),
      db.pricingRun.count({ where: { status: "FAILED", startedAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } } }),
      db.priceDecision.count({ where: { createdAt: { gte: new Date(now.getTime() - 14 * 86_400_000) } } }),
      db.localEvent.count({
        where: { isActive: true, OR: [{ recurrence: "YEARLY" }, { endDate: { gte: today, lte: addDays(today, 90) } }] },
      }),
      db.priceSyncJob.count({ where: { status: "FAILED" } }),
      db.priceSyncJob.findFirst({ where: { channel: "WEBSITE", status: { in: ["SUCCEEDED", "FAILED"] } }, orderBy: { updatedAt: "desc" } }),
      db.channelProperty.count({ where: { externalListingId: { not: null }, channel: { code: { not: "WEBSITE" } } } }),
    ]);

  const enabled = properties.filter((p) => p.pricingSettings?.enabled).length;
  const hoursSinceRun = lastScheduled ? (now.getTime() - lastScheduled.startedAt.getTime()) / 3_600_000 : null;

  const checks: LaunchCheck[] = [
    {
      key: "properties",
      state: enabled === 0 ? "todo" : enabled < properties.length ? "warning" : "done",
      title: "Properties set up",
      detail: `${enabled} of ${properties.length} active properties have dynamic pricing switched on with price limits (Settings tab).`,
    },
    {
      key: "daily-run",
      state: hoursSinceRun === null ? "todo" : hoursSinceRun <= 26 && lastScheduled?.status === "SUCCESS" ? "done" : "warning",
      title: "Nightly recalculation running",
      detail:
        hoursSinceRun === null
          ? "No 3 am run yet. Check the worker (Railway) is deployed with this version."
          : lastScheduled?.status !== "SUCCESS"
            ? `The last 3 am run failed: ${lastScheduled?.error ?? "unknown error"}.`
            : hoursSinceRun > 26
              ? `The last 3 am run was ${Math.round(hoursSinceRun)} hours ago - the worker may be down.`
              : `Last 3 am run ${Math.round(hoursSinceRun)} hours ago, succeeded.`,
    },
    {
      key: "failures",
      state: failedRuns === 0 ? "done" : "warning",
      title: "No failed recalculations this week",
      detail: failedRuns === 0 ? "Every recalculation in the last 7 days succeeded." : `${failedRuns} recalculation${failedRuns === 1 ? "" : "s"} failed in the last 7 days.`,
    },
    {
      key: "reviewing",
      state: decisions > 0 ? "done" : "todo",
      title: "Recommendations being reviewed",
      detail: decisions > 0
        ? `${decisions} approval decisions in the last two weeks.`
        : "Approve or reject a few weeks of recommendations before publishing, to get a feel for them.",
    },
    {
      key: "backtest",
      state: "info",
      title: "Backtest checked",
      detail: "Look at the backtest on the Analytics tab: nights that sold should score higher demand than nights that didn't.",
    },
    {
      key: "events",
      state: upcomingEvents > 0 ? "done" : "todo",
      title: "Event calendar filled in",
      detail: upcomingEvents > 0 ? `${upcomingEvents} active events in the next 90 days or repeating yearly.` : "No upcoming events - add Indore festivals and holidays on the Market tab.",
    },
    {
      key: "publishing",
      state: channels.length ? "done" : "info",
      title: "Publishing switched on",
      detail: channels.length
        ? `Publishing to ${channels.map((c) => CHANNEL_NAMES[c]).join(", ")}.`
        : "Off (recommendation-only). When the checks above are green, set PRICE_PUBLISHING_CHANNELS=WEBSITE on the app and the worker.",
    },
  ];

  if (channels.includes("WEBSITE")) {
    checks.push({
      key: "website-publish",
      state: !lastWebsiteJob ? "info" : lastWebsiteJob.status === "SUCCEEDED" ? "done" : "warning",
      title: "Website prices publishing",
      detail: !lastWebsiteJob
        ? "Nothing published to the website yet - approve a price to test it end to end."
        : lastWebsiteJob.status === "SUCCEEDED"
          ? "The latest website batch was published and read back successfully."
          : `The latest website batch failed: ${lastWebsiteJob.lastError ?? "unknown error"}.`,
    });
  }
  if (failedJobs > 0) {
    checks.push({
      key: "failed-jobs",
      state: "warning",
      title: "Failed publishing batches",
      detail: `${failedJobs} batch${failedJobs === 1 ? "" : "es"} gave up after retrying - see Recent publishing below.`,
    });
  }
  if (channels.some((c) => c !== "WEBSITE")) {
    checks.push({
      key: "ota-mapping",
      state: otaLinks > 0 ? "done" : "warning",
      title: "Booking-site listings mapped",
      detail: otaLinks > 0
        ? `${otaLinks} property-to-listing links set up on Booking sites.`
        : "Publishing to booking sites is on, but no listings are mapped yet (Booking sites page), so nothing will be listed for entry.",
    });
  }
  return checks;
}
