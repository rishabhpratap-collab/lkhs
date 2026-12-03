"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Body =
  | { action: "QUEUE_APPROVED" }
  | { action: "PROCESS" }
  | { action: "RETRY"; jobId: string }
  | { action: "CONFIRM_MANUAL"; jobId: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Messages live here rather than being passed in: server pages can't hand functions to client components. */
function successMessage(action: Body["action"], r: Record<string, number>) {
  switch (action) {
    case "QUEUE_APPROVED":
      return `Queued ${plural(r.nights ?? 0, "price")}${r.failed || r.retrying ? " - some didn't go out yet, see below" : ""}`;
    case "PROCESS":
      return `Queue processed: ${r.published ?? 0} sent, ${r.failed ?? 0} failed, ${r.retrying ?? 0} retrying`;
    case "RETRY":
      return r.published ? "Published" : "Retried - check the status below";
    case "CONFIRM_MANUAL":
      return `${plural(r.nights ?? 0, "price")} marked as entered`;
  }
}

/** One button that calls the publish API and refreshes the page. */
export function PublishButton({
  body,
  children,
  variant = "outline",
  size = "default",
  confirm,
}: {
  body: Body;
  children: ReactNode;
  variant?: "default" | "outline" | "ghost";
  size?: "default" | "sm";
  /** Ask for a second tap before acting. */
  confirm?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);

  async function run() {
    if (confirm && !armed) {
      setArmed(true);
      setTimeout(() => setArmed(false), 5000);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/pricing/dynamic/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "That didn't work.");
      toast.success(successMessage(body.action, data));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
      setArmed(false);
    }
  }

  return (
    <Button variant={armed ? "default" : variant} size={size} disabled={busy} onClick={run}>
      {busy && <Loader2 className="animate-spin" />}
      {armed ? confirm : children}
    </Button>
  );
}
