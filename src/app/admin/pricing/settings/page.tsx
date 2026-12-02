import Link from "next/link";
import { AdminPage, PageHeader } from "@/components/admin/page-header";
import { BasePricingEditor } from "@/components/admin/base-pricing-editor";
import { PricingNav } from "@/components/admin/pricing/pricing-nav";
import { PricingSettingsForm, type SettingsFormValues } from "@/components/admin/pricing/pricing-settings-form";
import { requirePortfolioAccess } from "@/lib/auth/guards";
import { INVENTORY_ROLES } from "@/lib/auth/roles";
import { db } from "@/lib/db";
import { DEFAULT_CONFIG, defaultLimitsFor, parseConfig } from "@/lib/pricing/dynamic/config";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function PricingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ property?: string }>;
}) {
  await requirePortfolioAccess(INVENTORY_ROLES);
  const params = await searchParams;

  const properties = await db.property.findMany({
    where: { excludeFromBackOffice: false },
    select: {
      id: true,
      name: true,
      basePrice: true,
      cleaningFee: true,
      maxGuests: true,
      pricingSettings: true,
    },
    orderBy: { name: "asc" },
  });
  const property = properties.find((p) => p.id === params.property) ?? properties[0];

  const settings = property?.pricingSettings;
  const basePrice = property ? Number(property.basePrice) : 0;
  const initial: SettingsFormValues | null = property
    ? settings
      ? {
          enabled: settings.enabled,
          minStay: settings.minStay,
          limits: {
            minPrice: Number(settings.minPrice),
            maxPrice: Number(settings.maxPrice),
            roundingStep: settings.roundingStep,
            maxChangePct: Number(settings.maxChangePct),
            maxPremiumPct: Number(settings.maxPremiumPct),
            maxDiscountPct: Number(settings.maxDiscountPct),
          },
          config: parseConfig(settings.config),
        }
      : { enabled: false, minStay: 1, limits: defaultLimitsFor(basePrice), config: DEFAULT_CONFIG }
    : null;

  return (
    <AdminPage>
      <PageHeader title="Pricing" description="How recommendations are worked out for each property." />
      <PricingNav propertyId={property?.id} />

      {!property || !initial ? (
        <p className="mt-5 text-sm text-muted-foreground">No properties yet.</p>
      ) : (
        <div className="mt-5 grid gap-5 lg:grid-cols-[14rem_1fr]">
          <nav className="flex gap-1 overflow-x-auto lg:flex-col" aria-label="Properties">
            {properties.map((p) => (
              <Link
                key={p.id}
                href={`/admin/pricing/settings?property=${p.id}`}
                aria-current={p.id === property.id ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-sm transition-colors",
                  p.id === property.id
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {p.name}
                <span
                  className={cn("size-1.5 rounded-full", p.pricingSettings?.enabled ? "bg-chart-1" : "bg-border")}
                  title={p.pricingSettings?.enabled ? "Dynamic pricing on" : "Not set up"}
                />
              </Link>
            ))}
          </nav>

          <div className="min-w-0 space-y-5">
            <section className="soft-card p-5">
              <h2 className="text-base font-semibold text-foreground">{property.name}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                The base rate is the starting point for every recommendation. The cleaning fee is
                charged separately and is never part of the nightly price. Sleeps {property.maxGuests}.
              </p>
              <div className="mt-4">
                <BasePricingEditor
                  propertyId={property.id}
                  initial={{ basePrice, cleaningFee: Number(property.cleaningFee) }}
                />
              </div>
            </section>

            <PricingSettingsForm
              key={property.id}
              propertyId={property.id}
              basePrice={basePrice}
              initial={initial}
              isNew={!settings}
            />
          </div>
        </div>
      )}
    </AdminPage>
  );
}
