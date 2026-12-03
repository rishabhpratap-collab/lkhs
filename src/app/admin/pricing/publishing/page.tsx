import { Download } from "lucide-react";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { DataTable, Panel } from "@/components/admin/panel";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { PublishButton } from "@/components/admin/pricing/publishing-actions";
import { Badge } from "@/components/ui/badge";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { can, INVENTORY_ROLES, PRICE_APPROVE_ROLES } from "@/lib/auth/roles";
import { formatDateShort, formatDateTime } from "@/lib/format";
import { CHANNEL_NAMES } from "@/lib/pricing/dynamic/publishing/adapters";
import { getPublishingOverview } from "@/lib/pricing/dynamic/publishing/queries";
import { getLaunchChecklist, type CheckState } from "@/lib/pricing/dynamic/launch";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const JOB_STATUS: Record<string, { label: string; className: string }> = {
  QUEUED: { label: "Queued", className: "border-chart-3/25 bg-chart-3/10 text-chart-3" },
  RUNNING: { label: "Sending", className: "border-chart-3/25 bg-chart-3/10 text-chart-3" },
  SUCCEEDED: { label: "Published", className: "border-chart-1/25 bg-chart-1/10 text-chart-1" },
  FAILED: { label: "Failed", className: "border-destructive/25 bg-destructive/10 text-destructive" },
  MANUAL_PENDING: { label: "Waiting for manual entry", className: "border-chart-4/25 bg-chart-4/10 text-chart-4" },
  CANCELLED: { label: "Replaced", className: "border-border bg-muted text-muted-foreground" },
};

const CHECK_STYLE: Record<CheckState, { mark: string; className: string; label: string }> = {
  done: { mark: "✓", className: "bg-chart-1/15 text-chart-1", label: "Done" },
  todo: { mark: "○", className: "bg-muted text-muted-foreground", label: "To do" },
  warning: { mark: "!", className: "bg-chart-4/15 text-chart-4", label: "Needs a look" },
  info: { mark: "i", className: "bg-chart-3/15 text-chart-3", label: "Note" },
};

