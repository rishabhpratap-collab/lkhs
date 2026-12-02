/**
 * Competitor rates typed into a spreadsheet and pasted or uploaded here -
 * the sanctioned way to get market data in (no scraping). Pure: matching a
 * name to a competitor is done against a list the caller passes in.
 *
 * Columns (header row required, any order, case-insensitive):
 *   competitor, stay_date, price        required
 *   observed_on, source, min_stay       optional
 * Dates are YYYY-MM-DD. Prices may include ₹ and commas.
 */

export type ParsedRate = {
  line: number;
  competitorId: string;
  stayDate: string;
  observedOn: string;
  price: number;
  source: string;
  minStay: number | null;
};

export type CsvError = { line: number; message: string };

export const CSV_TEMPLATE = "competitor,stay_date,price,observed_on,source,min_stay\n";

const MAX_ROWS = 5000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Splits one CSV line, honouring double-quoted fields with "" escapes. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      out.push(field.trim());
      field = "";
    } else {
      field += c;
    }
  }
  out.push(field.trim());
  return out;
}

function validDate(value: string) {
  if (!ISO.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function parseCompetitorCsv(
  text: string,
  competitors: { id: string; name: string }[],
  today: string,
): { rows: ParsedRate[]; errors: CsvError[] } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const rows: ParsedRate[] = [];
  const errors: CsvError[] = [];

  const header = splitCsvLine(lines[0] ?? "").map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  const col = (name: string) => header.indexOf(name);
  const missing = ["competitor", "stay_date", "price"].filter((c) => col(c) === -1);
  if (missing.length) {
    return { rows, errors: [{ line: 1, message: `Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}` }] };
  }

  const byName = new Map(competitors.map((c) => [c.name.trim().toLowerCase(), c.id]));

  for (let i = 1; i < lines.length; i++) {
    const lineNo = i + 1;
    if (!lines[i].trim()) continue;
    if (rows.length + errors.length >= MAX_ROWS) {
      errors.push({ line: lineNo, message: `Only ${MAX_ROWS} rows can be imported at once.` });
      break;
    }
    const cells = splitCsvLine(lines[i]);
    const get = (name: string) => (col(name) === -1 ? "" : cells[col(name)] ?? "");

    const name = get("competitor");
    const competitorId = byName.get(name.toLowerCase());
    if (!competitorId) {
      errors.push({ line: lineNo, message: name ? `Unknown competitor "${name}" - add it first.` : "Competitor is empty." });
      continue;
    }
    const stayDate = get("stay_date");
    if (!validDate(stayDate)) {
      errors.push({ line: lineNo, message: `Stay date "${stayDate}" isn't a YYYY-MM-DD date.` });
      continue;
    }
    const observedOn = get("observed_on") || today;
    if (!validDate(observedOn)) {
      errors.push({ line: lineNo, message: `Observed date "${observedOn}" isn't a YYYY-MM-DD date.` });
      continue;
    }
    if (observedOn > today) {
      errors.push({ line: lineNo, message: "Observed date is in the future." });
      continue;
    }
    const price = Number(get("price").replace(/[₹,\s]/g, ""));
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) {
      errors.push({ line: lineNo, message: `Price "${get("price")}" isn't a valid amount.` });
      continue;
    }
    const minStayRaw = get("min_stay");
    const minStay = minStayRaw ? Number(minStayRaw) : null;
    if (minStay !== null && (!Number.isInteger(minStay) || minStay < 1 || minStay > 365)) {
      errors.push({ line: lineNo, message: `Minimum stay "${minStayRaw}" isn't a whole number of nights.` });
      continue;
    }
    rows.push({
      line: lineNo,
      competitorId,
      stayDate,
      observedOn,
      price: Math.round(price * 100) / 100,
      source: (get("source") || "CSV import").slice(0, 100),
      minStay,
    });
  }

  return { rows, errors };
}
