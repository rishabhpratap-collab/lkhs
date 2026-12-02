import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { DataTable, Panel } from "@/components/admin/panel";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { Badge } from "@/components/ui/badge";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { db } from "@/lib/db";
import { formatDateShort, formatDateTime, formatINR } from "@/lib/format";
import { getPricingHistory } from "@/lib/pricing/dynamic/queries";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const ACTION: Record<string, { label: string; className: string }> = {
  APPROVE: { label: "Approved", className: "border-chart-1/25 bg-chart-1/10 text-chart-1" },
  EDIT_AND_APPROVE: { label: "Approved (edited)", className: "border-chart-1/25 bg-chart-1/10 text-chart-1" },
  REJECT: { label: "Rejected", className: "border-border bg-muted text-muted-foreground" },
  UNDO: { label: "Undone", className: "border-chart-4/25 bg-chart-4/10 text-chart-4" },
  LOCK: { label: "Locked", className: "border-chart-3/25 bg-chart-3/10 text-chart-3" },
  UNLOCK: { label: "Unlocked", className: "border-border bg-muted text-muted-foreground" },
};

const PUBLISH: Record<string, string> = {
  QUEUED: "Queued",
  SENT: "Sent",
  VERIFIED: "Published",
  FAILED: "Publishing failed",
  MANUAL_PENDING: "Waiting for manual entry",
  MANUAL_CONFIRMED: "Entered manually",
};

function nightsLabel(nights: string) {
  const [from, to] = nights.split(" to ");
  return to ? `${formatDateShort(from)} - ${formatDateShort(to)}` : formatDateShort(from);
}

export default async function PricingHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ property?: string }>;
}) {
  await requirePortfolioAccess(INVENTORY_ROLES);
  const params = await searchParams;
  const [properties, entries] = await Promise.all([
    db.property.findMany({ where: { excludeFromBackOffice: false }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getPricingHistory(params.property),
  ]);
  const filterId = properties.some((p) => p.id === params.property) ? params.property : undefined;

  return (
    <AdminPage>
      <PageHeader title="Pricing" description="Every approval, rejection, edit and lock - who did it and when." />
      <PricingNav propertyId={filterId} />

      <div className="mt-5 flex flex-wrap gap-1.5">
        <FilterChip href="/admin/pricing/history" active={!filterId} label="All properties" />
        {properties.map((p) => (
          <FilterChip key={p.id} href={`/admin/pricing/history?property=${p.id}`} active={filterId === p.id} label={p.name} />
        ))}
      </div>

      <Panel className="mt-4" flush title="History" description="The most recent 200 entries. Entries are never edited or removed.">
        {entries.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">Nothing has been approved, rejected or locked yet.</p>
        ) : (
          <DataTable
            headers={[
              { label: "When" },
              { label: "Who" },
              { label: "Property" },
              { label: "Night" },
              { label: "What" },
              { label: "Live then", align: "right" },
              { label: "Recommended", align: "right" },
              { label: "Price set", align: "right" },
              { label: "Publishing" },
            ]}
          >
            {entries.map((e) => {
              const action = ACTION[e.action] ?? { label: e.action, className: "" };
              return (
                <tr key={e.id} className="align-top">
                  <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{formatDateTime(e.at)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{e.who}</td>
                  <td className="px-4 py-2.5">{e.property}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{nightsLabel(e.nights)}</td>
                  <td className="px-4 py-2.5">
                    <Badge className={action.className}>{action.label}</Badge>
                    {e.note && <span className="mt-1 block max-w-56 text-xs text-muted-foreground">{e.note}</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {e.livePrice === null ? "-" : formatINR(e.livePrice)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                    {e.recommendedPrice === null ? "-" : formatINR(e.recommendedPrice)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                    {e.price === null ? (e.kind === "LOCK" ? "Live price" : "-") : formatINR(e.price)}
                  </td>
                  <td className="px-4 py-2.5 text-xs whitespace-nowrap text-muted-foreground">
                    {e.kind !== "DECISION" || e.action === "REJECT" || e.action === "UNDO"
                      ? "-"
                      : e.publishStatus
                        ? PUBLISH[e.publishStatus] ?? e.publishStatus
                        : "Not published yet"}
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </Panel>
    </AdminPage>
  );
}

function FilterChip({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
}
