import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { toISODate } from "@/lib/dates";
import { parseCompetitorCsv, type ParsedRate } from "@/lib/pricing/dynamic/competitor-csv";
import { todayInZone } from "@/lib/pricing/dynamic/time";

export const maxDuration = 60;

const MAX_IMPORT = 2000;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");

const schema = z.union([
  z.object({
    rate: z.object({
      competitorId: z.string().min(1),
      stayDate: isoDate,
      price: z.number().positive("Enter a price above zero.").max(1_000_000),
      observedOn: isoDate.optional(),
      minStay: z.number().int().min(1).max(365).nullable().optional(),
      source: z.string().trim().max(100).optional(),
    }),
  }),
  z.object({
    csv: z.string().min(1, "The file is empty.").max(1_000_000, "That file is too large - split it up."),
    /** Check only: report what would be imported without saving. */
    dryRun: z.boolean().optional(),
  }),
]);

/**
 * Saves rates keyed on competitor + stay date + observed date + source, so
 * re-importing a corrected sheet updates prices instead of duplicating them.
 */
async function saveRates(rows: Omit<ParsedRate, "line">[], userId: string) {
  if (rows.length === 0) return { inserted: 0, updated: 0 };
  const result = await db.$queryRaw<{ inserted: boolean }[]>`
    INSERT INTO "CompetitorRate" (id, "competitorId", "stayDate", "observedOn", price, "minStay", source, "createdById", "createdAt")
    SELECT gen_random_uuid()::text, t.competitor_id, t.stay_date, t.observed_on, t.price, t.min_stay, t.source, ${userId}, now()
    FROM unnest(
      ${rows.map((r) => r.competitorId)}::text[],
      ${rows.map((r) => r.stayDate)}::text[]::date[],
      ${rows.map((r) => r.observedOn)}::text[]::date[],
      ${rows.map((r) => r.price)}::numeric[],
      ${rows.map((r) => r.minStay)}::int[],
      ${rows.map((r) => r.source)}::text[]
    ) AS t(competitor_id, stay_date, observed_on, price, min_stay, source)
    ON CONFLICT ("competitorId", "stayDate", "observedOn", source)
    DO UPDATE SET price = EXCLUDED.price, "minStay" = EXCLUDED."minStay"
    RETURNING (xmax = 0) AS inserted`;
  const inserted = result.filter((r) => r.inserted).length;
  return { inserted, updated: result.length - inserted };
}

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the rate details." }, { status: 400 });
  }
  const auth = await guardApi(INVENTORY_ROLES);
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  if (scope) return NextResponse.json({ error: "Competitor rates are managed portfolio-wide." }, { status: 403 });

  const today = toISODate(todayInZone());

  if ("rate" in parsed.data) {
    const r = parsed.data.rate;
    const observedOn = r.observedOn ?? today;
    if (observedOn > today) return NextResponse.json({ error: "The observed date can't be in the future." }, { status: 400 });
    const competitor = await db.competitor.findUnique({ where: { id: r.competitorId }, select: { name: true } });
    if (!competitor) return NextResponse.json({ error: "That competitor no longer exists." }, { status: 404 });

    const saved = await saveRates(
      [{ competitorId: r.competitorId, stayDate: r.stayDate, observedOn, price: r.price, minStay: r.minStay ?? null, source: r.source || "Manual entry" }],
      user.id,
    );
    await db.auditLog.create({
      data: {
        userId: user.id,
        userName: user.name,
        action: "COMPETITOR_RATE_ADDED",
        entityType: "Competitor",
        entityId: r.competitorId,
        summary: `${competitor.name} · ${r.stayDate} at ₹${r.price}`,
      },
    });
    return NextResponse.json(saved);
  }

  const competitors = await db.competitor.findMany({ select: { id: true, name: true } });
  const { rows, errors } = parseCompetitorCsv(parsed.data.csv, competitors, today);
  if (rows.length > MAX_IMPORT) {
    return NextResponse.json({ error: `Import at most ${MAX_IMPORT} rows at a time.` }, { status: 400 });
  }
  if (parsed.data.dryRun || errors.length > 0) {
    // Nothing is saved while any row has a problem - fix the file and re-import.
    return NextResponse.json({ valid: rows.length, errors: errors.slice(0, 50), errorCount: errors.length, saved: false });
  }

  const saved = await saveRates(rows, user.id);
  await db.auditLog.create({
    data: {
      userId: user.id,
      userName: user.name,
      action: "COMPETITOR_RATES_IMPORTED",
      entityType: "CompetitorRate",
      summary: `Imported ${rows.length} competitor rates (${saved.inserted} new, ${saved.updated} updated)`,
    },
  });
  return NextResponse.json({ ...saved, valid: rows.length, errors: [], errorCount: 0, saved: true });
}
