"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/admin/pricing", label: "Calendar" },
  { href: "/admin/pricing/market", label: "Market" },
  { href: "/admin/pricing/analytics", label: "Analytics" },
  { href: "/admin/pricing/publishing", label: "Publishing" },
  { href: "/admin/pricing/history", label: "History" },
  { href: "/admin/pricing/settings", label: "Settings" },
  { href: "/admin/pricing/rules", label: "Website rules" },
];

/** Section tabs for Pricing. Keeps the selected property when switching. */
export function PricingNav({ propertyId }: { propertyId?: string }) {
  const pathname = usePathname();
  const query = propertyId ? `?property=${propertyId}` : "";

  return (
    <nav className="mt-5 flex gap-1 overflow-x-auto border-b border-border" aria-label="Pricing sections">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={`${tab.href}${query}`}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