export default async function PricingPublishingPage() {
  const { user } = await requirePortfolioAccess(INVENTORY_ROLES);
  const isAdmin = can(user.role, PRICE_APPROVE_ROLES);
  const [data, checklist] = await Promise.all([getPublishingOverview(), getLaunchChecklist()]);
  const on = data.enabled.length > 0;

  return (
    <AdminPage>
      <PageHeader title="Pricing" description="Where approved prices go, and whether they got there." />
      <PricingNav />

      <div className="mt-5 space-y-5">
        <Panel title="Launch checklist" description="Worked out from live data. Get these green before switching publishing on, then keep an eye on them.">
          <ul className="space-y-3">
            {checklist.map((c) => {
              const style = CHECK_STYLE[c.state];
              return (
                <li key={c.key} className="flex items-start gap-3 text-sm">
                  <span
                    className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[0.6875rem] font-bold", style.className)}
                    aria-label={style.label}
                    title={style.label}
                  >
                    {style.mark}
                  </span>
                  <span>
                    <span className="font-medium text-foreground">{c.title}</span>
                    <span className="block text-xs text-muted-foreground">{c.detail}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel title="Publishing">
          {on ? (
            <div className="space-y-3 text-sm">
              <p>
                Approved prices are published to:{" "}
                <span className="font-medium text-foreground">{data.enabled.map((c) => CHANNEL_NAMES[c]).join(", ")}</span>.
                {data.enabled.includes("WEBSITE") && " Website prices go live as soon as they're approved, and are read back to check."}
                {data.enabled.some((c) => c !== "WEBSITE") && " Booking-site prices wait below for someone to enter them on the extranet."}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {isAdmin && data.approvedAwaiting > 0 && (
                  <PublishButton
                    variant="default"
                    body={{ action: "QUEUE_APPROVED" }}
                    confirm={`Tap again to publish ${data.approvedAwaiting}`}
                  >
                    Publish {data.approvedAwaiting} earlier approval{data.approvedAwaiting === 1 ? "" : "s"}
                  </PublishButton>
                )}
                {isAdmin && (
                  <PublishButton body={{ action: "PROCESS" }}>
                    Process queue now
                  </PublishButton>
                )}
              </div>
              {data.approvedAwaiting > 0 && (
                <p className="text-xs text-muted-foreground">
                  {data.approvedAwaiting} price{data.approvedAwaiting === 1 ? " was" : "s were"} approved before publishing was on.
                  They aren&apos;t sent automatically - check them in the calendar first.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Off - recommendation-only mode.</p>
              <p>
                Approved prices are saved but not sent anywhere. To switch publishing on, set{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-xs">PRICE_PUBLISHING_CHANNELS</code> in the deployment settings
                (for example <code className="rounded bg-muted px-1 py-0.5 text-xs">WEBSITE</code>, or{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-xs">WEBSITE,AIRBNB,BOOKING_COM</code>) and redeploy the app and the worker.
              </p>
              {data.approvedAwaiting > 0 && <p>{data.approvedAwaiting} approved prices are waiting.</p>}
            </div>
          )}
        </Panel>

        {data.manual.length > 0 && (
          <Panel
            title="To enter on booking sites"
            description="These sites have no connection we're allowed to use, so prices are entered by hand. Download the list, update the extranet, then mark the batch as entered."
          >
            <div className="space-y-5">
              {data.manual.map((m) => (
                <section key={m.channel}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium text-foreground">
                      {CHANNEL_NAMES[m.channel]} · {m.nights} night{m.nights === 1 ? "" : "s"}
                    </h3>
                    {m.nights > 0 && (
                      <a
                        href={`/api/admin/pricing/dynamic/publish/export?channel=${m.channel}`}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-primary"
                      >
                        <Download className="size-4" /> Download CSV
                      </a>
                    )}
                  </div>
                  {m.batches.length === 0 ? (
                    <p className="mt-1 text-sm text-muted-foreground">Nothing waiting.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                      {m.batches.map((b) => (
                        <li key={b.jobId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                          <span>
                            {b.property} · {b.nights} night{b.nights === 1 ? "" : "s"},{" "}
                            {b.first === b.last ? formatDateShort(b.first) : `${formatDateShort(b.first)} - ${formatDateShort(b.last)}`}
                          </span>
                          <PublishButton
                            size="sm"
                            body={{ action: "CONFIRM_MANUAL", jobId: b.jobId }}
                            confirm="Tap again to confirm"
                          >
                            Mark as entered
                          </PublishButton>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          </Panel>
        )}

        <Panel flush title="Recent publishing" description="The last 50 batches. Failed batches retry automatically up to five times.">
          {data.jobs.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">Nothing has been published yet.</p>
          ) : (
            <DataTable
              headers={[
                { label: "Queued" },
                { label: "Property" },
                { label: "Where" },
                { label: "Nights", align: "right" },
                { label: "Status" },
                { label: "Details" },
                { label: "" },
              ]}
            >
              {data.jobs.map((j) => {
                const status = JOB_STATUS[j.status] ?? { label: j.status, className: "" };
                return (
                  <tr key={j.id} className="align-top">
                    <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground">{formatDateTime(j.createdAt)}</td>
                    <td className="px-4 py-2.5">{j.property}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{CHANNEL_NAMES[j.channel]}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{j.nights}</td>
                    <td className="px-4 py-2.5"><Badge className={status.className}>{status.label}</Badge></td>
                    <td className="max-w-80 px-4 py-2.5 text-xs text-muted-foreground">
                      {j.verifiedAt && <span className="block">Checked {formatDateTime(j.verifiedAt)}</span>}
                      {j.attempts > 1 && <span className="block">{j.attempts} attempts</span>}
                      {j.status === "QUEUED" && j.nextAttemptAt && <span className="block">Next try {formatDateTime(j.nextAttemptAt)}</span>}
                      {j.lastError && <span className="block">{j.lastError}</span>}
                      {j.createdBy && <span className="block">By {j.createdBy}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {isAdmin && j.status === "FAILED" && (
                        <PublishButton size="sm" body={{ action: "RETRY", jobId: j.id }}>
                          Retry
                        </PublishButton>
                      )}
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </Panel>
      </div>
    </AdminPage>
  );
}
