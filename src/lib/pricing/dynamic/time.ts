/**
 * LKS properties run on India time. The rest of the app normalises dates to
 * UTC midnight (see src/lib/dates.ts) and uses `todayUTC()`, which is still
 * "yesterday" between 00:00 and 05:30 IST. Pricing works out "today" in
 * Asia/Kolkata explicitly, then keeps the same UTC-midnight representation
 * so dates compare cleanly with @db.Date columns.
 */

export const PROPERTY_TIMEZONE = "Asia/Kolkata";

/** The calendar date it currently is in `timeZone`, as a UTC-midnight Date. */
export function todayInZone(now: Date = new Date(), timeZone = PROPERTY_TIMEZONE): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
}

/** Whole days from `from` to `to`, both UTC-midnight dates. */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}
