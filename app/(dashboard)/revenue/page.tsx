import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import { formatDecimal, formatMoney, formatPercent } from "@/lib/revenue/format";
import { rankContents } from "@/lib/revenue/ranking";
import { medianDaysToBuy, reportContents, reportDays, sumConversions } from "@/lib/revenue/report";
import { readView, type Query } from "@/lib/revenue/view";
import { ContentTitle } from "./content-table";
import { RevenueHeader } from "./controls";
import { DayChart } from "./day-chart";
import { NoFunnel } from "./no-funnel";
import { OtherCurrencies } from "./other-currencies";
import { PublicPanel } from "./public-panel";
import { SumCards } from "./sum-cards";

export default async function RevenuePage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header, isOwner } = view;
  const [{ t, locale }, [total], days, daysToBuy, rows] = await Promise.all([
    getI18n(),
    sumConversions(scope, "total"),
    reportDays(scope),
    medianDaysToBuy(scope),
    reportContents(scope),
  ]);
  const money = (value: number | null) => formatMoney(value, scope.currency, locale);

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <SumCards sums={total} currency={scope.currency} />
        <StatCard label={t("Days until buying (median)")} value={formatDecimal(daysToBuy, locale)} />
      </div>
      <OtherCurrencies scope={scope} />
      <DayChart metrics={["revenueCents", "leads"]} days={days} currency={scope.currency} />
      <Findings ranking={rankContents(rows, total.customers)} money={money} />
      {isOwner && <PublicPanel funnelId={scope.funnelId} />}
    </div>
  );
}

type FindingsProps = { ranking: ReturnType<typeof rankContents>; money: (value: number | null) => string };

async function Findings({ ranking, money }: FindingsProps) {
  const { t, locale } = await getI18n();
  const { best, topCount, gem, idle, isEnough, rpmCents, rows } = ranking;
  const views = rows.reduce((sum, row) => sum + (row.content ? (row.views ?? 0) : 0), 0);
  const largest = best[0]?.revenueCents;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="panel rounded p-4 sm:p-6">
        <h2 className="text-sm font-semibold">{t("What made money")}</h2>
        {best.length ? (
          <>
            <p className="mt-1 text-sm text-muted">
              {topCount === 1
                ? t("1 content brings 80% of the revenue that has a content.")
                : t("{count} contents bring 80% of the revenue that has a content.", { count: topCount })}
            </p>
            <ol className="mt-4 space-y-4">
              {best.map((row) => (
                <li key={row.content?.id} className="space-y-2">
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <ContentTitle content={row.content} />
                    <span className="shrink-0 font-medium tabular-nums">{money(row.revenueCents)}</span>
                  </div>
                  <div className="h-1.5 rounded-r bg-surface-hover">
                    <div
                      className="h-full rounded-r bg-accent-hover"
                      style={{ width: `${(row.revenueCents / largest) * 100}%` }}
                    />
                  </div>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted">{t("No content brought revenue in this period.")}</p>
        )}
      </section>
      {isEnough ? (
        <div className="grid grid-cols-1 content-start gap-4">
          <section className="panel space-y-3 rounded p-4 text-sm sm:p-6">
            <h2 className="font-semibold">{t("Hidden gem")}</h2>
            {gem ? (
              <>
                <ContentTitle content={gem.content} />
                <p className="text-muted">
                  {t("{rpm} for every 1,000 views. All the contents together make {average}.", {
                    rpm: money(gem.rpmCents),
                    average: money(rpmCents),
                  })}
                </p>
              </>
            ) : (
              <p className="text-muted">{t("No content earns much more per view than the others.")}</p>
            )}
          </section>
          <section className="panel space-y-3 rounded p-4 text-sm sm:p-6">
            <h2 className="font-semibold">{t("Views without money")}</h2>
            {idle ? (
              <>
                <ContentTitle content={idle.content} />
                <p className="text-muted">
                  {t("{share} of the views and {revenue} of revenue.", {
                    share: formatPercent((idle.views ?? 0) / views, locale),
                    revenue: money(idle.revenueCents),
                  })}
                </p>
              </>
            ) : (
              <p className="text-muted">{t("No content has many views and little revenue.")}</p>
            )}
          </section>
        </div>
      ) : (
        <section className="panel rounded p-4 text-sm sm:p-6">
          <h2 className="font-semibold">{t("Hidden gem and views without money")}</h2>
          <p className="mt-1 text-muted">
            {t("There is not enough data to point at a content yet. It takes 5 contents with revenue or views and 3 customers in the period.")}
          </p>
        </section>
      )}
    </div>
  );
}
