"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Download, ExternalLink, Loader2, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import type { PropertyType } from "@prisma/client";
import { Field, fieldControlClass, NativeSelect } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { CSV_TEMPLATE } from "@/lib/pricing/dynamic/competitor-csv";
import type { CompetitorRow } from "@/lib/pricing/dynamic/market";
import { formatDateShort } from "@/lib/format";
import { cn } from "@/lib/utils";

const TYPES: PropertyType[] = ["APARTMENT", "HOME", "VILLA", "COTTAGE"];
const label = (t: string) => t.charAt(0) + t.slice(1).toLowerCase();

async function post(url: string, method: string, body: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "That didn't save.");
  return data;
}

type ImportCheck = { valid: number; errorCount: number; errors: { line: number; message: string }[]; saved: boolean };

export function MarketCompetitors({ competitors, today }: { competitors: CompetitorRow[]; today: string }) {
  const router = useRouter();
  const active = competitors.filter((c) => c.isActive);
  const [busy, setBusy] = useState<string | null>(null);
  const [listing, setListing] = useState({ name: "", propertyType: "APARTMENT" as PropertyType, locationArea: "", maxGuests: "4", bedrooms: "", listingUrl: "" });
  const [rate, setRate] = useState({ competitorId: active[0]?.id ?? "", stayDate: today, price: "", minStay: "" });
  const [csv, setCsv] = useState("");
  const [check, setCheck] = useState<ImportCheck | null>(null);

  async function run<T>(key: string, work: () => Promise<T>, ok?: (r: T) => string) {
    setBusy(key);
    try {
      const result = await work();
      if (ok) toast.success(ok(result));
      router.refresh();
      return result;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't save.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function addListing() {
    const saved = await run("listing", () =>
      post("/api/admin/pricing/dynamic/competitors", "POST", {
        name: listing.name,
        propertyType: listing.propertyType,
        locationArea: listing.locationArea,
        maxGuests: Number(listing.maxGuests),
        bedrooms: listing.bedrooms ? Number(listing.bedrooms) : null,
        listingUrl: listing.listingUrl || undefined,
      }), () => "Competitor added");
    if (saved) setListing({ name: "", propertyType: "APARTMENT", locationArea: "", maxGuests: "4", bedrooms: "", listingUrl: "" });
  }

  async function addRate() {
    const saved = await run("rate", () =>
      post("/api/admin/pricing/dynamic/competitor-rates", "POST", {
        rate: {
          competitorId: rate.competitorId,
          stayDate: rate.stayDate,
          price: Number(rate.price),
          minStay: rate.minStay ? Number(rate.minStay) : null,
        },
      }), (r: { inserted: number }) => (r.inserted ? "Rate saved" : "Rate updated"));
    if (saved) setRate((r) => ({ ...r, price: "", minStay: "" }));
  }

  async function importCsv(dryRun: boolean) {
    const result = await run<ImportCheck & { inserted?: number; updated?: number }>(
      dryRun ? "check" : "import",
      () => post("/api/admin/pricing/dynamic/competitor-rates", "POST", { csv, dryRun }),
    );
    if (!result) return;
    setCheck(result);
    if (result.saved) {
      toast.success(`Imported ${result.valid} rates (${result.inserted} new, ${result.updated} updated)`);
      setCsv("");
      setCheck(null);
    }
  }

  async function readFile(file: File) {
    if (file.size > 1_000_000) {
      toast.error("That file is too large - split it up.");
      return;
    }
    setCsv(await file.text());
    setCheck(null);
  }

  function downloadTemplate() {
    const sample = active[0] ? `${active[0].name},${today},3500,${today},Airbnb listing,1\n` : "";
    const blob = new Blob([CSV_TEMPLATE + sample], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "competitor-rates.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <Panel
      title="Competitors"
      description="Comparable listings and their nightly rates, entered by your team. Nothing is collected automatically."
    >
      {competitors.length === 0 ? (
        <p className="text-sm text-muted-foreground">No competitors yet. Add a few similar listings near your homes.</p>
      ) : (
        <ul className="divide-y divide-border">
          {competitors.map((c) => (
            <li key={c.id} className={cn("flex items-center justify-between gap-3 py-2.5 text-sm", !c.isActive && "opacity-60")}>
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 font-medium text-foreground">
                  {c.name}
                  {c.listingUrl && (
                    <a href={c.listingUrl} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open ${c.name}`}>
                      <ExternalLink className="size-3.5 text-muted-foreground" />
                    </a>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {label(c.propertyType)} · {c.locationArea} · sleeps {c.maxGuests}
                  {c.bedrooms !== null && ` · ${c.bedrooms} bed`} · {c.rateCount} rate{c.rateCount === 1 ? "" : "s"}
                  {c.lastObserved && `, last checked ${formatDateShort(c.lastObserved)}`}
                </p>
              </div>
              <Switch
                checked={c.isActive}
                disabled={busy !== null}
                aria-label={c.isActive ? "Stop tracking" : "Track again"}
                onCheckedChange={(v) =>
                  run(c.id, () => post("/api/admin/pricing/dynamic/competitors", "PATCH", { id: c.id, isActive: v }), () => (v ? "Tracking again" : "No longer tracked"))
                }
              />
            </li>
          ))}
        </ul>
      )}

      {active.length > 0 && (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="label-eyebrow">Add a rate</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-4">
            <Field label="Listing">
              <NativeSelect value={rate.competitorId} onChange={(e) => setRate((r) => ({ ...r, competitorId: e.target.value }))}>
                {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Night">
              <input type="date" className={fieldControlClass} value={rate.stayDate} min={today} onChange={(e) => setRate((r) => ({ ...r, stayDate: e.target.value }))} />
            </Field>
            <Field label="Their price (₹)">
              <input type="number" inputMode="numeric" className={fieldControlClass} value={rate.price} onChange={(e) => setRate((r) => ({ ...r, price: e.target.value }))} />
            </Field>
            <Field label="Min stay (optional)">
              <input type="number" inputMode="numeric" className={fieldControlClass} value={rate.minStay} onChange={(e) => setRate((r) => ({ ...r, minStay: e.target.value }))} />
            </Field>
          </div>
          <Button className="mt-3" variant="outline" disabled={busy !== null || !rate.competitorId || !(Number(rate.price) > 0)} onClick={addRate}>
            {busy === "rate" ? <Loader2 className="animate-spin" /> : <Plus />} Save rate
          </Button>
        </div>
      )}

      <div className="mt-5 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="label-eyebrow">Import rates from a spreadsheet</h3>
          <Button size="sm" variant="ghost" onClick={downloadTemplate}>
            <Download /> Template
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          CSV with columns competitor, stay_date, price (and optionally observed_on, source, min_stay). Dates as YYYY-MM-DD.
          Competitor names must match the list above. Re-importing the same rows updates their prices.
        </p>
        <label className="mt-3 flex w-fit cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground hover:border-ring">
          <Upload className="size-4" /> Choose a CSV file
          <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} />
        </label>
        <textarea
          className={cn(fieldControlClass, "mt-2 h-28 py-2 font-mono text-xs lg:h-28")}
          placeholder={"...or paste it here\n" + CSV_TEMPLATE}
          value={csv}
          onChange={(e) => {
            setCsv(e.target.value);
            setCheck(null);
          }}
        />
        {check && (
          <div className={cn("mt-2 rounded-lg px-3 py-2 text-xs", check.errorCount ? "bg-destructive/8 text-foreground" : "bg-chart-1/10 text-foreground")}>
            {check.errorCount === 0 ? (
              <p>{check.valid} row{check.valid === 1 ? "" : "s"} look good and are ready to import.</p>
            ) : (
              <>
                <p className="font-medium">
                  {check.errorCount} row{check.errorCount === 1 ? "" : "s"} need fixing before anything is imported:
                </p>
                <ul className="mt-1 space-y-0.5">
                  {check.errors.map((e) => <li key={e.line}>Line {e.line}: {e.message}</li>)}
                </ul>
                {check.errorCount > check.errors.length && <p className="mt-1">…and {check.errorCount - check.errors.length} more.</p>}
              </>
            )}
          </div>
        )}
        <div className="mt-3 flex gap-2">
          <Button variant="outline" disabled={busy !== null || !csv.trim()} onClick={() => importCsv(true)}>
            {busy === "check" && <Loader2 className="animate-spin" />} Check file
          </Button>
          <Button disabled={busy !== null || !check || check.errorCount > 0 || check.valid === 0} onClick={() => importCsv(false)}>
            {busy === "import" && <Loader2 className="animate-spin" />} Import {check && !check.errorCount ? check.valid : ""} rates
          </Button>
        </div>
      </div>

      <div className="mt-5 border-t border-border pt-4">
        <h3 className="label-eyebrow">Add a listing to track</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label="Name">
            <input className={fieldControlClass} maxLength={120} value={listing.name} onChange={(e) => setListing((l) => ({ ...l, name: e.target.value }))} />
          </Field>
          <Field label="Area">
            <input className={fieldControlClass} maxLength={120} placeholder="e.g. Vijay Nagar" value={listing.locationArea} onChange={(e) => setListing((l) => ({ ...l, locationArea: e.target.value }))} />
          </Field>
          <Field label="Type">
            <NativeSelect value={listing.propertyType} onChange={(e) => setListing((l) => ({ ...l, propertyType: e.target.value as PropertyType }))}>
              {TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Sleeps">
            <input type="number" inputMode="numeric" className={fieldControlClass} value={listing.maxGuests} onChange={(e) => setListing((l) => ({ ...l, maxGuests: e.target.value }))} />
          </Field>
          <Field label="Bedrooms (optional)">
            <input type="number" inputMode="numeric" className={fieldControlClass} value={listing.bedrooms} onChange={(e) => setListing((l) => ({ ...l, bedrooms: e.target.value }))} />
          </Field>
          <Field label="Listing link (optional)" hint="For your team to look it up. Never fetched automatically.">
            <input type="url" className={fieldControlClass} placeholder="https://" value={listing.listingUrl} onChange={(e) => setListing((l) => ({ ...l, listingUrl: e.target.value }))} />
          </Field>
        </div>
        <Button
          className="mt-3"
          variant="outline"
          disabled={busy !== null || listing.name.trim().length < 2 || listing.locationArea.trim().length < 2 || !(Number(listing.maxGuests) >= 1)}
          onClick={addListing}
        >
          {busy === "listing" ? <Loader2 className="animate-spin" /> : <Plus />} Add listing
        </Button>
      </div>
    </Panel>
  );
}
