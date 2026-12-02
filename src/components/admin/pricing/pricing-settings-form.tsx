"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Field, fieldControlClass } from "@/components/admin/form-fields";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DEFAULT_CONFIG, type PricingConfig, type PricingLimits } from "@/lib/pricing/dynamic/config";

type Adjustments = PricingConfig["adjustments"];
type Thresholds = PricingConfig["thresholds"];
type Weights = PricingConfig["weights"];
type Features = PricingConfig["features"];

const ADJUSTMENT_FIELDS: { key: keyof Adjustments; label: string; hint?: string }[] = [
  { key: "friday", label: "Friday" },
  { key: "saturday", label: "Saturday" },
  { key: "sunday", label: "Sunday" },
  { key: "weekday", label: "Monday-Thursday" },
  { key: "highOccupancy", label: "High occupancy" },
  { key: "lowOccupancy", label: "Low occupancy", hint: "Use a negative number for a discount" },
  { key: "paceAboveTarget", label: "Booking faster than usual" },
  { key: "lastMinute", label: "Last-minute vacancy" },
  { key: "advanceBooking", label: "Advance booking" },
  { key: "highDemandEvent", label: "Event (default)", hint: "When an event has no % of its own" },
  { key: "competitorHigher", label: "Market priced higher" },
];

const THRESHOLD_FIELDS: { key: keyof Thresholds; label: string; unit: string }[] = [
  { key: "highOccupancyPct", label: "High occupancy above", unit: "%" },
  { key: "lowOccupancyPct", label: "Low occupancy below", unit: "%" },
  { key: "lowOccupancyWithinDays", label: "Low-occupancy discount only within", unit: "days" },
  { key: "occupancyHorizonDays", label: "Ignore empty calendar beyond", unit: "days" },
  { key: "lastMinuteDays", label: "Last minute = within", unit: "days" },
  { key: "advanceBookingDays", label: "Advance booking = beyond", unit: "days" },
  { key: "paceAboveTargetPct", label: "Pace counts as fast when ahead by", unit: "%" },
  { key: "minPaceSample", label: "Past nights needed to judge pace", unit: "nights" },
  { key: "competitorHigherPct", label: "Market counts as higher when above by", unit: "%" },
  { key: "minCompetitorRates", label: "Competitor rates needed", unit: "rates" },
  { key: "competitorMaxAgeDays", label: "Ignore competitor rates older than", unit: "days" },
];

const WEIGHT_FIELDS: { key: keyof Weights; label: string }[] = [
  { key: "occupancy", label: "Occupancy" },
  { key: "pace", label: "Booking pace" },
  { key: "dayOfWeek", label: "Day of week" },
  { key: "events", label: "Events & holidays" },
  { key: "competitor", label: "Competitor prices" },
  { key: "leadTime", label: "Lead time" },
];

const FEATURE_FIELDS: { key: keyof Features; label: string }[] = [
  { key: "occupancyPricing", label: "Adjust for occupancy" },
  { key: "eventPricing", label: "Adjust for local events" },
  { key: "competitorPricing", label: "Adjust for competitor prices" },
];

export type SettingsFormValues = {
  enabled: boolean;
  minStay: number;
  limits: PricingLimits;
  config: PricingConfig;
};

