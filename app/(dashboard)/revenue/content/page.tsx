import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import { formatCount } from "@/lib/revenue/format";
import { rankContents } from "@/lib/revenue/ranking";
import { addActivity, reportContents, sumConversions } from "@/lib/revenue/report";
import { groupRows } from "@/lib/revenue/sources";
import { readView, type Query } from "@/lib/revenue/view";
import { ADS, readCosts, SpendNote } from "../ads";
import { ContentTable } from "../content-table";
import { ALL_SOURCES, RevenueHeader, SourceTabs } from "../controls";
import { CountedSince } from "../counted-since";
import { NoFunnel } from "../no-funnel";
import { OtherCurrencies } from "../other-currencies";
import { SumCards } from "../sum-cards";

export default async function ContentPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header, query } = view;
  const [{ t, locale }, rows, bySource, [total]] = await Promise.all([
    getI18n(),
    reportContents(scope),
    sumConversions(scope, "source"),
    sumConversions(scope, "total"),
  ]);
  // Some sources never have a content, as the direct visits.
  const sources = groupRows("source", rows, bySource).filter(({ key }) => rows.some(({ content }) => content?.source === key));
  const chosen = sources.find(({ key }) => key === query.source);
  const tab = chosen?.key ?? ALL_SOURCES;
  const { sums, activity } = chosen ?? { sums: total, activity: addActivity(rows) };
  const ranked = rankContents(rows, total.customers).rows;
  const count = (value: number | null) => formatCount(value, locale);
  const cards =
    tab === ADS
      ? await readCosts({ ...sums, ...activity }, scope.currency)
      : [
          { label: t("Clicks"), value: count(activity.clicks) },
          { label: t("Directs sent"), value: count(activity.directs) },
          { label: t("Comments"), value: count(activity.comments) },
          { label: t("Views"), value: count(activity.views) },
        ];

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} />
      {sources.length > 0 && <SourceTabs sources={sources.map(({ key }) => key)} value={tab} />}
      <CountedSince scope={scope} />
      {tab === ADS && <SpendNote scope={scope} />}
      <div className="grid grid-cols-2 gap-3 *:first:col-span-2 sm:grid-cols-4 sm:gap-4">
        <SumCards sums={sums} currency={scope.currency} />
        {cards.map((card) => (
          <StatCard key={card.label} {...card} />
        ))}
      </div>
      <OtherCurrencies scope={scope} />
      <ContentTable
        rows={chosen ? ranked.filter(({ content }) => content?.source === tab) : ranked}
        currency={scope.currency}
        isAds={tab === ADS}
      />
    </div>
  );
}
