"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/provider";
import { formatCount, formatMoney, formatPercent, formatRatio } from "@/lib/revenue/format";
import type { RankedRow } from "@/lib/revenue/ranking";
import { FIELD } from "./controls";
import { searchable, SortableTable, type Column } from "./sortable-table";

const BADGE = "whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium text-foreground";

export function ContentTitle({ content }: Pick<RankedRow, "content">) {
  const { t } = useI18n();
  if (!content) return <span className="font-medium">{t("No origin")}</span>;
  const { title, permalink, thumbnailUrl } = content;
  return (
    <span className="flex min-w-0 items-center gap-3">
      {thumbnailUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={thumbnailUrl}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          // The address Instagram gives for a cover stops working after a while.
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
          className="h-10 w-10 shrink-0 rounded object-cover"
        />
      )}
      {permalink ? (
        <a
          href={permalink}
          target="_blank"
          rel="noopener noreferrer"
          title={title}
          className="truncate font-medium hover:underline"
        >
          {title}
        </a>
      ) : (
        <span title={title} className="truncate font-medium">
          {title}
        </span>
      )}
    </span>
  );
}

type ContentTableProps = {
  rows: RankedRow[];
  currency: string;
  /** Only ads in the rows: what they cost takes the place of the comments. */
  isAds: boolean;
};

export function ContentTable({ rows, currency, isAds }: ContentTableProps) {
  const { t, label, locale } = useI18n();
  const [search, setSearch] = useState("");
  const titleOf = ({ content }: RankedRow) => content?.title ?? t("No origin");
  const sourceOf = ({ content }: RankedRow) =>
    content && [label(content.source), content.channel && label(content.channel)].filter(Boolean).join(" · ");
  const found = rows
    .filter((row) => searchable(titleOf(row)).includes(searchable(search)))
    // Among the ones that made the same, the one that spent the most comes first.
    .sort((a, b) => (b.spendCents ?? 0) - (a.spendCents ?? 0));

  type NumberKey = { [K in keyof RankedRow]: RankedRow[K] extends number | null ? K : never }[keyof RankedRow];
  const number = (
    key: NumberKey,
    columnLabel: string,
    format: (value: number | null) => string = (value) => formatCount(value, locale)
  ): Column<RankedRow> => ({
    key,
    label: columnLabel,
    value: (row) => row[key],
    show: (row) => format(row[key]),
  });
  const money = (value: number | null) => formatMoney(value, currency, locale);

  const columns: Column<RankedRow>[] = [
    {
      key: "title",
      label: t("Content"),
      isText: true,
      value: titleOf,
      show: (row) => (
        <div className="w-40 space-y-1 sm:w-56">
          <ContentTitle content={row.content} />
          {(row.isTop || row.isGem) && (
            <p className="flex flex-wrap gap-1">
              {row.isTop && <span className={`${BADGE} border-success/40 bg-success/10`}>{t("Top earner")}</span>}
              {row.isGem && <span className={`${BADGE} border-accent/40 bg-accent/10`}>{t("Hidden gem")}</span>}
            </p>
          )}
        </div>
      ),
    },
    ...(isAds
      ? []
      : [
          {
            key: "source",
            label: t("Source"),
            isText: true,
            value: sourceOf,
            show: (row: RankedRow) => <span className="text-muted">{sourceOf(row) ?? "—"}</span>,
          },
        ]),
    number("revenueCents", t("Revenue"), money),
    number("share", t("% of total"), (value) => formatPercent(value, locale)),
    ...(isAds
      ? [
          number("spendCents", t("Spend"), money),
          number("leadCostCents", t("Cost per signup"), money),
          number("customerCostCents", t("Cost per customer"), money),
          number("returnRatio", t("Return"), (value) => formatRatio(value, locale)),
        ]
      : []),
    number("rpmCents", t("RPM"), money),
    number("views", isAds ? t("Impressions") : t("Views")),
    ...(isAds ? [] : [number("comments", t("Comments"))]),
    number("directs", t("Directs sent")),
    number("clicks", t("Clicks")),
    number("leads", t("Signups")),
    number("calls", t("Meetings")),
    number("customers", t("Customers")),
  ];

  return (
    <section className="panel space-y-4 rounded p-4 sm:p-6">
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={t("Search by title")}
        aria-label={t("Search by title")}
        className={`${FIELD} w-full sm:w-72`}
      />
      <SortableTable
        columns={columns}
        rows={found}
        rowKey={({ content }) => content?.id ?? ""}
        initialSort="revenueCents"
        empty={search ? t("No content has this title.") : t("Nothing happened in this period.")}
      />
      <ul className="space-y-1 text-xs text-muted">
        {isAds ? (
          <>
            <li>{t("Cost is the spend divided by the signups or by the customers. Return is the revenue divided by the spend.")}</li>
            <li>{t("RPM is the revenue for every 1,000 impressions.")}</li>
          </>
        ) : (
          <>
            <li>{t("The views of a post count only what it reached on its own. The ones of an ad are the impressions that Meta tells.")}</li>
            <li>{t("RPM is the revenue for every 1,000 views.")}</li>
          </>
        )}
        <li>{t("“No origin” gathers the signups and sales that came without a post or a link, and the Directs and clicks whose post is not known.")}</li>
        <li>{t("Clicks are people on the link of a Direct. For the other contents, they are arrivals on the site.")}</li>
        <li>{t("“—” means nobody measured it yet, which is not the same as zero.")}</li>
      </ul>
    </section>
  );
}
