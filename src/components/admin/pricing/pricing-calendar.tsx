"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, Loader2, Lock, X } from "lucide-react";
import { toast } from "sonner";
import type { DemandLevel, RecommendationStatus } from "@prisma/client";
import { Field, fieldControlClass, NativeSelect } from "@/components/admin/form-fields";
import { ResponsiveSheet } from "@/components/admin/responsive-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PricingCalendarData, PricingDay } from "@/lib/pricing/dynamic/queries";
import { formatDateLong, formatDateTime, formatINR } from "@/lib/format";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const DEMAND_LABEL: Record<DemandLevel, string> = {
  LOW: "Low demand",
  MODERATE: "Moderate demand",
  HIGH: "High demand",
  VERY_HIGH: "Very high demand",
};

const DEMAND_DOT: Record<DemandLevel, string> = {
  LOW: "bg-muted-foreground/40",
  MODERATE: "bg-chart-3",
  HIGH: "bg-chart-4",
  VERY_HIGH: "bg-destructive",
};

export const STATUS_LABEL: Record<RecommendationStatus, string> = {
  PENDING: "Needs review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  SUPERSEDED: "Replaced",
  UNCHANGED: "No change",
  LOCKED: "Locked",
  BOOKED: "Booked",
};

const STATUS_BADGE: Record<RecommendationStatus, string> = {
  PENDING: "border-chart-4/25 bg-chart-4/10 text-chart-4",
  APPROVED: "border-chart-1/25 bg-chart-1/10 text-chart-1",
  REJECTED: "border-border bg-muted text-muted-foreground",
  SUPERSEDED: "border-border bg-muted text-muted-foreground",
  UNCHANGED: "border-border bg-muted text-muted-foreground",
  LOCKED: "border-chart-3/25 bg-chart-3/10 text-chart-3",
  BOOKED: "border-primary/25 bg-primary/10 text-primary",
};

type DecisionBody =
  | { action: "APPROVE" | "REJECT"; recommendationIds: string[] }
  | { action: "APPROVE_ALL"; propertyId: string }
  | { action: "EDIT_AND_APPROVE"; recommendationId: string; price: number }
  | { action: "UNDO"; recommendationId: string };

async function postJson(url: string, method: string, body: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "That didn't save. Try again.");
  return data;
}

