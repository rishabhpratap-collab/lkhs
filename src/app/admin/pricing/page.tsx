import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { PricingCalendar } from "@/components/admin/pricing/pricing-calendar";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { RunPricingButton } from "@/components/admin/pricing/run-pricing-button";
import { Button } from "@/components/ui/button";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { formatDateTime } from "@/lib/format";
import { getPricingCalendar, getPricingProperties } from "@/lib/pricing/dynamic/queries";

export const dynamic = "force-dynamic";

export default async function PricingCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ property?: string; month?: string }>;
}) {
  await requirePortfolioAccess(INVENTORY_ROLES);
  const params = await searchParams;
  const properties = await getPricingProperties();

  const chosen =
    properties.find((p) => p.id === params.property) ??
    properties.find((p) => p.enabled) ??
    properties[0];

  const data = chosen ? await getPricingCalendar(chosen.id) : null;
  const months = data ? [...new Set(data.days.map((d) => d.date.slice(0, 7)))] : [];
  const month = params.month && months.includes(params.month) ? params.month : months[0];
  const anyEnabled = properties.some((p) => p.enabled);

  return (
    <AdminPage>
      <PageHeader
        title="Pricing"
        description="Recommended nightly prices for the next 90 days. Nothing goes live without approval."
        actions={<RunPricingButton disabled={!anyEnabled} />}
      />
      <PricingNav propertyId={chosen?.id} />

      <p className="mt-5 rounded-lg border border-chart-3/25 bg-chart-3/8 p-4 text-sm text-muted-foreground">
        Recommendation-only mode. Prices are calculated every night at 3 am,
        but none are published to the website or booking sites yet. Approving
        and publishing come next.
        {data?.lastRun && (
          <span className="mt-1 block text-xs">
            Last calculated {formatDateTime(data.lastRun.startedAt)}
            {data.lastRun.status === "FAILED" && ` - failed: ${data.lastRun.error ?? "unknown error"}`}
            {data.lastRun.status === "RUNNING" && " - still running"}
          </span>
        )}
      </p>

      <div className="mt-5">
        {!data || !month ? (
          <p className="text-sm text-muted-foreground">No properties to price yet.</p>
        ) : !data.property.enabled ? (
          <div className="soft-card p-6 text-center">
            <p className="font-medium text-foreground">{data.property.name} isn&apos;t set up for dynamic pricing</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Set its minimum and maximum prices and switch it on to get recommendations.
            </p>
            <Button className="mt-4" render={<Link href={`/admin/pricing/settings?property=${data.property.id}`} />}>
              Set up pricing
            </Button>
          </div>
        ) : (
          <PricingCalendar data={data} month={month} properties={properties} />
        )}
      </div>
    </AdminPage>
  );
}
