import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/revenue/format";
import { costsOf, rankContents } from "@/lib/revenue/ranking";
import type { ContentRow } from "@/lib/revenue/report";
import { daysIn, periodBefore, readPeriod } from "@/lib/revenue/period";
import { groupRows } from "@/lib/revenue/sources";

const row = (id: string | null, revenueCents: number, views: number | null = null): ContentRow => ({
  content: id
    ? { id, source: "INSTAGRAM", channel: "dm", title: id, thumbnailUrl: null, permalink: null }
    : null,
  revenueCents, views, leads: 0, calls: null, customers: 0, comments: null, directs: null, clicks: null, spendCents: null,
});
const badges = ({ rows }: ReturnType<typeof rankContents>, badge: "isTop" | "isGem") =>
  rows.filter((ranked) => ranked[badge]).map(({ content }) => content?.id);

describe("content ranking", () => {
  const rows = [
    row("big", 6000, 10_000),
    row("gem", 2000, 200),
    row("small", 1000, 5_000),
    row("tail", 1000),
    row("idle", 0, 20_000),
    row("quiet", 0, 100),
    row(null, 90_000),
  ];

  it("marks the smallest group that brings 80% of what the contents earned", () => {
    const ranking = rankContents(rows, 3);
    expect(badges(ranking, "isTop")).toEqual(["big", "gem"]);
    expect(ranking.topCount).toBe(2);
    expect(ranking.best.map(({ content }) => content?.id)).toEqual(["big", "gem", "small", "tail"]);
  });

  it("finds the gem and the views without money against the RPM of all of them", () => {
    // R$ 90,00 in 35,300 views: R$ 2,55 for every thousand.
    const ranking = rankContents(rows, 3);
    expect(badges(ranking, "isGem")).toEqual(["gem"]);
    expect(ranking.gem?.content?.id).toBe("gem");
    expect(ranking.gem?.rpmCents).toBe(10_000);
    expect(ranking.idle?.content?.id).toBe("idle");
  });

  it("gives the share of the whole, with what has no origin", () => {
    const { rows: ranked } = rankContents(rows, 3);
    expect(ranked[0].share).toBe(0.06);
    expect(ranked.at(-1)?.share).toBe(0.9);
    expect(rankContents([row("a", 0)], 0).rows[0]).toMatchObject({ share: null, rpmCents: null });
  });

  it("points at nothing with fewer than 5 contents or 3 sales", () => {
    for (const ranking of [rankContents(rows, 2), rankContents([...rows.slice(0, 4), row("empty", 0), row(null, 1)], 9)]) {
      expect(ranking).toMatchObject({ isEnough: false, gem: null, idle: null });
      expect([...badges(ranking, "isTop"), ...badges(ranking, "isGem")]).toEqual([]);
      expect(ranking.best.length).toBeGreaterThan(0);
    }
  });
});

