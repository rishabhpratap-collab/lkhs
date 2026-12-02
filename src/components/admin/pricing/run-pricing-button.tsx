"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function RunPricingButton({ propertyId, disabled }: { propertyId?: string; disabled?: boolean }) {
  const router = useRouter();
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      const res = await fetch("/api/admin/pricing/dynamic/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(propertyId ? { propertyId } : {}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "The recalculation failed.");
      toast.success(
        data.pending === 0
          ? "Prices recalculated - nothing new to review"
          : `Prices recalculated - ${data.pending} to review`,
      );
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The recalculation failed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <Button onClick={run} disabled={running || disabled} variant="outline">
      {running ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      Recalculate now
    </Button>
  );
}