function monthLabel(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function changePct(from: number, to: number) {
  if (!from) return 0;
  return Math.round(((to - from) / from) * 100);
}

/** The price a night will carry if things go ahead: an approved (maybe edited) price, else the recommendation. */
type Rec = NonNullable<PricingDay["recommendation"]>;

const CHANNEL_NAME: Record<string, string> = {
  WEBSITE: "Website", AIRBNB: "Airbnb", BOOKING_COM: "Booking.com", AGODA: "Agoda", MAKEMYTRIP: "MakeMyTrip",
};

const PUBLISH_LABEL: Record<string, string> = {
  QUEUED: "Queued",
  SENT: "Sent, checking",
  VERIFIED: "Published",
  FAILED: "Publishing failed",
  MANUAL_PENDING: "Waiting to be entered",
  MANUAL_CONFIRMED: "Entered",
  SUPERSEDED: "Replaced",
};

/** One line for the calendar cell: the least-finished channel wins. */
function publishSummary(rec: Rec): { label: string; tone: "ok" | "busy" | "manual" | "failed" } | null {
  const states = rec.publish.filter((p) => p.status !== "SUPERSEDED");
  if (states.length === 0) return null;
  if (states.some((p) => p.status === "FAILED")) return { label: "Publishing failed", tone: "failed" };
  if (states.some((p) => p.status === "QUEUED" || p.status === "SENT")) return { label: "Publishing", tone: "busy" };
  if (states.some((p) => p.status === "MANUAL_PENDING")) return { label: "Enter on sites", tone: "manual" };
  if (states.some((p) => p.channel === "WEBSITE" && p.source === "UNDO")) return { label: "Restored", tone: "ok" };
  return { label: "Published", tone: "ok" };
}

function shownPrice(day: PricingDay) {
  const rec = day.recommendation;
  if (!rec) return day.livePrice;
  // Restored to the earlier website price: what's live is what counts.
  if (rec.publish.some((p) => p.channel === "WEBSITE" && p.source === "UNDO")) return day.livePrice;
  return rec.status === "APPROVED" && rec.decidedPrice !== null ? rec.decidedPrice : rec.recommendedPrice;
}

export function PricingCalendar({
  data,
  month,
  properties,
  canApprove,
  publishingOn,
}: {
  data: PricingCalendarData;
  month: string;
  properties: { id: string; name: string; enabled: boolean }[];
  canApprove: boolean;
  publishingOn: boolean;
}) {
  const router = useRouter();
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const months = [...new Set(data.days.map((d) => d.date.slice(0, 7)))];
  const visible = data.days.filter((d) => d.date.startsWith(month));
  const pending = data.days.filter((d) => d.recommendation?.status === "PENDING");
  const scored = data.days.filter((d) => d.recommendation);
  const avgDemand = scored.length
    ? Math.round(scored.reduce((s, d) => s + d.recommendation!.demandScore, 0) / scored.length)
    : null;
  // Look the open night up fresh each render so the panel reflects a refresh.
  const openDay = openDate ? data.days.find((d) => d.date === openDate) ?? null : null;

  useEffect(() => {
    if (!confirmAll) return;
    const t = setTimeout(() => setConfirmAll(false), 5000);
    return () => clearTimeout(t);
  }, [confirmAll]);

  function go(propertyId: string, m: string) {
    router.push(`/admin/pricing?property=${propertyId}&month=${m}`);
  }

  async function decide(body: DecisionBody, success: (n: number) => string) {
    setBusy(true);
    try {
      const result = await postJson("/api/admin/pricing/dynamic/decisions", "POST", body);
      const skipped = result.skipped ? ` (${result.skipped} had already changed - skipped)` : "";
      const p = result.publishing;
      const publishing = !p?.enabled
        ? ""
        : p.error
          ? ` ${p.error}`
          : p.failed
            ? ` Some prices didn't publish yet - see the Publishing tab.`
            : p.queued
              ? " Sent for publishing."
              : "";
      toast.success(success(result.decided) + skipped + publishing);
      setSelected(new Set());
      setSelecting(false);
      setConfirmAll(false);
      router.refresh();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't save.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function onCell(day: PricingDay) {
    if (selecting) {
      const id = day.recommendation?.status === "PENDING" ? day.recommendation.id : null;
      if (!id) return;
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    setOpenDate(day.date);
  }

  const leadingBlanks = visible.length
    ? (new Date(`${visible[0].date}T00:00:00Z`).getUTCDay() + 6) % 7
    : 0;
  const plural = (n: number) => `${n} night${n === 1 ? "" : "s"}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <label className="block sm:w-72">
          <span className="mb-1.5 block text-xs font-semibold text-muted-foreground">Property</span>
          <NativeSelect value={data.property.id} onChange={(e) => go(e.target.value, month)}>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.enabled ? "" : " (not set up)"}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Month">
          {months.map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={m === month}
              onClick={() => go(data.property.id, m)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                m === month
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {monthLabel(m)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Needs review" value={String(pending.length)} />
        <Stat label="Average demand" value={avgDemand === null ? "-" : `${avgDemand}/100`} />
        <Stat label="Base rate" value={formatINR(data.property.basePrice)} />
        <Stat
          label="Price range"
          value={data.property.minPrice === null ? "-" : `${formatINR(data.property.minPrice)}-${formatINR(data.property.maxPrice!)}`}
        />
      </div>

      {canApprove ? (
        pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={selecting ? "secondary" : "outline"}
              onClick={() => {
                setSelecting((s) => !s);
                setSelected(new Set());
              }}
              disabled={busy}
            >
              {selecting ? "Cancel selecting" : "Select nights"}
            </Button>
            {!selecting && (
              <Button
                variant={confirmAll ? "default" : "outline"}
                disabled={busy}
                onClick={() =>
                  confirmAll
                    ? decide({ action: "APPROVE_ALL", propertyId: data.property.id }, (n) => `${plural(n)} approved`)
                    : setConfirmAll(true)
                }
              >
                {busy && confirmAll ? <Loader2 className="animate-spin" /> : <Check />}
                {confirmAll
                  ? `Tap again to approve all ${pending.length}`
                  : `Approve all ${pending.length} for this property`}
              </Button>
            )}
            {selecting && (
              <span className="text-sm text-muted-foreground">Tap the nights that need review to select them.</span>
            )}
          </div>
        )
      ) : (
        pending.length > 0 && (
          <p className="text-sm text-muted-foreground">Only admins can approve prices. You can review the recommendations here.</p>
        )
      )}

      <section className="soft-card p-2 sm:p-4">
        <div className="grid grid-cols-7 gap-1">
          {WEEKDAYS.map((d) => (
            <div key={d} className="pb-1 text-center text-[0.625rem] font-semibold tracking-wide text-muted-foreground uppercase">
              {d}
            </div>
          ))}
          {Array.from({ length: leadingBlanks }).map((_, i) => <div key={`b${i}`} />)}
          {visible.map((day) => (
            <DayCell
              key={day.date}
              day={day}
              isToday={day.date === data.asOf}
              selecting={selecting}
              selected={Boolean(day.recommendation && selected.has(day.recommendation.id))}
              onSelect={onCell}
            />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 px-1 text-[0.6875rem] text-muted-foreground">
          {(Object.keys(DEMAND_DOT) as DemandLevel[]).map((level) => (
            <span key={level} className="flex items-center gap-1.5">
              <span className={cn("size-2 rounded-full", DEMAND_DOT[level])} />
              {DEMAND_LABEL[level]}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <Lock className="size-3" /> Locked
          </span>
        </div>
      </section>

      {selecting && selected.size > 0 && (
        <div className="sticky bottom-20 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-popover p-3 shadow-lg lg:bottom-4">
          <span className="text-sm font-medium text-foreground">{plural(selected.size)} selected</span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => decide({ action: "REJECT", recommendationIds: [...selected] }, (n) => `${plural(n)} rejected`)}
            >
              <X /> Reject
            </Button>
            <Button
              disabled={busy}
              onClick={() => decide({ action: "APPROVE", recommendationIds: [...selected] }, (n) => `${plural(n)} approved`)}
            >
              {busy ? <Loader2 className="animate-spin" /> : <Check />} Approve
            </Button>
          </div>
        </div>
      )}

      <ResponsiveSheet
        open={openDay !== null}
        onOpenChange={(open) => !open && setOpenDate(null)}
        title={openDay ? formatDateLong(openDay.date) : ""}
        description={data.property.name}
        desktop="side"
      >
        {openDay && (
          <DayDetail
            key={`${openDay.date}:${openDay.recommendation?.id ?? "none"}`}
            day={openDay}
            propertyId={data.property.id}
            limits={{ min: data.property.minPrice, max: data.property.maxPrice }}
            canApprove={canApprove}
            publishingOn={publishingOn}
            busy={busy}
            onDecide={decide}
            onLockChanged={() => router.refresh()}
          />
        )}
      </ResponsiveSheet>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="soft-card p-3">
      <p className="label-eyebrow">{label}</p>
      <p className="mt-1.5 text-lg font-semibold tabular-nums text-foreground">{value}</p>
    </div>
  );
}

function DayCell({
  day,
  isToday,
  selecting,
  selected,
  onSelect,
}: {
  day: PricingDay;
  isToday: boolean;
  selecting: boolean;
  selected: boolean;
  onSelect: (day: PricingDay) => void;
}) {
  const rec = day.recommendation;
  const date = new Date(`${day.date}T00:00:00Z`);
  const price = shownPrice(day);
  const diff = rec ? changePct(day.livePrice, price) : 0;
  const status: RecommendationStatus | null = day.booked ? "BOOKED" : rec?.status ?? null;
  const pub = rec && status === "APPROVED" ? publishSummary(rec) : null;
  const selectable = selecting && status === "PENDING";

  return (
    <button
      type="button"
      onClick={() => onSelect(day)}
      aria-pressed={selecting ? selected : undefined}
      className={cn(
        "relative flex min-h-20 flex-col items-start gap-0.5 rounded-lg border p-1.5 text-left transition-colors hover:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:min-h-24 sm:p-2",
        day.booked ? "border-transparent bg-primary/8" : "border-border bg-background",
        status === "PENDING" && "border-chart-4/50",
        status === "APPROVED" && "border-chart-1/50 bg-chart-1/5",
        pub?.tone === "failed" && "border-destructive/60 bg-destructive/5",
        day.lock && "border-dashed border-chart-3/60",
        isToday && "ring-1 ring-primary",
        selecting && !selectable && "opacity-40",
        selected && "border-primary bg-primary/10 ring-2 ring-primary",
      )}
    >
      <span className="flex w-full items-center justify-between gap-1">
        <span className="text-xs font-semibold text-foreground">{date.getUTCDate()}</span>
        <span className="flex items-center gap-1">
          {day.lock && <Lock className="size-3 text-chart-3" aria-label="Locked" />}
          {rec && <span className={cn("size-2 rounded-full", DEMAND_DOT[rec.demandLevel])} title={DEMAND_LABEL[rec.demandLevel]} />}
        </span>
      </span>

      {rec && !day.booked ? (
        <>
          <span className="text-[0.75rem] font-semibold tabular-nums text-foreground sm:text-sm">{formatINR(price)}</span>
          <span className="hidden text-[0.6875rem] tabular-nums text-muted-foreground sm:block">
            now {formatINR(day.livePrice)}
          </span>
          {diff !== 0 && (
            <span className={cn("text-[0.6875rem] font-medium tabular-nums", diff > 0 ? "text-chart-1" : "text-destructive")}>
              {diff > 0 ? "+" : ""}{diff}%
            </span>
          )}
        </>
      ) : (
        <span className="text-[0.75rem] tabular-nums text-muted-foreground sm:text-sm">{formatINR(day.livePrice)}</span>
      )}

      {status && status !== "UNCHANGED" && (
        <span className={cn("mt-auto hidden text-[0.625rem] font-medium sm:block", pub?.tone === "failed" ? "text-destructive" : "text-muted-foreground")}>
          {pub?.label ?? STATUS_LABEL[status]}
        </span>
      )}
    </button>
  );
}

function DayDetail({
  day,
  propertyId,
  limits,
  canApprove,
  publishingOn,
  busy,
  onDecide,
  onLockChanged,
}: {
  day: PricingDay;
  propertyId: string;
  limits: { min: number | null; max: number | null };
  canApprove: boolean;
  publishingOn: boolean;
  busy: boolean;
  onDecide: (body: DecisionBody, success: (n: number) => string) => Promise<boolean>;
  onLockChanged: () => void;
}) {
  const rec = day.recommendation;
  const [editPrice, setEditPrice] = useState(rec ? String(rec.recommendedPrice) : "");

  if (!rec) {
    return (
      <div className="space-y-5 text-sm text-muted-foreground">
        <p>Live price: <span className="font-medium text-foreground">{formatINR(day.livePrice)}</span></p>
        <p>No recommendation for this night yet. Run a recalculation to generate one.</p>
        {canApprove && <LockControls day={day} propertyId={propertyId} onChanged={onLockChanged} />}
      </div>
    );
  }

  const f = rec.factors;
  const price = shownPrice(day);
  const diff = changePct(day.livePrice, price);
  const status: RecommendationStatus = day.booked ? "BOOKED" : rec.status;
  const edited = Number(editPrice);
  const editValid =
    Number.isFinite(edited) && edited > 0 &&
    (limits.min === null || edited >= limits.min) &&
    (limits.max === null || edited <= limits.max);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border p-3">
          <p className="label-eyebrow">Live now</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{formatINR(day.livePrice)}</p>
        </div>
        <div className="rounded-lg border border-border p-3">
          <p className="label-eyebrow">{status === "APPROVED" ? "Approved" : "Recommended"}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{formatINR(price)}</p>
          {diff !== 0 && (
            <p className={cn("text-xs font-medium tabular-nums", diff > 0 ? "text-chart-1" : "text-destructive")}>
              {diff > 0 ? "+" : ""}{diff}%
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge className={STATUS_BADGE[status]}>{STATUS_LABEL[status]}</Badge>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", DEMAND_DOT[rec.demandLevel])} />
          {DEMAND_LABEL[rec.demandLevel]} · {rec.demandScore}/100
        </span>
        {rec.occupancyPct !== null && (
          <span className="text-xs text-muted-foreground">· {rec.occupancyPct}% occupancy</span>
        )}
      </div>

      {(rec.status === "APPROVED" || rec.status === "REJECTED") && rec.decidedAt && (
        <p className="text-xs text-muted-foreground">
          {rec.status === "APPROVED" ? "Approved" : "Rejected"} by {rec.decidedBy ?? "someone"} on {formatDateTime(rec.decidedAt)}
          {rec.status === "APPROVED" && rec.decidedPrice !== rec.recommendedPrice && ` (edited from ${formatINR(rec.recommendedPrice)})`}
          {rec.status === "APPROVED" && !rec.published && (publishingOn
            ? ". Not sent yet - it was approved before publishing was switched on; publish it from the Publishing tab."
            : ". Not published - publishing isn't switched on.")}
        </p>
      )}

      {rec.publish.length > 0 && (
        <section className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <h3 className="label-eyebrow">Publishing</h3>
          <ul className="space-y-1">
            {rec.publish.map((p) => (
              <li key={p.channel} className="flex justify-between gap-3">
                <span className="text-muted-foreground">{CHANNEL_NAME[p.channel] ?? p.channel}</span>
                <span className={cn("font-medium", p.status === "FAILED" ? "text-destructive" : "text-foreground")}>
                  {p.source === "UNDO" && p.status === "VERIFIED" ? "Restored" : PUBLISH_LABEL[p.status] ?? p.status}
                </span>
              </li>
            ))}
          </ul>
          {canApprove && rec.publish.some((p) => p.channel === "WEBSITE" && p.status === "VERIFIED" && p.source === "DYNAMIC") && (
            <RestoreButton recommendationId={rec.id} onDone={onLockChanged} />
          )}
        </section>
      )}

      {canApprove && rec.status === "PENDING" && !day.booked && (
        <section className="space-y-3 rounded-lg border border-border p-3">
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={busy}
              onClick={() => onDecide({ action: "APPROVE", recommendationIds: [rec.id] }, () => `Approved at ${formatINR(rec.recommendedPrice)}`)}
            >
              <Check /> Approve {formatINR(rec.recommendedPrice)}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onDecide({ action: "REJECT", recommendationIds: [rec.id] }, () => "Rejected - the live price stays")}
            >
              <X /> Reject
            </Button>
          </div>
          <div className="flex items-end gap-2">
            <Field
              label="Or approve a different price (₹)"
              className="flex-1"
              hint={limits.min !== null ? `Between ${formatINR(limits.min)} and ${formatINR(limits.max!)}` : undefined}
            >
              <input
                type="number"
                inputMode="numeric"
                className={fieldControlClass}
                value={editPrice}
                onChange={(e) => setEditPrice(e.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              className="mb-5"
              disabled={busy || !editValid || edited === rec.recommendedPrice}
              onClick={() =>
                onDecide({ action: "EDIT_AND_APPROVE", recommendationId: rec.id, price: edited }, () => `Approved at ${formatINR(edited)}`)
              }
            >
              Approve this
            </Button>
          </div>
        </section>
      )}

      {canApprove && (rec.status === "APPROVED" || rec.status === "REJECTED") && !rec.published && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => onDecide({ action: "UNDO", recommendationId: rec.id }, () => "Back to needs review")}
        >
          Undo {rec.status === "APPROVED" ? "approval" : "rejection"}
        </Button>
      )}

      {canApprove && <LockControls day={day} propertyId={propertyId} onChanged={onLockChanged} />}

      {f.adjustments.length > 0 && (
        <section>
          <h3 className="label-eyebrow">Why this price</h3>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {f.adjustments.map((a) => (
              <li key={a.key} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                <span>
                  <span className="font-medium text-foreground">{a.label}</span>
                  <span className="block text-xs text-muted-foreground">{a.reason}</span>
                </span>
                <span className={cn("shrink-0 font-medium tabular-nums", a.pct > 0 ? "text-chart-1" : "text-destructive")}>
                  {a.pct > 0 ? "+" : ""}{a.pct}%
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="label-eyebrow">How it was worked out</h3>
        <ol className="mt-2 space-y-1 text-sm">
          {f.steps.map((s, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="text-muted-foreground">{s.label}</span>
              <span className="tabular-nums text-foreground">{formatINR(s.price)}</span>
            </li>
          ))}
        </ol>
        {f.notes.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {f.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        )}
      </section>

      <section>
        <h3 className="label-eyebrow">Demand signals</h3>
        <ul className="mt-2 space-y-2">
          {f.signals.map((s) => (
            <li key={s.key} className="text-sm">
              <div className="flex justify-between gap-3">
                <span className="font-medium text-foreground">{s.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {s.score === null ? "no data" : `${s.score}/100 · weight ${s.effectiveWeight}%`}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{s.detail}</p>
            </li>
          ))}
        </ul>
      </section>

      <p className="text-[0.6875rem] text-muted-foreground">
        Engine v{f.engineVersion} · calculated {formatDateTime(rec.createdAt)}
      </p>
    </div>
  );
}

/** Lock or unlock the open night. Ranges are locked from the Locks panel. */
function LockControls({ day, propertyId, onChanged }: { day: PricingDay; propertyId: string; onChanged: () => void }) {
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  async function lock() {
    setSaving(true);
    try {
      const res = await postJson("/api/admin/pricing/dynamic/locks", "POST", {
        propertyId,
        startDate: day.date,
        endDate: day.date,
        price: price ? Number(price) : null,
        reason: reason || undefined,
      });
      toast.success(res.refreshed ? "Night locked" : "Night locked - the calendar updates after the current recalculation");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The lock didn't save.");
    } finally {
      setSaving(false);
    }
  }

  async function unlock(id: string) {
    setSaving(true);
    try {
      await postJson("/api/admin/pricing/dynamic/locks", "DELETE", { id });
      toast.success("Unlocked - a fresh recommendation has been made");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't unlock.");
    } finally {
      setSaving(false);
    }
  }

  if (day.lock) {
    return (
      <section className="flex items-start justify-between gap-3 rounded-lg border border-dashed border-chart-3/60 p-3 text-sm">
        <span>
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <Lock className="size-3.5" /> Locked{day.lock.price !== null && ` at ${formatINR(day.lock.price)}`}
          </span>
          {day.lock.reason && <span className="block text-xs text-muted-foreground">{day.lock.reason}</span>}
          <span className="block text-xs text-muted-foreground">Recalculations leave this night alone.</span>
        </span>
        <Button size="sm" variant="outline" disabled={saving} onClick={() => unlock(day.lock!.id)}>
          {saving && <Loader2 className="animate-spin" />} Unlock
        </Button>
      </section>
    );
  }

  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium text-foreground">Lock this night</summary>
      <p className="mt-1 text-xs text-muted-foreground">Recalculations won&apos;t change a locked night.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="Fixed price (₹, optional)" hint="Leave empty to keep the live price">
          <input type="number" inputMode="numeric" className={fieldControlClass} value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label="Reason (optional)">
          <input className={fieldControlClass} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
      <Button className="mt-3" variant="outline" disabled={saving} onClick={lock}>
        {saving ? <Loader2 className="animate-spin" /> : <Lock />} Lock night
      </Button>
    </details>
  );
}

/** Puts the website price for this night back to what it was before publishing. */
function RestoreButton({ recommendationId, onDone }: { recommendationId: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);

  async function restore() {
    if (!armed) {
      setArmed(true);
      setTimeout(() => setArmed(false), 5000);
      return;
    }
    setBusy(true);
    try {
      const result = await postJson("/api/admin/pricing/dynamic/publish", "POST", { action: "RESTORE", recommendationId });
      toast.success(`Website price restored to ${formatINR(result.price)}`);
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't restore the price.");
    } finally {
      setBusy(false);
      setArmed(false);
    }
  }

  return (
    <Button size="sm" variant={armed ? "default" : "outline"} disabled={busy} onClick={restore}>
      {busy && <Loader2 className="animate-spin" />}
      {armed ? "Tap again to restore" : "Restore previous website price"}
    </Button>
  );
}
