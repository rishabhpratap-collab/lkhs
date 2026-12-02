"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AlertTriangle, Loader2, Plus, Repeat, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { Confidence, EventImpact, EventRecurrence, PropertyType } from "@prisma/client";
import { Field, fieldControlClass, NativeSelect } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { EventSuggestion } from "@/lib/pricing/dynamic/indore-calendar";
import type { EventRow } from "@/lib/pricing/dynamic/market";
import { formatDateShort } from "@/lib/format";
import { cn } from "@/lib/utils";

const IMPACT_LABEL: Record<EventImpact, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", VERY_HIGH: "Very high" };
const CONFIDENCE_LABEL: Record<Confidence, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };
const TYPES: PropertyType[] = ["VILLA", "APARTMENT", "HOME", "COTTAGE"];

type Form = {
  name: string;
  startDate: string;
  endDate: string;
  impact: EventImpact;
  adjustmentPct: string;
  confidence: Confidence;
  recurrence: EventRecurrence;
  propertyTypes: PropertyType[];
  notes: string;
  checkDate: boolean;
};

function emptyForm(today: string): Form {
  return {
    name: "", startDate: today, endDate: today, impact: "MEDIUM", adjustmentPct: "10",
    confidence: "MEDIUM", recurrence: "NONE", propertyTypes: [], notes: "", checkDate: false,
  };
}

async function send(method: string, body: unknown) {
  const res = await fetch("/api/admin/pricing/dynamic/events", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "That didn't save.");
  return data;
}

function range(start: string, end: string) {
  return start === end ? formatDateShort(start) : `${formatDateShort(start)} - ${formatDateShort(end)}`;
}

