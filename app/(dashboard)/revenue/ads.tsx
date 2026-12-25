import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { getI18n } from "@/lib/i18n/server";
import { formatDay, formatMoney, formatRatio } from "@/lib/revenue/format";
import { brasiliaDay } from "@/lib/revenue/period";
import { costsOf, type Costs } from "@/lib/revenue/ranking";
import type { Scope } from "@/lib/revenue/report";
import type { Group } from "@/lib/revenue/sources";

export const ADS = "META_ADS";
const DAY_MS = 86_400_000;

/** The spend, and what it brought, ready to show. */
export async function readCosts(row: Parameters<typeof costsOf>[0], currency: string) {
  const { t, locale } = await getI18n();
  const { leadCostCents, customerCostCents, returnRatio }: Costs = costsOf(row);
  const money = (value: number | null) => formatMoney(value, currency, locale);
  return [
    { label: t("Spend"), value: money(row.spendCents) },
    { label: t("Cost per signup"), value: money(leadCostCents) },
    { label: t("Cost per customer"), value: money(customerCostCents) },
    { label: t("Return"), value: formatRatio(returnRatio, locale) },
  ];
}

/** The totals of all the ads, for the card of the source. */
export async function AdCosts({ scope, sums, activity }: Pick<Group, "sums" | "activity"> & { scope: Scope }) {
  const costs = await readCosts({ ...sums, ...activity }, scope.currency);
  return (
    <div className="mt-4 space-y-3">
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {costs.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-1 font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <SpendNote scope={scope} />
    </div>
  );
}

/** A day without its spend makes the costs too low and the return too high. */
export async function SpendNote({ scope: { funnelId } }: { scope: Scope }) {
  const [{ t, locale }, funnel] = await Promise.all([
    getI18n(),
    prisma.funnel.findUniqueOrThrow({ where: { id: funnelId }, select: { adsToken: true, lastAdsReadAt: true } }),
  ]);
  if (!funnel.adsToken || !funnel.lastAdsReadAt)
    return (
      <p className="text-xs text-muted">
        {t("The spend of the ads is not connected yet.")}{" "}
        <Link href="/settings" className="underline underline-offset-4">
          {t("Set up in Settings")}
        </Link>
      </p>
    );
  return (
    <p className="text-xs text-muted">
      {t("The spend goes up to {date}. Each day enters in the early hours of the next one.", {
        date: formatDay(brasiliaDay(funnel.lastAdsReadAt.getTime() - DAY_MS), locale),
      })}
    </p>
  );
}
