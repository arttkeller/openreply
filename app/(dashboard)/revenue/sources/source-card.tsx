import type { ReactNode } from "react";
import { getI18n } from "@/lib/i18n/server";
import { formatCount, formatMoney, formatPercent } from "@/lib/revenue/format";
import type { Group } from "@/lib/revenue/sources";

type SourceCardProps = Omit<Group, "key"> & {
  title: string;
  isAds?: boolean;
  /** The revenue of all the sources together. */
  total: number;
  currency: string;
  /** What it made in the `days` right before. */
  before?: number;
  days: number;
  children?: ReactNode;
};

export async function SourceCard({
  title,
  isAds,
  sums,
  activity,
  clicksOfDirects,
  total,
  currency,
  before = 0,
  days,
  children,
}: SourceCardProps) {
  const { t, locale } = await getI18n();
  const steps: { name: string; count: number | null; fromBefore?: number | null }[] = [
    { name: isAds ? t("Impressions") : t("Views"), count: activity.views },
    // Only the campaigns of Instagram send Directs. Who clicks an ad gets none.
    ...(isAds || activity.directs === null ? [] : [{ name: t("Directs sent"), count: activity.directs }]),
    // Who came by the bio did not get a Direct before.
    { name: t("Clicks"), count: activity.clicks, fromBefore: clicksOfDirects ?? activity.clicks },
    { name: t("Signups"), count: sums.leads },
    { name: t("Meetings"), count: sums.calls },
    { name: t("Customers"), count: sums.customers },
  ];
  /** Against the last step that was measured. */
  const rateOf = (index: number) => {
    const { count, fromBefore = count } = steps[index];
    const previous = steps.slice(0, index).findLast((step) => step.count !== null)?.count;
    // Above 100% the two steps do not count the same people.
    return fromBefore !== null && previous && fromBefore <= previous ? fromBefore / previous : null;
  };

  return (
    <section className="panel rounded p-4 sm:p-6">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-1 text-2xl font-semibold">{formatMoney(sums.revenueCents, currency, locale)}</p>
      <p className="mt-1 text-sm text-muted">
        {t("{share} of the total", { share: formatPercent(total > 0 ? sums.revenueCents / total : null, locale) })}
        {before > 0 && <Change of={(sums.revenueCents - before) / before} days={days} />}
      </p>
      {children}
      <table className="mt-4 w-full text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted">
            <th scope="col" className="py-2 text-left font-medium">{t("Step")}</th>
            <th scope="col" className="py-2 text-right font-medium">{t("Total")}</th>
            <th scope="col" className="py-2 text-right font-medium">{t("Of the step before")}</th>
          </tr>
        </thead>
        <tbody>
          {steps.map(({ name, count }, index) => (
            <tr key={name} className="border-b border-border last:border-0">
              <th scope="row" className="py-2 text-left font-normal">{name}</th>
              <td className="py-2 text-right tabular-nums">{formatCount(count, locale)}</td>
              <td className="py-2 text-right tabular-nums text-muted">{formatPercent(rateOf(index), locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

async function Change({ of: change, days }: { of: number; days: number }) {
  const { t, locale } = await getI18n();
  return (
    <>
      {" · "}
      <span className={change >= 0 ? "text-success" : "text-error"}>
        {t(days === 1 ? "{change} against the day before" : "{change} against the {count} days before", {
          change: `${change > 0 ? "+" : ""}${formatPercent(change, locale)}`,
          count: days,
        })}
      </span>
    </>
  );
}
