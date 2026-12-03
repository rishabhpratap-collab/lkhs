import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { KpiCard } from "@/components/admin/kpi-card";
import { DataTable, Panel } from "@/components/admin/panel";
import { PeriodPicker } from "@/components/admin/period-picker";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { OccupancyChart } from "@/components/charts/occupancy-chart";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { toISODate } from "@/lib/dates";
import { parsePeriod, periodQuery } from "@/lib/finance/period";
import { formatBucket, formatDateShort, formatINR, formatINRCompact, formatPercent } from "@/lib/format";
import { backtestWindow, getPricingAnalytics } from "@/lib/pricing/dynamic/analytics";
import { loadBacktest } from "@/lib/pricing/dynamic/backtest-loader";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const LEADS = [7, 14, 30];

function pctChange(from: number, to: number) {
  return from ? ((to - from) / from) * 100 : 0;
}

function signed(n: number, digits = 1) {
  return `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export default async function PricingAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePortfolioAccess(INVENTORY_ROLES);
  const params = await searchParams;
  const period = parsePeriod(params, "year");
  const query = periodQuery(period);
  const lead = LEADS.includes(Number(params.lead)) ? Number(params.lead) : 14;
  const window = backtestWindow(period);

  const [a, bt] = await Promise.all([
    getPricingAnalytics(period),
    window ? loadBacktest(window, lead) : Promise.resolve(null),
  ]);
  const t = a.total;
  const vsBase = pctChange(t.baselineRevenue, t.revenue);

  return (
    <AdminPage>
      <PageHeader title="Pricing" description="How rates and occupancy are working out, and how the pricing engine would have done." />
      <PricingNav />

      <div className="mt-5">
        <PeriodPicker key={query} kind={period.kind} from={toISODate(period.from)} to={toISODate(period.to)} label={period.label} />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard label="Occupancy" value={formatPercent(t.occupancyPct)} hint={`${t.nightsSold} of ${t.availableNights} nights sold`} />
        <KpiCard label="ADR" value={formatINR(t.adr)} hint="Average room rate per sold night" />
        <KpiCard label="RevPAN" value={formatINR(t.revPan)} hint="Room revenue per available night" />
        <KpiCard label="Room revenue" value={formatINRCompact(t.revenue)} hint={period.label} />
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel title="Against a flat base rate" description="The same sold nights priced at each home's base rate.">
          {t.nightsSold === 0 ? (
            <p className="text-sm text-muted-foreground">No nights sold in this period.</p>
          ) : (
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Actual room revenue</span><span className="font-medium tabular-nums">{formatINR(t.revenue)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">At base rate</span><span className="tabular-nums">{formatINR(t.baselineRevenue)}</span></div>
              <div className="flex justify-between border-t border-border pt-2">
                <span className="text-muted-foreground">Difference</span>
                <span className={cn("font-medium tabular-nums", vsBase >= 0 ? "text-chart-1" : "text-destructive")}>
                  {formatINR(t.revenue - t.baselineRevenue)} ({signed(vsBase)})
                </span>
              </div>
              <p className="pt-1 text-xs text-muted-foreground">
                Assumes the same bookings would have come in at the flat rate - a guide, not proof. OTA prices are set
                on each site, so this compares what was earned with the base rate, whatever set the price.
              </p>
            </div>
          )}
        </Panel>

        <Panel title="Nights sold at a dynamic price" description="Website price at booking time was an approved dynamic price.">
          {t.dynamicNights === 0 ? (
            <p className="text-sm text-muted-foreground">
              None in this period yet. This fills in once website publishing is on and guests book at approved prices.
            </p>
          ) : (
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Nights</span><span className="font-medium tabular-nums">{t.dynamicNights} of {t.nightsSold}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Their ADR</span><span className="tabular-nums">{formatINR(t.dynamicAdr)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">ADR of all other nights</span><span className="tabular-nums">{formatINR(t.otherAdr)}</span></div>
              <p className="pt-1 text-xs text-muted-foreground">Different nights, so different demand - compare trends over months rather than one period.</p>
            </div>
          )}
        </Panel>
      </div>

      <Panel className="mt-5" title="Occupancy and rate over time" description={`${period.label} · by ${period.bucket}`}>
        <OccupancyChart data={a.trend.map((p) => ({ month: p.bucket, occupancy: p.occupancy }))} />
        <div className="mt-4 -mx-5 -mb-5">
          <DataTable
            headers={[
              { label: period.bucket === "day" ? "Day" : "Month" },
              { label: "Nights sold", align: "right" },
              { label: "Occupancy", align: "right" },
              { label: "ADR", align: "right" },
              { label: "Room revenue", align: "right" },
            ]}
          >
            {a.trend.filter((p) => period.bucket === "month" || p.nightsSold > 0).map((p) => (
              <tr key={p.bucket}>
                <td className="px-4 py-2 whitespace-nowrap">{formatBucket(p.bucket, true)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{p.nightsSold}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatPercent(p.occupancy)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{p.nightsSold ? formatINR(p.adr) : "-"}</td>
                <td className="px-4 py-2 text-right tabular-nums">{formatINR(p.revenue)}</td>
              </tr>
            ))}
          </DataTable>
        </div>
      </Panel>

      <Panel flush className="mt-5" title="By property">
        <DataTable
          headers={[
            { label: "Property" },
            { label: "Occupancy", align: "right" },
            { label: "ADR", align: "right" },
            { label: "RevPAN", align: "right" },
            { label: "Room revenue", align: "right" },
            { label: "vs base rate", align: "right" },
            { label: "Dynamic nights", align: "right" },
          ]}
        >
          {a.properties.map((p) => (
            <tr key={p.id}>
              <td className="px-4 py-2.5">{p.name}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatPercent(p.occupancyPct)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{p.nightsSold ? formatINR(p.adr) : "-"}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(p.revPan)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(p.revenue)}</td>
              <td className="px-4 py-2.5 text-right tabular-nums text-muted-foreground">
                {p.nightsSold ? signed(pctChange(p.baselineRevenue, p.revenue)) : "-"}
              </td>
              <td className="px-4 py-2.5 text-right tabular-nums">{p.dynamicNights || "-"}</td>
            </tr>
          ))}
        </DataTable>
      </Panel>

      <Panel className="mt-5" title="Booking lead time" description="Days between booking and check-in, for stays starting in this period.">
        {a.lead.bookings === 0 ? (
          <p className="text-sm text-muted-foreground">No bookings with a known booking date in this period.</p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-[12rem_1fr]">
            <div className="space-y-2 text-sm">
              <p><span className="text-2xl font-semibold tabular-nums">{a.lead.median}</span> <span className="text-muted-foreground">days median</span></p>
              <p className="text-muted-foreground">{a.lead.mean!.toFixed(1)} days on average, {a.lead.bookings} bookings.</p>
              {a.lead.excluded > 0 && (
                <p className="text-xs text-muted-foreground">{a.lead.excluded} entered after the stay began, so their booking date is unknown - left out.</p>
              )}
            </div>
            <ul className="space-y-1 text-sm">
              {a.lead.bands.map((b) => (
                <li key={b.label} className="flex justify-between gap-3">
                  <span className="text-muted-foreground">{b.label}</span>
                  <span className="tabular-nums">{b.count} <span className="text-muted-foreground">({formatPercent(b.pct, 0)})</span></span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>

      <Panel
        className="mt-5"
        title="Backtest"
        description="Past nights priced by today's engine and settings, as if from a set number of days before - using only bookings, events and competitor rates known then."
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">Priced</span>
          {LEADS.map((l) => (
            <Link
              key={l}
              href={`/admin/pricing/analytics?${query}&lead=${l}`}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium",
                l === lead ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {l} days ahead
            </Link>
          ))}
        </div>

        {!bt ? (
          <p className="mt-4 text-sm text-muted-foreground">This period hasn&apos;t happened yet - pick a period in the past.</p>
        ) : bt.summary.nights === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">No nights to score between {formatDateShort(bt.from)} and {formatDateShort(bt.to)}.</p>
        ) : (
          <div className="mt-4 space-y-5">
            <p className="text-xs text-muted-foreground">
              {formatDateShort(bt.from)} - {formatDateShort(bt.to)}: {bt.summary.nights} nights scored ({bt.summary.sold} sold later,{" "}
              {bt.summary.unsold} never sold), {bt.summary.excluded} left out because they were already booked or blocked by then.
            </p>

            <div className="grid gap-5 lg:grid-cols-3">
              <div className="space-y-1.5 text-sm">
                <h3 className="label-eyebrow">Did demand scores make sense?</h3>
                <p>
                  Nights that sold: <span className="font-medium tabular-nums">{bt.summary.avgDemandSold?.toFixed(0) ?? "-"}/100</span>
                </p>
                <p>
                  Nights that didn&apos;t: <span className="font-medium tabular-nums">{bt.summary.avgDemandUnsold?.toFixed(0) ?? "-"}/100</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {bt.summary.avgDemandSold !== null && bt.summary.avgDemandUnsold !== null
                    ? bt.summary.avgDemandSold > bt.summary.avgDemandUnsold
                      ? "Good sign: nights that went on to sell were scored as busier."
                      : "Worth a look: nights that sold weren't scored busier than ones that didn't. Check weights and thresholds in Settings."
                    : "Needs both sold and unsold nights to compare."}
                </p>
              </div>

              <div className="space-y-1.5 text-sm">
                <h3 className="label-eyebrow">Nights that sold</h3>
                <div className="flex justify-between"><span className="text-muted-foreground">Actually earned</span><span className="tabular-nums">{formatINR(bt.summary.actualRevenue)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">At recommended prices</span><span className="tabular-nums">{formatINR(bt.summary.recommendedRevenue)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">At base rate</span><span className="tabular-nums">{formatINR(bt.summary.baseRevenue)}</span></div>
                <p className="text-xs text-muted-foreground">
                  Recommended higher than achieved on {bt.summary.askedMore}, lower on {bt.summary.askedLess} (beyond ±5%).
                </p>
              </div>

              <div className="space-y-1.5 text-sm">
                <h3 className="label-eyebrow">Nights that never sold</h3>
                <p>
                  Recommended on average{" "}
                  <span className="font-medium tabular-nums">
                    {bt.summary.unsoldVsBase === null ? "-" : signed(bt.summary.unsoldVsBase * 100)}
                  </span>{" "}
                  vs base rate.
                </p>
                <p className="text-xs text-muted-foreground">
                  A discount here means the engine would have tried to fill these nights.
                </p>
              </div>
            </div>

            <div className="-mx-5 -mb-5">
              <DataTable
                headers={[
                  { label: "Property" },
                  { label: "Sold / scored", align: "right" },
                  { label: "Demand: sold vs not", align: "right" },
                  { label: "Earned", align: "right" },
                  { label: "At recommended", align: "right" },
                ]}
              >
                {bt.byProperty.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5">
                      {p.name}
                      {!p.configured && <span className="block text-xs text-muted-foreground">Not set up - suggested defaults used</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{p.sold} / {p.nights}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {p.avgDemandSold?.toFixed(0) ?? "-"} vs {p.avgDemandUnsold?.toFixed(0) ?? "-"}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(p.actualRevenue)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(p.recommendedRevenue)}</td>
                  </tr>
                ))}
              </DataTable>
            </div>
          </div>
        )}
        {bt && (
          <p className="mt-8 text-xs text-muted-foreground">
            The backtest can&apos;t know how guests would have reacted to different prices, so revenue at recommended
            prices assumes the same bookings. It also can&apos;t apply the per-recalculation change limit, since past
            live prices weren&apos;t recorded. At most 180 nights are scored.
          </p>
        )}
      </Panel>
    </AdminPage>
  );
}
