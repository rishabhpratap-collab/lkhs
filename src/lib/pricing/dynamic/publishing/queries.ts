import "server-only";
import type { ChannelCode } from "@prisma/client";
import { db } from "@/lib/db";
import { toISODate } from "@/lib/dates";
import { todayInZone } from "../time";
import { enabledPublishChannels, MANUAL_CHANNELS } from "./adapters";

export async function getPublishingOverview() {
  const today = todayInZone();
  const enabled = enabledPublishChannels();

  const [approvedAwaiting, jobs, manualRows] = await Promise.all([
    // Approved, upcoming, and not yet queued to any channel.
    db.priceRecommendation.count({
      where: { status: "APPROVED", date: { gte: today }, history: { none: {} } },
    }),
    db.priceSyncJob.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        property: { select: { name: true } },
        createdBy: { select: { name: true } },
        _count: { select: { history: true } },
      },
    }),
    db.priceHistory.findMany({
      where: { publishStatus: "MANUAL_PENDING" },
      orderBy: { date: "asc" },
      select: { channel: true, syncJobId: true, date: true, property: { select: { name: true } } },
    }),
  ]);

  const manual = MANUAL_CHANNELS.map((channel) => {
    const rows = manualRows.filter((r) => r.channel === channel);
    const batches = new Map<string, { jobId: string; property: string; nights: number; first: string; last: string }>();
    for (const r of rows) {
      if (!r.syncJobId) continue;
      const date = toISODate(r.date);
      const b = batches.get(r.syncJobId) ?? { jobId: r.syncJobId, property: r.property.name, nights: 0, first: date, last: date };
      b.nights++;
      if (date < b.first) b.first = date;
      if (date > b.last) b.last = date;
      batches.set(r.syncJobId, b);
    }
    return { channel, nights: rows.length, batches: [...batches.values()] };
  }).filter((c) => c.nights > 0 || enabled.includes(c.channel));

  return {
    enabled,
    approvedAwaiting,
    manual,
    jobs: jobs.map((j) => ({
      id: j.id,
      createdAt: j.createdAt.toISOString(),
      property: j.property.name,
      channel: j.channel as ChannelCode,
      status: j.status,
      attempts: j.attempts,
      nights: j._count.history,
      lastError: j.lastError,
      nextAttemptAt: j.nextAttemptAt?.toISOString() ?? null,
      verifiedAt: j.verifiedAt?.toISOString() ?? null,
      createdBy: j.createdBy?.name ?? null,
    })),
  };
}

export type PublishingOverview = Awaited<ReturnType<typeof getPublishingOverview>>;
