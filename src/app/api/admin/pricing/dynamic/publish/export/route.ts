import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { toISODate } from "@/lib/dates";
import { CHANNEL_NAMES, MANUAL_CHANNELS } from "@/lib/pricing/dynamic/publishing/adapters";
import type { ChannelCode } from "@prisma/client";

function csvCell(value: string | number | null) {
  if (value === null) return "";
  const s = String(value);
  // Quote anything with separators, and defuse spreadsheet formulas.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Prices waiting to be typed into one OTA's extranet, as a CSV - one row per
 * property and night, with the listing ID and the price it replaces.
 */
export async function GET(request: Request) {
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  if (auth.scope) return NextResponse.json({ error: "Publishing is managed portfolio-wide." }, { status: 403 });

  const channel = new URL(request.url).searchParams.get("channel") as ChannelCode | null;
  if (!channel || !MANUAL_CHANNELS.includes(channel)) {
    return NextResponse.json({ error: "Choose a booking site to export." }, { status: 400 });
  }

  const rows = await db.priceHistory.findMany({
    where: { channel, publishStatus: "MANUAL_PENDING" },
    orderBy: [{ propertyId: "asc" }, { date: "asc" }],
    include: {
      property: {
        select: {
          name: true,
          channelProperties: { where: { channel: { code: channel } }, select: { externalListingId: true } },
        },
      },
    },
  });

  const header = ["property", "listing_id", "night", "weekday", "new_price", "previous_price", "batch"];
  const lines = rows.map((r) => {
    const date = toISODate(r.date);
    return [
      r.property.name,
      r.property.channelProperties[0]?.externalListingId ?? "",
      date,
      new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" }),
      Number(r.price),
      r.previousPrice === null ? null : Number(r.previousPrice),
      r.syncJobId,
    ].map(csvCell).join(",");
  });

  const name = CHANNEL_NAMES[channel].toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return new Response([header.join(","), ...lines].join("\n") + "\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="prices-to-enter-${name}-${toISODate(new Date())}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
