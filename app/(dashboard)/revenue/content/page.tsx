import StatCard from "@/components/stat-card";
import { getI18n } from "@/lib/i18n/server";
import { formatCount } from "@/lib/revenue/format";
import { rankContents } from "@/lib/revenue/ranking";
import { addActivity, reportContents, sumConversions } from "@/lib/revenue/report";
import { readView, type Query } from "@/lib/revenue/view";
import { ContentTable } from "../content-table";
import { RevenueHeader } from "../controls";
import { CountedSince } from "../counted-since";
import { NoFunnel } from "../no-funnel";
import { OtherCurrencies } from "../other-currencies";
import { SumCards } from "../sum-cards";

export default async function ContentPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header } = view;
  const [{ t, locale }, rows, [total]] = await Promise.all([
    getI18n(),
    reportContents(scope),
    sumConversions(scope, "total"),
  ]);
  const activity = addActivity(rows);
  const count = (value: number | null) => formatCount(value, locale);

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} />
      <CountedSince scope={scope} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <SumCards sums={total} currency={scope.currency} />
        <StatCard label={t("Clicks")} value={count(activity.clicks)} />
        <StatCard label={t("Directs sent")} value={count(activity.directs)} />
        <StatCard label={t("Comments")} value={count(activity.comments)} />
        <StatCard label={t("Views")} value={count(activity.views)} />
      </div>
      <OtherCurrencies scope={scope} />
      <ContentTable rows={rankContents(rows, total.customers).rows} currency={scope.currency} />
    </div>
  );
}