describe("groups of the sources", () => {
  const sum = (key: string, revenueCents: number) => ({ key, revenueCents, leads: 1, calls: null, customers: 0 });
  const rows: ContentRow[] = [
    { ...row("post", 100, 50), directs: 4, clicks: 2 },
    { ...row("ad", 900), content: { ...row("ad", 0).content!, source: "META_ADS", channel: null } },
    { ...row(null, 300), directs: 3, clicks: 1 },
  ];

  it("puts what has no post in the Directs of Instagram, and its money in the source it came from", () => {
    const groups = groupRows("source", rows, [sum("DIRECT", 300), sum("META_ADS", 900)]);
    expect(groups.map(({ key }) => key)).toEqual(["META_ADS", "DIRECT", "INSTAGRAM"]);
    expect(groups[2]).toMatchObject({ sums: { revenueCents: 0 }, activity: { views: 50, directs: 7, clicks: 3 } });
    expect(groups[1].activity).toEqual({ views: null, comments: null, directs: null, clicks: null, spendCents: null });
    expect(groupRows("channel", rows, [])).toMatchObject([{ key: "INSTAGRAM:dm", activity: { directs: 7 } }]);
  });

  it("gives the arrivals without a campaign to the direct source", () => {
    const direct = (arrivals: number | null) => groupRows("source", [], [], arrivals);
    expect(direct(8)).toMatchObject([{ key: "DIRECT", activity: { clicks: 8, directs: null } }]);
    expect(direct(0)).toEqual([]);
    expect(direct(null)).toEqual([]);
  });

  it("tells the clicks that came from a Direct from the arrivals by the bio", () => {
    const bio = { ...row("bio", 0), clicks: 30, content: { ...row("bio", 0).content!, channel: "bio" } };
    const [instagram] = groupRows("source", [...rows, bio], []);
    expect(instagram).toMatchObject({ activity: { directs: 7, clicks: 33 }, clicksOfDirects: 3 });
    expect(groupRows("source", [bio], [])).toMatchObject([{ activity: { clicks: 30 }, clicksOfDirects: null }]);
  });

  it("does not take the arrivals of an ad that got comments for clicks of a Direct", () => {
    const ad = { ...rows[1], directs: 2, clicks: 40, spendCents: 500 };
    expect(groupRows("source", [ad], [])).toMatchObject([
      { key: "META_ADS", activity: { directs: 2, clicks: 40, spendCents: 500 }, clicksOfDirects: null },
    ]);
    // Money that left counts as something that happened.
    expect(groupRows("source", [{ ...rows[1], spendCents: 500 }], [])).toHaveLength(1);
  });

  it("leaves out a source where nothing happened", () => {
    expect(groupRows("source", [{ ...row("post", 0), directs: 0, clicks: 0 }], [])).toEqual([]);
  });
});

describe("costs of an ad", () => {
  const costs = (spendCents: number | null, revenueCents: number, leads: number, customers: number) =>
    costsOf({ spendCents, revenueCents, leads, customers });

  it("divides what it spent by who it brought", () => {
    expect(costs(5000, 12_000, 10, 2)).toEqual({ leadCostCents: 500, customerCostCents: 2500, returnRatio: 2.4 });
    expect(costs(5000, 0, 1, 0)).toEqual({ leadCostCents: 5000, customerCostCents: null, returnRatio: 0 });
  });

  it("says nothing without the spend, or without what to divide by", () => {
    const nothing = { leadCostCents: null, customerCostCents: null, returnRatio: null };
    expect(costs(null, 12_000, 10, 2)).toEqual(nothing);
    expect(costs(0, 12_000, 0, 0)).toEqual(nothing);
  });
});

describe("period of the address", () => {
  // 23:30 of the 24th in Brasilia.
  const now = new Date("2026-12-25T02:30:00Z");
  const read = (query: Record<string, unknown>) => readPeriod(query, now);

  it("counts today, in Brasilia, as the last day", () => {
    expect(read({})).toEqual({ days: 30, from: "2026-11-25", to: "2026-12-24" });
    expect(read({ days: "7" })).toEqual({ days: 7, from: "2026-12-18", to: "2026-12-24" });
  });

  it("takes free dates, in any order", () => {
    const period = { days: null, from: "2026-12-01", to: "2026-12-10" };
    expect(read({ from: "2026-12-01", to: "2026-12-10" })).toEqual(period);
    expect(read({ from: "2026-12-10", to: "2026-12-01" })).toEqual(period);
  });

  it("compares with the same number of days right before", () => {
    const period = { from: "2026-12-18", to: "2026-12-24" };
    expect(daysIn(period)).toBe(7);
    expect(periodBefore(period)).toEqual({ from: "2026-12-11", to: "2026-12-17" });
  });

  it("ignores what is not a date, and never opens more than two years", () => {
    for (const query of [{ from: "2026-02-31", to: "2026-12-10" }, { from: "x", to: "y" }, { from: "2026-12-01" }, { days: "400" }])
      expect(read(query).days).toBe(30);
    expect(read({ from: "0001-01-01", to: "2026-12-10" })).toEqual({ days: null, from: "2024-12-10", to: "2026-12-10" });
  });
});

describe("money", () => {
  it("follows the currency, also the ones without cents", () => {
    expect(formatMoney(123456, "BRL", "pt-BR").replace(/\s/g, " ")).toBe("R$ 1.234,56");
    expect(formatMoney(1500, "JPY", "en")).toBe("¥1,500");
    expect(formatMoney(null, "BRL", "pt-BR")).toBe("—");
  });
});
