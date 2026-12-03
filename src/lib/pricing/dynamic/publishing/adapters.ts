import type { ChannelCode } from "@prisma/client";
import { db } from "@/lib/db";
import { parseISODate } from "@/lib/dates";

/**
 * Where approved prices go. Each channel gets an adapter; the publisher
 * (publisher.ts) never needs to know which kind it's talking to.
 *
 * - WEBSITE writes the approved price as that night's DailyRate, which the
 *   direct booking site already treats as the price (src/lib/pricing/engine.ts).
 * - OTAs have no authorised API for this account, so their adapter is
 *   "manual": the job waits for someone to enter the prices on the extranet
 *   (CSV export) and confirm. A channel manager adapter (Beds24, Hostaway,
 *   etc.) implements the same interface and replaces the manual one for the
 *   channels it covers - nothing else changes.
 */

const CHANNELS: ChannelCode[] = ["WEBSITE", "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP"];
export const MANUAL_CHANNELS: ChannelCode[] = ["AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP"];

export const CHANNEL_NAMES: Record<ChannelCode, string> = {
  WEBSITE: "Website",
  AIRBNB: "Airbnb",
  BOOKING_COM: "Booking.com",
  AGODA: "Agoda",
  MAKEMYTRIP: "MakeMyTrip / Goibibo",
};

/**
 * Channels allowed to receive prices, from PRICE_PUBLISHING_CHANNELS
 * (comma-separated, e.g. "WEBSITE,AIRBNB"). Empty - the default - means
 * recommendation-only: nothing is published anywhere. Changing it needs a
 * redeploy, which is deliberate.
 */
export function enabledPublishChannels(raw = process.env.PRICE_PUBLISHING_CHANNELS): ChannelCode[] {
  if (!raw) return [];
  const wanted = raw.split(",").map((s) => s.trim().toUpperCase());
  return CHANNELS.filter((c) => wanted.includes(c));
}

export type PublishNight = {
  date: string; // YYYY-MM-DD
  price: number;
  recommendationId: string | null;
  /** Website only: the night's DailyRate before this publish (null = none). */
  previousOverride: number | null;
  /** Website only: remove the DailyRate instead of setting one (restoring rules pricing). */
  clearOverride?: boolean;
};

export type PublishContext = {
  propertyId: string;
  channel: ChannelCode;
  externalListingId: string | null;
  nights: PublishNight[];
};

export type PublishOutcome =
  | { kind: "published"; message: string }
  | { kind: "manual"; message: string }
  | { kind: "failed"; message: string; retryable: boolean };

export interface PriceChannelAdapter {
  readonly channel: ChannelCode;
  publish(ctx: PublishContext): Promise<PublishOutcome>;
  /** Reads back what the channel now holds. Adapters without it can't be verified. */
  verify?(ctx: PublishContext): Promise<{ ok: boolean; message: string }>;
}

export class WebsiteAdapter implements PriceChannelAdapter {
  readonly channel = "WEBSITE" as const;

  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    // One transaction, and upserts: re-running the same job leaves the same
    // result, so a retry after a timeout can't double anything up.
    await db.$transaction(
      ctx.nights.map((n) => {
        const date = parseISODate(n.date);
        return n.clearOverride
          ? db.dailyRate.deleteMany({ where: { propertyId: ctx.propertyId, date } })
          : db.dailyRate.upsert({
              where: { propertyId_date: { propertyId: ctx.propertyId, date } },
              create: { propertyId: ctx.propertyId, date, price: n.price },
              update: { price: n.price },
            });
      }),
    );
    return { kind: "published", message: `Set ${ctx.nights.length} website price${ctx.nights.length === 1 ? "" : "s"}.` };
  }

  async verify(ctx: PublishContext) {
    const rows = await db.dailyRate.findMany({
      where: { propertyId: ctx.propertyId, date: { in: ctx.nights.map((n) => parseISODate(n.date)) } },
    });
    const byDate = new Map(rows.map((r) => [r.date.toISOString().slice(0, 10), Number(r.price)]));
    const wrong = ctx.nights.filter((n) => (n.clearOverride ? byDate.has(n.date) : byDate.get(n.date) !== n.price));
    return wrong.length === 0
      ? { ok: true, message: "Website prices read back and match." }
      : { ok: false, message: `Website price didn't match after saving for ${wrong.map((n) => n.date).join(", ")}.` };
  }
}

export class ManualAdapter implements PriceChannelAdapter {
  constructor(readonly channel: ChannelCode) {}
  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    return {
      kind: "manual",
      message: `${ctx.nights.length} price${ctx.nights.length === 1 ? "" : "s"} to enter on ${CHANNEL_NAMES[this.channel]} by hand.`,
    };
  }
}

export function getPriceAdapter(channel: ChannelCode): PriceChannelAdapter {
  return channel === "WEBSITE" ? new WebsiteAdapter() : new ManualAdapter(channel);
}
