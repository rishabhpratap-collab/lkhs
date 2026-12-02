"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { DemandLevel, RecommendationStatus } from "@prisma/client";
import { NativeSelect } from "@/components/admin/form-fields";
import { ResponsiveSheet } from "@/components/admin/responsive-sheet";
import { Badge } from "@/components/ui/badge";
import type { PricingCalendarData, PricingDay } from "@/lib/pricing/dynamic/queries";
import { formatDateLong, formatINR } from "@/lib/format";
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

function monthsInWindow(days: PricingDay[]) {
  return [...new Set(days.map((d) => d.date.slice(0, 7)))];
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

export function PricingCalendar({
  data,
  month,
  properties,
}: {
  data: PricingCalendarData;
  month: string;
  properties: { id: string; name: string; enabled: boolean }[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<PricingDay | null>(null);
  const months = monthsInWindow(data.days);
  const visible = data.days.filter((d) => d.date.startsWith(month));

  const pending = data.days.filter((d) => d.recommendation?.status === "PENDING");
  const scored = data.days.filter((d) => d.recommendation);
  const avgDemand = scored.length
    ? Math.round(scored.reduce((s, d) => s + d.recommendation!.demandScore, 0) / scored.length)
    : null;

  function go(propertyId: string, m: string) {
    router.push(`/admin/pricing?property=${propertyId}&month=${m}`);
  }

  // Monday-first padding.
  const leadingBlanks = visible.length
    ? (new Date(`${visible[0].date}T00:00:00Z`).getUTCDay() + 6) % 7
    : 0;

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

      <section className="soft-card p-2 sm:p-4">
        <div className="grid grid-cols-7 gap-1">
          {WEEKDAYS.map((d) => (
            <div key={d} className="pb-1 text-center text-[0.625rem] font-semibold tracking-wide text-muted-foreground uppercase">
              {d}
            </div>
          ))}
          {Array.from({ length: leadingBlanks }).map((_, i) => <div key={`b${i}`} />)}
          {visible.map((day) => (
            <DayCell key={day.date} day={day} isToday={day.date === data.asOf} onSelect={setSelected} />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 px-1 text-[0.6875rem] text-muted-foreground">
          {(Object.keys(DEMAND_DOT) as DemandLevel[]).map((level) => (
            <span key={level} className="flex items-center gap-1.5">
              <span className={cn("size-2 rounded-full", DEMAND_DOT[level])} />
              {DEMAND_LABEL[level]}
            </span>
          ))}
        </div>
      </section>

      <ResponsiveSheet
        open={selected !== null}
        onOpenChange={(open) => !open && setSelected(null)}
        title={selected ? formatDateLong(selected.date) : ""}
        description={data.property.name}
        desktop="side"
      >
        {selected && <DayDetail day={selected} />}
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
  onSelect,
}: {
  day: PricingDay;
  isToday: boolean;
  onSelect: (day: PricingDay) => void;
}) {
  const rec = day.recommendation;
  const date = new Date(`${day.date}T00:00:00Z`);
  const diff = rec ? changePct(day.livePrice, rec.recommendedPrice) : 0;
  const status: RecommendationStatus | null = day.booked ? "BOOKED" : rec?.status ?? null;

  return (
    <button
      type="button"
      onClick={() => onSelect(day)}
      className={cn(
        "flex min-h-20 flex-col items-start gap-0.5 rounded-lg border p-1.5 text-left transition-colors hover:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:min-h-24 sm:p-2",
        day.booked ? "border-transparent bg-primary/8" : "border-border bg-background",
        status === "PENDING" && "border-chart-4/50",
        status === "LOCKED" && "border-dashed border-chart-3/60",
        isToday && "ring-1 ring-primary",
      )}
    >
      <span className="flex w-full items-center justify-between gap-1">
        <span className="text-xs font-semibold text-foreground">{date.getUTCDate()}</span>
        {rec && <span className={cn("size-2 rounded-full", DEMAND_DOT[rec.demandLevel])} title={DEMAND_LABEL[rec.demandLevel]} />}
      </span>

      {rec && !day.booked ? (
        <>
          <span className="text-[0.75rem] font-semibold tabular-nums text-foreground sm:text-sm">
            {formatINR(rec.recommendedPrice)}
          </span>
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
        <span className="text-[0.75rem] tabular-nums text-muted-foreground sm:text-sm">
          {formatINR(day.livePrice)}
        </span>
      )}

      {status && status !== "UNCHANGED" && (
        <span className="mt-auto hidden text-[0.625rem] font-medium text-muted-foreground sm:block">
          {STATUS_LABEL[status]}
        </span>
      )}
    </button>
  );
}

function DayDetail({ day }: { day: PricingDay }) {
  const rec = day.recommendation;

  if (!rec) {
    return (
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>Live price: <span className="font-medium text-foreground">{formatINR(day.livePrice)}</span></p>
        <p>No recommendation for this night yet. Run a recalculation to generate one.</p>
      </div>
    );
  }

  const f = rec.factors;
  const diff = changePct(day.livePrice, rec.recommendedPrice);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border p-3">
          <p className="label-eyebrow">Live now</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{formatINR(day.livePrice)}</p>
        </div>
        <div className="rounded-lg border border-border p-3">
          <p className="label-eyebrow">Recommended</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{formatINR(rec.recommendedPrice)}</p>
          {diff !== 0 && (
            <p className={cn("text-xs font-medium tabular-nums", diff > 0 ? "text-chart-1" : "text-destructive")}>
              {diff > 0 ? "+" : ""}{diff}%
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge className={STATUS_BADGE[day.booked ? "BOOKED" : rec.status]}>
          {STATUS_LABEL[day.booked ? "BOOKED" : rec.status]}
        </Badge>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", DEMAND_DOT[rec.demandLevel])} />
          {DEMAND_LABEL[rec.demandLevel]} · {rec.demandScore}/100
        </span>
        {rec.occupancyPct !== null && (
          <span className="text-xs text-muted-foreground">· {rec.occupancyPct}% occupancy</span>
        )}
      </div>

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
        Engine v{f.engineVersion} · calculated {formatDateLong(rec.createdAt)}
      </p>
    </div>
  );
}
