import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { DataTable, Panel } from "@/components/admin/panel";
import { MarketCompetitors } from "@/components/admin/pricing/market-competitors";
import { MarketEvents } from "@/components/admin/pricing/market-events";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { toISODate } from "@/lib/dates";
import { formatDateShort, formatINR } from "@/lib/format";
import { INDORE_EVENT_SUGGESTIONS } from "@/lib/pricing/dynamic/indore-calendar";
import { getCompetitors, getDemandTrends, getEvents, getMarketComparison } from "@/lib/pricing/dynamic/market";
import { getPricingProperties } from "@/lib/pricing/dynamic/queries";
import { todayInZone } from "@/lib/pricing/dynamic/time";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
}

export default async function PricingMarketPage({
  searchParams,
}: {
  searchParams: Promise<{ property?: string }>;
}) {
  await requirePortfolioAccess(INVENTORY_ROLES);
  const params = await searchParams;
  const today = toISODate(todayInZone());

  const [properties, trends, events, competitors] = await Promise.all([
    getPricingProperties(),
    getDemandTrends(),
    getEvents(),
    getCompetitors(),
  ]);
  const chosen = properties.find((p) => p.id === params.property) ?? properties.find((p) => p.enabled) ?? properties[0];
  const comparison = chosen ? await getMarketComparison(chosen.id) : null;
  const withMarket = comparison?.nights.filter((n) => n.marketMedian !== null) ?? [];

  return (
    <AdminPage>
      <PageHeader title="Pricing" description="Demand ahead, local events and what similar homes charge." />
      <PricingNav propertyId={chosen?.id} />

      <div className="mt-5 space-y-5">
        <Panel
          flush
          title="Demand over the next 13 weeks"
          description="All homes together. 'Usually sold by now' is how many nights were typically booked this far ahead over the last six months."
        >
          <DataTable
            headers={[
              { label: "Week" },
              { label: "Nights sold", align: "right" },
              { label: "Occupancy", align: "right" },
              { label: "Usually sold by now", align: "right" },
              { label: "Avg demand", align: "right" },
              { label: "To review", align: "right" },
            ]}
          >
            {trends.map((w) => {
              const ahead = w.typical !== null && w.sold > w.typical;
              const behind = w.typical !== null && w.sold < w.typical;
              return (
                <tr key={w.start}>
                  <td className="px-4 py-2 whitespace-nowrap">{formatDateShort(w.start)} - {formatDateShort(w.end)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{w.sold} / {w.capacity}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{w.occupancyPct}%</td>
                  <td className={cn("px-4 py-2 text-right tabular-nums", ahead && "text-chart-1", behind && "text-destructive")}>
                    {w.typical === null ? "Not enough history" : `${w.typical}${ahead ? " · ahead" : behind ? " · behind" : ""}`}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{w.avgDemand === null ? "-" : `${w.avgDemand}/100`}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{w.pending || "-"}</td>
                </tr>
              );
            })}
          </DataTable>
        </Panel>

        <div className="grid gap-5 xl:grid-cols-2">
          <MarketEvents events={events} suggestions={INDORE_EVENT_SUGGESTIONS} today={today} />
          <MarketCompetitors competitors={competitors} today={today} />
        </div>

        {comparison && (
          <Panel
            flush
            title={`${comparison.property.name} vs the market`}
            description={`Next 30 nights against the median of comparable listings (sleeping ${Math.max(1, comparison.property.maxGuests - 2)}-${comparison.property.maxGuests + 2}, checked in the last two weeks). Pricing only uses the market once ${comparison.minRates}+ listings have a rate for the night.`}
          >
            <div className="flex flex-wrap gap-1.5 px-5 pb-3">
              {properties.map((p) => (
                <Link
                  key={p.id}
                  href={`/admin/pricing/market?property=${p.id}`}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium",
                    p.id === comparison.property.id ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {p.name}
                </Link>
              ))}
            </div>
            {withMarket.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">
                No recent competitor rates for the next 30 nights yet. Pricing carries on without them, using bookings and events.
              </p>
            ) : (
              <DataTable
                headers={[
                  { label: "Night" },
                  { label: "Live", align: "right" },
                  { label: "Recommended", align: "right" },
                  { label: "Market median", align: "right" },
                  { label: "Listings", align: "right" },
                  { label: "Live vs market", align: "right" },
                ]}
              >
                {withMarket.map((n) => {
                  const gap = Math.round(((n.livePrice - n.marketMedian!) / n.marketMedian!) * 100);
                  return (
                    <tr key={n.date}>
                      <td className="px-4 py-2 whitespace-nowrap">{weekday(n.date)} {formatDateShort(n.date)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{formatINR(n.livePrice)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{n.recommended === null ? "-" : formatINR(n.recommended)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{formatINR(n.marketMedian!)}</td>
                      <td className={cn("px-4 py-2 text-right tabular-nums", n.marketCount < comparison.minRates && "text-muted-foreground")}>
                        {n.marketCount}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">
                        {gap > 0 ? "+" : ""}{gap}%
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </Panel>
        )}
      </div>
    </AdminPage>
  );
}
