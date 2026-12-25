import type { Activity, ContentRow, Sums } from "@/lib/revenue/report";

const MIN_CONTENTS = 5;
const MIN_SALES = 3;
const BEST_COUNT = 5;

/** Null without the spend, or without what to divide by. */
export type Costs = {
  leadCostCents: number | null;
  customerCostCents: number | null;
  /** How much came back for each unit spent. */
  returnRatio: number | null;
};
export type RankedRow = ContentRow & Costs & {
  /** Part of all the revenue of the period. */
  share: number | null;
  /** Revenue for every thousand views. */
  rpmCents: number | null;
  isTop: boolean;
  isGem: boolean;
};

export function costsOf({
  spendCents,
  revenueCents,
  leads,
  customers,
}: Pick<Sums, "revenueCents" | "leads" | "customers"> & Pick<Activity, "spendCents">): Costs {
  const costOf = (count: number) => (spendCents !== null && count ? spendCents / count : null);
  return {
    leadCostCents: costOf(leads),
    customerCostCents: costOf(customers),
    returnRatio: spendCents ? revenueCents / spendCents : null,
  };
}

const rpmOf = (revenueCents: number, views: number | null) =>
  views ? (revenueCents / views) * 1000 : null;
const add = <T>(rows: T[], valueOf: (row: T) => number) =>
  rows.reduce((sum, row) => sum + valueOf(row), 0);

/** Which contents make the money. With little data it lists the best ones and
 * points at none, because one sale would decide everything. */
export function rankContents(rows: ContentRow[], sales: number) {
  const contents = rows.filter(({ content }) => content);
  const isEnough =
    sales >= MIN_SALES &&
    contents.filter(({ revenueCents, views }) => revenueCents > 0 || views).length >= MIN_CONTENTS;

  const best = contents
    .filter(({ revenueCents }) => revenueCents > 0)
    .sort((a, b) => b.revenueCents - a.revenueCents);
  const earned = add(best, ({ revenueCents }) => revenueCents);
  // The smallest group with 80% of it, in whole numbers.
  let reached = 0;
  const top = new Set<ContentRow>();
  for (const row of best) {
    if (reached * 10 >= earned * 8) break;
    reached += row.revenueCents;
    top.add(row);
  }

  const seen = contents.filter(({ views }) => views);
  const views = add(seen, (row) => row.views ?? 0);
  const overall = rpmOf(add(seen, ({ revenueCents }) => revenueCents), views) ?? 0;
  const total = add(rows, ({ revenueCents }) => revenueCents);
  const ranked = new Map(
    rows.map((row): [ContentRow, RankedRow] => {
      const rpmCents = rpmOf(row.revenueCents, row.views);
      const isTop = isEnough && top.has(row);
      return [row, {
        ...row,
        ...costsOf(row),
        share: total > 0 ? row.revenueCents / total : null,
        rpmCents,
        isTop,
        isGem: isTop && rpmCents !== null && rpmCents >= overall * 3,
      }];
    })
  );
  const rankedOf = (list: ContentRow[]) => list.map((row) => ranked.get(row)!);
  const [idle = null] = isEnough
    ? rankedOf(seen)
        .filter((row) => (row.views ?? 0) * 10 >= views && (row.rpmCents ?? 0) * 3 <= overall)
        .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    : [];
  return {
    rows: rankedOf(rows),
    best: rankedOf(best.slice(0, BEST_COUNT)),
    /** How many contents bring 80% of what the contents earned. */
    topCount: top.size,
    gem: rankedOf(best).find(({ isGem }) => isGem) ?? null,
    /** The most seen content among the ones that bring almost no money. */
    idle,
    isEnough,
    /** The RPM of all the contents with views, taken together. */
    rpmCents: overall,
  };
}
