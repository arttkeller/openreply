import Link from "next/link";
import type { ReactNode } from "react";
import StatCard from "@/components/stat-card";
import { prisma } from "@/lib/db/client";
import { getI18n } from "@/lib/i18n/server";
import { countArrivals, countedSince, reportArrivals } from "@/lib/revenue/arrivals";
import { formatCount, formatPercent } from "@/lib/revenue/format";
import type { Scope } from "@/lib/revenue/report";
import { readView, type Query } from "@/lib/revenue/view";
import { ContentTitle } from "../content-table";
import { RevenueHeader } from "../controls";
import { CountedSince } from "../counted-since";
import { DayChart } from "../day-chart";
import { NoFunnel } from "../no-funnel";

const LONGEST_LIST = 50;

export default async function TrafficPage({ searchParams }: { searchParams: Query }) {
  const view = await readView(searchParams);
  if (!view) return <NoFunnel />;
  const { scope, header } = view;
  return (
    <div className="space-y-6">
      <RevenueHeader {...header} touch={null} />
      <CountedSince scope={scope} />
      {(await countedSince(scope)) ? <Arrivals scope={scope} /> : <NotCounted />}
    </div>
  );
}

async function NotCounted() {
  const { t } = await getI18n();
  return (
    <div className="panel rounded p-8 text-center text-sm">
      <p>{t("Nobody counted the arrivals of this period. The script for the site is in Settings, in the business.")}</p>
      <Link href="/settings" className="mt-4 inline-block text-accent hover:underline">
        {t("Settings")}
      </Link>
    </div>
  );
}

async function Arrivals({ scope }: { scope: Scope }) {
  const [{ t, label, locale }, days, sources, contents, pages, sites] = await Promise.all([
    getI18n(),
    reportArrivals(scope),
    countArrivals(scope, "source"),
    countArrivals(scope, "content", LONGEST_LIST),
    countArrivals(scope, "page", LONGEST_LIST),
    countArrivals(scope, "site", LONGEST_LIST),
  ]);
  const known = await prisma.content.findMany({
    where: { id: { in: contents.flatMap(({ key }) => key ?? []) } },
    select: { id: true, source: true, channel: true, title: true, thumbnailUrl: true, permalink: true },
  });
  const contentOf = new Map<string | null, (typeof known)[number]>(known.map((content) => [content.id, content]));
  const total = sources.reduce((sum, { count }) => sum + count, 0);
  const direct = sources.find(({ key }) => key === "DIRECT")?.count ?? 0;
  const lists: Omit<ArrivalListProps, "total">[] = [
    { name: t("Source"), rows: sources, show: (key) => label(String(key)) },
    { name: t("Content"), rows: contents, show: (key) => <ContentTitle content={contentOf.get(key) ?? null} /> },
    { name: t("Page"), rows: pages, show: (key) => key },
    { name: t("Site it came from"), rows: sites, show: (key) => key ?? t("Not informed") },
  ];

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        <StatCard label={t("Arrivals")} value={formatCount(total, locale)} />
        <StatCard
          label={t("Arrivals with a known origin")}
          value={formatPercent(total > 0 ? (total - direct) / total : null, locale)}
        />
      </div>
      <DayChart metrics={["arrivals"]} days={days} currency={scope.currency} />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {lists.map((list) => (
          <ArrivalList key={list.name} {...list} total={total} />
        ))}
      </div>
      <ul className="space-y-1 text-xs text-muted">
        <li>{t("An arrival is someone who opens the site from outside it. Reloading, going back and changing the page do not count.")}</li>
        <li>{t("Another counter can show other numbers, because each one leaves robots out in its own way.")}</li>
      </ul>
    </>
  );
}

type ArrivalListProps = {
  name: string;
  rows: { key: string | null; count: number }[];
  show: (key: string | null) => ReactNode;
  total: number;
};

async function ArrivalList({ name, rows, show, total }: ArrivalListProps) {
  const { t, locale } = await getI18n();
  if (!rows.length) return null;
  return (
    <section className="panel rounded p-4 sm:p-6">
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-border text-xs text-muted">
            <th scope="col" className="py-2 text-left text-sm font-semibold text-foreground">{name}</th>
            <th scope="col" className="w-20 py-2 text-right font-medium">{t("Arrivals")}</th>
            <th scope="col" className="w-20 py-2 text-right font-medium">{t("% of total")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, count }) => (
            <tr key={key} className="border-b border-border last:border-0">
              <th scope="row" className="py-2 text-left font-normal break-words">{show(key)}</th>
              <td className="py-2 text-right tabular-nums">{formatCount(count, locale)}</td>
              <td className="py-2 text-right tabular-nums text-muted">{formatPercent(count / total, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === LONGEST_LIST && (
        <p className="mt-3 text-xs text-muted">{t("Only the {count} with most arrivals.", { count: LONGEST_LIST })}</p>
      )}
    </section>
  );
}
