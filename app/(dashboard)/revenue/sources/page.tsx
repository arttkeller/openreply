import { getI18n } from "@/lib/i18n/server";
import { countDirectArrivals } from "@/lib/revenue/arrivals";
import { daysIn, periodBefore } from "@/lib/revenue/period";
import { rankContents } from "@/lib/revenue/ranking";
import { reportContents, sumConversions } from "@/lib/revenue/report";
import { groupRows, type Group } from "@/lib/revenue/sources";
import { readView, type Query } from "@/lib/revenue/view";
import { AdCosts, ADS } from "../ads";
import { ContentTable } from "../content-table";
import { ALL_SOURCES, RevenueHeader, SourceTabs } from "../controls";
import { CountedSince } from "../counted-since";
import { NoFunnel } from "../no-funnel";
import { OtherCurrencies } from "../other-currencies";
import { SourceCard } from "./source-card";

const INSTAGRAM = "INSTAGRAM";

export default async function SourcesPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header, query } = view;
  const [{ t, label }, bySource, byChannel, earlier, rows, [total], directArrivals] = await Promise.all([
    getI18n(),
    sumConversions(scope, "source"),
    sumConversions(scope, "channel"),
    sumConversions({ ...scope, ...periodBefore(scope) }, "source"),
    reportContents(scope),
    sumConversions(scope, "total"),
    countDirectArrivals(scope),
  ]);
  const sources = groupRows("source", rows, bySource, directArrivals);
  const chosen = sources.find(({ key }) => key === query.source);
  const tab = chosen?.key ?? ALL_SOURCES;
  const contents = rankContents(rows, total.customers).rows.filter(({ content }) => content?.source === tab);
  const shared = { total: total.revenueCents, currency: scope.currency, days: daysIn(scope) };

  return (
    <div className="space-y-6">
      <RevenueHeader {...header} />
      <CountedSince scope={scope} />
      {sources.length === 0 ? (
        <p className="panel rounded p-8 text-center text-sm text-muted">{t("Nothing happened in this period.")}</p>
      ) : (
        <SourceTabs sources={sources.map(({ key }) => key)} value={tab} />
      )}
      <OtherCurrencies scope={scope} />
      <div className={`grid gap-4 ${chosen ? "" : "lg:grid-cols-2"}`}>
        {(chosen ? [chosen] : sources).map(({ key, ...group }) => (
          <SourceCard
            key={key}
            title={label(key)}
            isAds={key === ADS}
            before={earlier.find((source) => source.key === key)?.revenueCents}
            {...group}
            {...shared}
          >
            {key === ADS && <AdCosts scope={scope} {...group} />}
          </SourceCard>
        ))}
      </div>
      {tab === INSTAGRAM && <InstagramPlaces groups={groupRows("channel", rows, byChannel)} {...shared} />}
      {contents.length > 0 && <ContentTable rows={contents} currency={scope.currency} isAds={tab === ADS} />}
      <p className="text-xs text-muted">
        {t("Another tool can show other numbers for the same sale: each one picks the visit that gets the credit in its own way.")}
      </p>
    </div>
  );
}

type InstagramPlacesProps = { groups: Group[]; total: number; currency: string; days: number };

/** Direct, bio and the other places of the links on Instagram. */
async function InstagramPlaces({ groups, ...shared }: InstagramPlacesProps) {
  const { t, label } = await getI18n();
  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold">{t("Where on Instagram")}</h2>
      <div className="grid gap-4 lg:grid-cols-2">
        {groups
          .map(({ key, ...group }) => ({ ...group, place: key.split(":") }))
          .filter(({ place: [source] }) => source === INSTAGRAM)
          .map(({ place: [, channel], ...group }) => (
            <SourceCard key={channel} title={channel ? label(channel) : t("Other")} {...group} {...shared} />
          ))}
      </div>
    </section>
  );
}
