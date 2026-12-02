import { describe, expect, it } from "vitest";
import { parseCompetitorCsv, splitCsvLine } from "./competitor-csv";

const COMPETITORS = [
  { id: "c1", name: "Vijay Nagar Suites" },
  { id: "c2", name: "Palasia Stay, Indore" },
];
const TODAY = "2026-12-03";

describe("parseCompetitorCsv", () => {
  it("reads valid rows in any column order, with defaults", () => {
    const csv = [
      "Price,Stay Date,Competitor,Source",
      '"₹4,500",2026-12-19,vijay nagar suites,Airbnb listing',
      '3200,2026-12-20,"Palasia Stay, Indore",',
    ].join("\n");
    const { rows, errors } = parseCompetitorCsv(csv, COMPETITORS, TODAY);
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { line: 2, competitorId: "c1", stayDate: "2026-12-19", observedOn: TODAY, price: 4500, source: "Airbnb listing", minStay: null },
      { line: 3, competitorId: "c2", stayDate: "2026-12-20", observedOn: TODAY, price: 3200, source: "CSV import", minStay: null },
    ]);
  });

  it("reports each bad row with its line number and keeps the good ones", () => {
    const csv = [
      "competitor,stay_date,price,observed_on,min_stay",
      "Unknown Place,2026-12-19,3000,,",
      "Vijay Nagar Suites,19/12/2026,3000,,",
      "Vijay Nagar Suites,2026-02-30,3000,,",
      "Vijay Nagar Suites,2026-12-19,free,,",
      "Vijay Nagar Suites,2026-12-19,3000,2027-01-01,",
      "Vijay Nagar Suites,2026-12-19,3000,,1.5",
      "",
      "Vijay Nagar Suites,2026-12-21,3000,2026-12-01,2",
    ].join("\r\n");
    const { rows, errors } = parseCompetitorCsv(csv, COMPETITORS, TODAY);
    expect(errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ line: 9, observedOn: "2026-12-01", minStay: 2 });
  });

  it("rejects a file without the required columns", () => {
    const { errors } = parseCompetitorCsv("name,date\nx,y", COMPETITORS, TODAY);
    expect(errors[0].message).toMatch(/competitor, stay_date, price/);
  });
});

describe("splitCsvLine", () => {
  it("handles quotes and escaped quotes", () => {
    expect(splitCsvLine('a,"b, c","say ""hi"""')).toEqual(["a", "b, c", 'say "hi"']);
  });
});
