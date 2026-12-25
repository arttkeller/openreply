import { addActivity, NO_SUMS, type Activity, type ContentRow, type Sums } from "@/lib/revenue/report";

export type Group = {
  key: string;
  sums: Sums;
  activity: Activity;
  /** The clicks on the links of the Directs. The others did not come from one. */
  clicksOfDirects: number | null;
};

/** How many of the last step that was measured went on to this one. */
export function rateAfter(before: (number | null)[], count: number | null) {
  const previous = before.findLast((step) => step !== null);
  // Above 100% the two steps do not count the same people.
  return count !== null && previous && count <= previous ? count / previous : null;
}

/** Directs and clicks whose post is not known came from an Instagram Direct. */
const placeOf = ({ content }: ContentRow) => content ?? { source: "INSTAGRAM", channel: "dm" };
const KEY_OF = {
  source: (row: ContentRow): string => placeOf(row).source,
  channel: (row: ContentRow) => `${placeOf(row).source}:${placeOf(row).channel ?? ""}`,
};

/** One group for each source or channel with something in the period, the one
 * with most revenue first. `sums` comes from sumConversions, by the same key, and
 * `directArrivals` from countDirectArrivals. */
export function groupRows(
  by: keyof typeof KEY_OF,
  rows: ContentRow[],
  sums: (Sums & { key: string | null })[],
  directArrivals: number | null = null
): Group[] {
  const moved = [
    ...rows.map((row) => ({ key: KEY_OF[by](row), activity: addActivity([row]) })),
    { key: "DIRECT", activity: { views: null, comments: null, directs: null, clicks: directArrivals, spendCents: null } },
  ];
  const active = moved.filter(({ activity }) => Object.values(activity).some(Boolean));
  const known = new Map(sums.map(({ key, ...sum }) => [String(key), sum]));
  const calls = rows.some((row) => row.calls !== null) ? 0 : null;
  return [...new Set([...known.keys(), ...active.map(({ key }) => key)])]
    .map((key) => {
      const activities = moved.filter((row) => row.key === key).map(({ activity }) => activity);
      return {
        key,
        sums: known.get(key) ?? { ...NO_SUMS, calls },
        activity: addActivity(activities),
        clicksOfDirects:
          key === "META_ADS" ? null : addActivity(activities.filter(({ directs }) => directs !== null)).clicks,
      };
    })
    .sort((a, b) => b.sums.revenueCents - a.sums.revenueCents || b.sums.leads - a.sums.leads);
}