export function MarketEvents({
  events,
  suggestions,
  today,
}: {
  events: EventRow[];
  suggestions: EventSuggestion[];
  today: string;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<Form>(() => emptyForm(today));
  const [busy, setBusy] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);

  const taken = new Set(events.map((e) => e.name.toLowerCase()));
  const open = suggestions.filter((s) => !taken.has(s.name.toLowerCase()) && (s.recurrence === "YEARLY" || s.endDate >= today));
  const visible = events.filter((e) => showPast || !e.past);
  const pastCount = events.filter((e) => e.past).length;

  function applySuggestion(s: EventSuggestion) {
    setForm({
      name: s.name, startDate: s.startDate, endDate: s.endDate, impact: s.impact,
      adjustmentPct: String(s.adjustmentPct), confidence: s.confidence, recurrence: s.recurrence,
      propertyTypes: [], notes: s.note, checkDate: s.checkDate,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function act(key: string, method: string, body: unknown, ok: string) {
    setBusy(key);
    try {
      await send(method, body);
      toast.success(ok);
      router.refresh();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't save.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    const saved = await act("new", "POST", {
      name: form.name,
      startDate: form.startDate,
      endDate: form.endDate,
      impact: form.impact,
      adjustmentPct: Number(form.adjustmentPct),
      confidence: form.confidence,
      recurrence: form.recurrence,
      propertyTypes: form.propertyTypes,
      notes: form.notes || undefined,
    }, "Event added - it counts from the next recalculation");
    if (saved) setForm(emptyForm(today));
  }

  return (
    <Panel
      title="Indore event calendar"
      description="Festivals, holidays and local events. An event only raises a price when bookings around it back it up."
    >
      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events yet. Start from a suggestion below or add your own.</p>
      ) : (
        <ul className="divide-y divide-border">
          {visible.map((e) => (
            <li key={e.id} className={cn("flex items-start justify-between gap-3 py-2.5", !e.isActive && "opacity-60")}>
              <div className="min-w-0 text-sm">
                <p className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                  {e.name}
                  {e.recurrence === "YEARLY" && <Repeat className="size-3.5 text-muted-foreground" aria-label="Every year" />}
                  <Badge className="border-border bg-muted text-muted-foreground">
                    {e.adjustmentPct > 0 ? "+" : ""}{e.adjustmentPct}%
                  </Badge>
                </p>
                <p className="text-xs text-muted-foreground">
                  {range(e.startDate, e.endDate)}{e.recurrence === "YEARLY" && " every year"} · {IMPACT_LABEL[e.impact]} impact ·{" "}
                  {CONFIDENCE_LABEL[e.confidence]} confidence
                  {e.propertyTypes.length > 0 && ` · ${e.propertyTypes.map((t) => t.toLowerCase()).join(", ")} only`}
                  {e.past && " · past"}
                </p>
                {e.notes && <p className="text-xs text-muted-foreground">{e.notes}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Switch
                  checked={e.isActive}
                  disabled={busy !== null}
                  aria-label={e.isActive ? "Switch off" : "Switch on"}
                  onCheckedChange={(v) => act(e.id, "PATCH", { id: e.id, isActive: v }, v ? "Event switched on" : "Event switched off")}
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${e.name}`}
                  disabled={busy !== null}
                  onClick={() => act(e.id, "DELETE", { id: e.id }, "Event removed")}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pastCount > 0 && (
        <button type="button" className="mt-2 text-xs font-medium text-primary" onClick={() => setShowPast((v) => !v)}>
          {showPast ? "Hide past events" : `Show ${pastCount} past event${pastCount === 1 ? "" : "s"}`}
        </button>
      )}

      {open.length > 0 && (
        <div className="mt-5 border-t border-border pt-4">
          <h3 className="label-eyebrow">Suggestions</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Tap one to fill in the form, check it, then save. Festival dates follow the lunar calendar - confirm them first.
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {open.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => applySuggestion(s)}
                className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-ring"
              >
                <Plus className="size-3" />
                {s.name} · {range(s.startDate, s.endDate)}
                {s.checkDate && <AlertTriangle className="size-3 text-chart-4" aria-label="Check the date" />}
              </button>
            ))}
          </div>
        </div>
      )}

      <div ref={formRef} className="mt-5 border-t border-border pt-4">
        <h3 className="label-eyebrow">Add an event</h3>
        {form.checkDate && (
          <p className="mt-2 flex items-start gap-2 rounded-lg bg-chart-4/10 px-3 py-2 text-xs text-foreground">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-chart-4" />
            Sources disagree on this festival&apos;s date. Check it against a local panchang before saving.
          </p>
        )}
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Name" className="sm:col-span-2">
            <input className={fieldControlClass} value={form.name} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </Field>
          <Field label="From">
            <input
              type="date"
              className={fieldControlClass}
              value={form.startDate}
              onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate }))}
            />
          </Field>
          <Field label="To (inclusive)">
            <input type="date" className={fieldControlClass} min={form.startDate} value={form.endDate} onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} />
          </Field>
          <Field label="Expected demand">
            <NativeSelect value={form.impact} onChange={(e) => setForm((f) => ({ ...f, impact: e.target.value as EventImpact }))}>
              {(Object.keys(IMPACT_LABEL) as EventImpact[]).map((k) => <option key={k} value={k}>{IMPACT_LABEL[k]}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Price adjustment (%)">
            <input type="number" className={fieldControlClass} value={form.adjustmentPct} onChange={(e) => setForm((f) => ({ ...f, adjustmentPct: e.target.value }))} />
          </Field>
          <Field label="How sure are we?">
            <NativeSelect value={form.confidence} onChange={(e) => setForm((f) => ({ ...f, confidence: e.target.value as Confidence }))}>
              {(Object.keys(CONFIDENCE_LABEL) as Confidence[]).map((k) => <option key={k} value={k}>{CONFIDENCE_LABEL[k]}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Repeats">
            <NativeSelect value={form.recurrence} onChange={(e) => setForm((f) => ({ ...f, recurrence: e.target.value as EventRecurrence }))}>
              <option value="NONE">Just these dates</option>
              <option value="YEARLY">Same dates every year</option>
            </NativeSelect>
          </Field>
          <fieldset className="sm:col-span-2">
            <legend className="mb-1.5 text-xs font-semibold text-muted-foreground">Applies to (none ticked = all homes)</legend>
            <div className="flex flex-wrap gap-3 text-sm">
              {TYPES.map((t) => (
                <label key={t} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.propertyTypes.includes(t)}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        propertyTypes: e.target.checked ? [...f.propertyTypes, t] : f.propertyTypes.filter((x) => x !== t),
                      }))
                    }
                  />
                  {t.charAt(0) + t.slice(1).toLowerCase()}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Notes (optional)" className="sm:col-span-2">
            <input className={fieldControlClass} value={form.notes} maxLength={500} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
          </Field>
        </div>
        <Button className="mt-3" disabled={busy !== null || form.name.trim().length < 2} onClick={save}>
          {busy === "new" ? <Loader2 className="animate-spin" /> : <Plus />} Add event
        </Button>
      </div>
    </Panel>
  );
}
