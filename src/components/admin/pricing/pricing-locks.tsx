"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, Lock } from "lucide-react";
import { toast } from "sonner";
import { Field, fieldControlClass } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { Button } from "@/components/ui/button";
import type { ActiveLock } from "@/lib/pricing/dynamic/queries";
import { formatDateShort, formatINR } from "@/lib/format";

/** Active locks for one property, and a form to lock a range of nights. */
export function PricingLocks({
  propertyId,
  locks,
  asOf,
  lastDate,
  canEdit,
}: {
  propertyId: string;
  locks: ActiveLock[];
  asOf: string;
  lastDate: string;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState({ startDate: asOf, endDate: asOf, price: "", reason: "" });
  const [busy, setBusy] = useState<string | null>(null);

  async function send(method: "POST" | "DELETE", body: unknown, key: string, ok: string) {
    setBusy(key);
    try {
      const res = await fetch("/api/admin/pricing/dynamic/locks", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "That didn't save.");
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

  async function lock() {
    const saved = await send(
      "POST",
      {
        propertyId,
        startDate: form.startDate,
        endDate: form.endDate,
        price: form.price ? Number(form.price) : null,
        reason: form.reason || undefined,
      },
      "new",
      "Nights locked",
    );
    if (saved) setForm({ startDate: asOf, endDate: asOf, price: "", reason: "" });
  }

  return (
    <Panel title="Locked nights" description="Recalculations leave locked nights alone.">
      {locks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No nights are locked.</p>
      ) : (
        <ul className="divide-y divide-border">
          {locks.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <Lock className="size-3.5 text-chart-3" />
                  {l.startDate === l.endDate
                    ? formatDateShort(l.startDate)
                    : `${formatDateShort(l.startDate)} - ${formatDateShort(l.endDate)}`}
                  {l.price !== null ? ` at ${formatINR(l.price)}` : " at the live price"}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[l.reason, l.createdBy && `by ${l.createdBy}`].filter(Boolean).join(" · ")}
                </span>
              </span>
              {canEdit && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => send("DELETE", { id: l.id }, l.id, "Unlocked")}
                >
                  {busy === l.id && <Loader2 className="animate-spin" />} Unlock
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit && (
        <div className="mt-4 border-t border-border pt-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="From">
              <input
                type="date"
                className={fieldControlClass}
                min={asOf}
                max={lastDate}
                value={form.startDate}
                onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate }))}
              />
            </Field>
            <Field label="To (inclusive)">
              <input
                type="date"
                className={fieldControlClass}
                min={form.startDate}
                value={form.endDate}
                onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))}
              />
            </Field>
            <Field label="Fixed price (₹, optional)">
              <input
                type="number"
                inputMode="numeric"
                className={fieldControlClass}
                placeholder="Live price"
                value={form.price}
                onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
              />
            </Field>
            <Field label="Reason (optional)">
              <input
                className={fieldControlClass}
                maxLength={200}
                value={form.reason}
                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
              />
            </Field>
          </div>
          <Button className="mt-3" variant="outline" disabled={busy !== null || !form.startDate || !form.endDate} onClick={lock}>
            {busy === "new" ? <Loader2 className="animate-spin" /> : <Lock />} Lock these nights
          </Button>
        </div>
      )}
    </Panel>
  );
}