export function PricingSettingsForm({
  propertyId,
  basePrice,
  initial,
  isNew,
}: {
  propertyId: string;
  basePrice: number;
  initial: SettingsFormValues;
  isNew: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [saving, setSaving] = useState(false);

  const setLimit = (key: keyof PricingLimits, v: number) =>
    setValues((s) => ({ ...s, limits: { ...s.limits, [key]: v } }));
  const setSection = <K extends keyof PricingConfig>(section: K, key: keyof PricingConfig[K], v: number | boolean) =>
    setValues((s) => ({ ...s, config: { ...s.config, [section]: { ...s.config[section], [key]: v } } }));

  const weightTotal = Object.values(values.config.weights).reduce((a, b) => a + b, 0);
  const baseOutside = basePrice < values.limits.minPrice || basePrice > values.limits.maxPrice;

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/admin/pricing/dynamic/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ propertyId, ...values }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save the settings.");
      toast.success("Pricing settings saved");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <Section title="Dynamic pricing">
        <label className="flex items-start justify-between gap-4">
          <span>
            <span className="block text-sm font-medium text-foreground">Calculate recommendations for this property</span>
            <span className="block text-xs text-muted-foreground">
              Recommendations only. Nothing goes live until someone approves it.
            </span>
          </span>
          <Switch checked={values.enabled} onCheckedChange={(v) => setValues((s) => ({ ...s, enabled: v }))} />
        </label>
        {isNew && (
          <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
            Not set up yet. These are suggested starting values based on the ₹{basePrice} base rate.
          </p>
        )}
      </Section>

      <Section title="Price limits" description="Hard limits. No recommendation ever goes outside them.">
        <div className="grid gap-4 sm:grid-cols-4">
          <NumberField label="Minimum / night (₹)" value={values.limits.minPrice} onChange={(v) => setLimit("minPrice", v)} min={1} />
          <NumberField label="Maximum / night (₹)" value={values.limits.maxPrice} onChange={(v) => setLimit("maxPrice", v)} min={1} />
          <NumberField label="Round to nearest (₹)" value={values.limits.roundingStep} onChange={(v) => setLimit("roundingStep", v)} min={1} />
          <NumberField label="Minimum stay (nights)" value={values.minStay} onChange={(v) => setValues((s) => ({ ...s, minStay: v }))} min={1} />
        </div>
        {baseOutside && (
          <p className="mt-3 text-xs text-destructive">
            The base rate (₹{basePrice}) needs to sit between the minimum and maximum.
          </p>
        )}
      </Section>

      <Section title="Safety limits" description="Stops prices jumping around or rules piling on top of each other.">
        <div className="grid gap-4 sm:grid-cols-3">
          <NumberField label="Biggest change per recalculation (%)" value={values.limits.maxChangePct} onChange={(v) => setLimit("maxChangePct", v)} min={1} />
          <NumberField label="Biggest total increase (%)" value={values.limits.maxPremiumPct} onChange={(v) => setLimit("maxPremiumPct", v)} min={0} />
          <NumberField label="Biggest total discount (%)" value={values.limits.maxDiscountPct} onChange={(v) => setLimit("maxDiscountPct", v)} min={0} />
        </div>
      </Section>

      <Section title="Adjustments" description="Percent added to the base rate when each condition applies. Negative numbers are discounts.">
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {ADJUSTMENT_FIELDS.map((f) => (
            <NumberField
              key={f.key}
              label={`${f.label} (%)`}
              hint={f.hint}
              value={values.config.adjustments[f.key]}
              onChange={(v) => setSection("adjustments", f.key, v)}
            />
          ))}
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {FEATURE_FIELDS.map((f) => (
            <label key={f.key} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 text-sm">
              {f.label}
              <Switch
                checked={values.config.features[f.key]}
                onCheckedChange={(v) => setSection("features", f.key, v)}
              />
            </label>
          ))}
        </div>
      </Section>

      <Section
        title="Demand score weights"
        description="How much each signal counts towards the 0-100 demand score. Signals with no data hand their share to the rest."
      >
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {WEIGHT_FIELDS.map((f) => (
            <NumberField
              key={f.key}
              label={f.label}
              value={values.config.weights[f.key]}
              onChange={(v) => setSection("weights", f.key, v)}
              min={0}
            />
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Total {weightTotal} (any total works; shares are worked out from it).</p>
      </Section>

      <details className="soft-card p-5">
        <summary className="cursor-pointer text-base font-semibold text-foreground">When rules kick in</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {THRESHOLD_FIELDS.map((f) => (
            <NumberField
              key={f.key}
              label={`${f.label} (${f.unit})`}
              value={values.config.thresholds[f.key]}
              onChange={(v) => setSection("thresholds", f.key, v)}
              min={0}
            />
          ))}
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={save} disabled={saving || baseOutside}>
          {saving && <Loader2 className="animate-spin" />}
          Save settings
        </Button>
        <Button
          variant="ghost"
          onClick={() => setValues((s) => ({ ...s, config: DEFAULT_CONFIG }))}
          disabled={saving}
        >
          Reset adjustments to defaults
        </Button>
      </div>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="soft-card p-5">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        inputMode="decimal"
        className={fieldControlClass}
        value={Number.isFinite(value) ? value : ""}
        min={min}
        onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
      />
    </Field>
  );
}
