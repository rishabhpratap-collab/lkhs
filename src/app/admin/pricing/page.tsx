import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { PricingCalendar } from "@/components/admin/pricing/pricing-calendar";
import { PricingLocks } from "@/components/admin/pricing/pricing-locks";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { RunPricingButton } from "@/components/admin/pricing/run-pricing-button";
import { Button } from "@/components/ui/button";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { can, INVENTORY_ROLES, PRICE_APPROVE_ROLES } from "@/lib/auth/roles";
import { formatDateTime } from "@/lib/format";
import { getPricingCalendar, getPricingProperties } from "@/lib/pricing/dynamic/queries";
import { CHANNEL_NAMES, enabledPublishChannels } from "@/lib/pricing/dynamic/publishing/adapters";

export const dynamic = "force-dynamic";

export default async function PricingCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ property?: string; month?: string }>;
}) {
  const { user } = await requirePortfolioAccess(INVENTORY_ROLES);
  const canApprove = can(user.role, PRICE_APPROVE_ROLES);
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
  const channels = enabledPublishChannels();

  return (
    <AdminPage>
      <PageHeader
        title="Pricing"
        description="Recommended nightly prices for the next 90 days. Nothing goes live without approval."
        actions={<RunPricingButton disabled={!anyEnabled} />}
      />
      <PricingNav propertyId={chosen?.id} />

      <p className="mt-5 rounded-lg border border-chart-3/25 bg-chart-3/8 p-4 text-sm text-muted-foreground">
        {channels.length === 0 ? (
          <>
            Recommendation-only mode. Prices are calculated every night at 3 am and
            can be approved here, but approved prices aren&apos;t published to the
            website or booking sites - publishing is switched off.
          </>
        ) : (
          <>
            Publishing is on for {channels.map((c) => CHANNEL_NAMES[c]).join(", ")}. Approving a price sends it there
            {channels.some((c) => c !== "WEBSITE") && " (booking sites are entered by hand from the Publishing tab)"}.
          </>
        )}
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
          <div className="space-y-5">
            <PricingCalendar data={data} month={month} properties={properties} canApprove={canApprove} publishingOn={channels.length > 0} />
            <PricingLocks
              propertyId={data.property.id}
              locks={data.locks}
              asOf={data.asOf}
              lastDate={data.days[data.days.length - 1].date}
              canEdit={canApprove}
            />
          </div>
        )}
      </div>
    </AdminPage>
  );
}
