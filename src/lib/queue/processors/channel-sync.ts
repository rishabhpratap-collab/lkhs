import { db } from "@/lib/db";
import { getBlockedDates } from "@/lib/booking/availability";
import { getOtaProvider } from "@/lib/channels/provider";
import { addDays, toISODate } from "@/lib/dates";
import { HORIZON_DAYS } from "@/lib/pricing/dynamic/config";
import { todayInZone } from "@/lib/pricing/dynamic/time";
import type { ChannelSyncJob } from "@/lib/queue";

/**
 * Pushes a property's calendar to an OTA: availability for every night, and a
 * price only where an approved dynamic price has been published to that
 * channel. Prices the website works out from its own rules are never sent -
 * nothing unapproved reaches a channel. (This used to price the whole window
 * as one stay, which also let long-stay and last-minute discounts leak onto
 * every night.)
 */
export async function processChannelSync(job: ChannelSyncJob) {
  const link = await db.channelProperty.findUnique({
    where: { id: job.channelPropertyId },
    include: { channel: true },
  });
  if (!link) return;

  const syncLog = await db.channelSyncLog.create({
    data: { channelPropertyId: link.id, direction: "PUSH", status: "RUNNING" },
  });

  if (!link.externalListingId) {
    await db.channelSyncLog.update({
      where: { id: syncLog.id },
      data: {
        status: "ERROR",
        message: "No listing ID mapped for this property yet.",
        finishedAt: new Date(),
      },
    });
    return;
  }

  const from = todayInZone();
  const to = addDays(from, HORIZON_DAYS - 1);

  const [published, blockedDates] = await Promise.all([
    db.priceHistory.findMany({
      where: {
        propertyId: link.propertyId,
        channel: link.channel.code,
        date: { gte: from, lte: to },
        publishStatus: { in: ["VERIFIED", "MANUAL_CONFIRMED"] },
      },
      orderBy: { createdAt: "desc" },
      select: { date: true, price: true },
    }),
    getBlockedDates(link.propertyId, from, to),
  ]);

  const priceByDate = new Map<string, number>();
  for (const p of published) {
    const key = toISODate(p.date);
    if (!priceByDate.has(key)) priceByDate.set(key, Number(p.price));
  }

  const blocked = new Set(blockedDates);
  const calendar = Array.from({ length: HORIZON_DAYS }, (_, i) => {
    const date = toISODate(addDays(from, i));
    return { date, available: !blocked.has(date), price: priceByDate.get(date) ?? null };
  });

  const provider = getOtaProvider(link.channel.code);
  const result = await provider.push({ externalListingId: link.externalListingId, calendar });

  await db.$transaction([
    db.channelSyncLog.update({
      where: { id: syncLog.id },
      data: {
        status: result.ok ? "SUCCESS" : "ERROR",
        message: result.message,
        finishedAt: new Date(),
      },
    }),
    db.channelProperty.update({
      where: { id: link.id },
      data: {
        status: result.ok ? "CONNECTED" : "ERROR",
        ...(result.ok ? { lastSyncAt: new Date() } : {}),
      },
    }),
  ]);
}
