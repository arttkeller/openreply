import { addActivity, NO_SUMS, type Activity, type ContentRow, type Sums } from "@/lib/revenue/report";

export type Group = { key: string; sums: Sums; activity: Activity };

/** Directs and clicks whose post is not known came from an Instagram Direct. */
const placeOf = ({ content }: ContentRow) => content ?? { source: "INSTAGRAM", channel: "dm" };
const KEY_OF = {
  source: (row: ContentRow): string => placeOf(row).source,
  channel: (row: ContentRow) => `${placeOf(row).source}:${placeOf(row).channel ?? ""}`,
};

/** One group for each source or channel with something in the period, the one
 * with most revenue first. `sums` comes from sumConversions, by the same key. */
export function groupRows(
  by: keyof typeof KEY_OF,
  rows: ContentRow[],
  sums: (Sums & { key: string | null })[]
): Group[] {
  const keyOf = KEY_OF[by];
  const active = rows.filter((row) => row.views || row.comments || row.directs || row.clicks);
  const known = new Map(sums.map(({ key, ...sum }) => [String(key), sum]));
  const calls = rows.some((row) => row.calls !== null) ? 0 : null;
  return [...new Set([...known.keys(), ...active.map(keyOf)])]
    .map((key) => ({
      key,
      sums: known.get(key) ?? { ...NO_SUMS, calls },
      activity: addActivity(rows.filter((row) => keyOf(row) === key)),
    }))
    .sort((a, b) => b.sums.revenueCents - a.sums.revenueCents || b.sums.leads - a.sums.leads);
}
