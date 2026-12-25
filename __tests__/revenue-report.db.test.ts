/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../app/generated/prisma/client";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import {
  medianDaysToBuy,
  otherCurrencies,
  reportContents,
  reportDays,
  sumConversions,
  type Scope,
} from "@/lib/revenue/report";

import { countArrivals, countDirectArrivals, reportArrivals } from "@/lib/revenue/arrivals";

const FUNNEL = "funnel";
const SCOPE: Scope = {
  funnelId: FUNNEL,
  currency: "BRL",
  accountId: "account",
  from: "2026-12-15",
  to: "2026-12-24",
  touch: "last",
};
const NOON = "2026-12-20T15:00:00Z";

type Sale = Partial<Prisma.ConversionCreateManyInput>;
let serial = 0;
const sale = (fields: Sale): Prisma.ConversionCreateManyInput => ({
  funnelId: FUNNEL,
  type: "PURCHASE",
  provider: "stripe",
  externalId: `in_${++serial}`,
  amountCents: 1000,
  currency: "BRL",
  occurredAt: NOON,
  firstSource: "DIRECT",
  lastSource: "DIRECT",
  ...fields,
});
const from = (source: "INSTAGRAM" | "META_ADS", contentId: string) => ({
  firstSource: source,
  firstContentId: contentId,
  lastSource: source,
  lastContentId: contentId,
});
const lead = (fields: Sale = {}) => sale({ type: "LEAD", provider: "site", amountCents: 0, ...fields });

describe.skipIf(!databaseUrl)("revenue report on a real Postgres", () => {
  let drop: () => Promise<void>;

  const record = (...data: Prisma.ConversionCreateManyInput[]) => state.db.conversion.createMany({ data });
  const addContact = (id: string, fields: Partial<Prisma.ContactUncheckedCreateInput> = {}) =>
    state.db.contact.create({
      data: { id, funnelId: FUNNEL, externalId: id, firstSource: "DIRECT", lastSource: "DIRECT", ...fields },
    });
  const click = (mediaId: string | null, fields = {}) => ({
    workspaceId: "workspace", automationId: "campaign", instagramAccountId: "account",
    trackedLinkId: "link", mediaId, createdAt: NOON, ...fields,
  });
  const contentOf = async (id: string | null, scope = SCOPE) =>
    (await reportContents(scope)).find(({ content }) => (content?.id ?? null) === id);
  const total = async (scope = SCOPE) => (await sumConversions(scope, "total"))[0];

  beforeAll(async () => {
    const database = await createTestDatabase("report");
    state.db = database.db;
    drop = database.drop;
    await state.db.user.create({ data: { id: "user", email: "owner@example.com" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
    await state.db.instagramAccount.create({
      data: { id: "account", workspaceId: "workspace", instagramId: "1", username: "shop", accessToken: "" },
    });
    await state.db.automation.create({
      data: { id: "campaign", workspaceId: "workspace", instagramAccountId: "account", name: "Campaign", dmMessage: "Hi" },
    });
    await state.db.trackedLink.create({
      data: { id: "link", workspaceId: "workspace", automationId: "campaign", slug: "slug", destinationUrl: "https://shop.example" },
    });
  });
  afterAll(() => drop?.());

  beforeEach(async () => {
    await state.db.funnel.deleteMany();
    await state.db.dmLog.deleteMany();
    await state.db.linkClick.deleteMany();
    await state.db.funnel.create({
      data: { id: FUNNEL, workspaceId: "workspace", name: "Shop", siteUrl: "https://shop.example", siteSecret: "x", instagramAccountId: "account" },
    });
    await state.db.content.createMany({
      data: [
        { id: "new", source: "INSTAGRAM", channel: "dm", key: "ig-11", externalIds: ["11"], publishedAt: new Date(NOON) },
        { id: "old", source: "INSTAGRAM", channel: "dm", key: "ig-22", externalIds: ["22", "23"], publishedAt: new Date("2026-11-01T12:00:00Z") },
        { id: "bio", source: "INSTAGRAM" as const, channel: "bio", key: "instagram-bio" },
        { id: "ad", source: "META_ADS" as const, key: "ad-clock" },
      ].map((content) => ({ funnelId: FUNNEL, title: content.id, ...content })) as Prisma.ContentCreateManyInput[],
    });
  });

  it("gives the same total by source, by channel and by content, in both models", async () => {
    await addContact("buyer");
    await record(
      sale({ ...from("INSTAGRAM", "new"), contactId: "buyer" }),
      sale({ ...from("INSTAGRAM", "new"), type: "RENEWAL", contactId: "buyer", amountCents: 700 }),
      sale({ firstSource: "INSTAGRAM", firstContentId: "bio", lastSource: "META_ADS", lastContentId: "ad", amountCents: 2000 }),
      sale({ amountCents: 300 }),
      lead(from("META_ADS", "ad")),
      lead()
    );
    for (const touch of ["last", "first"] as const) {
      const scope = { ...SCOPE, touch };
      const all = await total(scope);
      expect(all).toMatchObject({ revenueCents: 4000, leads: 2, customers: 3 });
      const add = (rows: { revenueCents: number; leads: number; customers: number }[]) =>
        rows.reduce(
          (sum, row) => ({
            revenueCents: sum.revenueCents + row.revenueCents,
            leads: sum.leads + row.leads,
            customers: sum.customers + row.customers,
          }),
          { revenueCents: 0, leads: 0, customers: 0 }
        );
      const expected = { revenueCents: 4000, leads: 2, customers: 3 };
      expect(add(await sumConversions(scope, "source"))).toEqual(expected);
      expect(add(await sumConversions(scope, "channel"))).toEqual(expected);
      expect(add(await reportContents(scope))).toEqual(expected);
    }
    expect((await contentOf("ad"))?.revenueCents).toBe(2000);
    expect((await contentOf("ad", { ...SCOPE, touch: "first" }))?.revenueCents).toBe(0);
    expect((await contentOf("bio", { ...SCOPE, touch: "first" }))?.revenueCents).toBe(2000);
    expect((await contentOf(null))?.revenueCents).toBe(300);
  });

  it("leaves tests, other funnels and other currencies out of the sum", async () => {
    await record(
      sale({ amountCents: 500 }),
      sale({ amountCents: 9000, isTest: true }),
      sale({ amountCents: 1200, currency: "USD" }),
      sale({ amountCents: -200, type: "REFUND" }),
      lead({ isTest: true })
    );
    expect(await total()).toMatchObject({ revenueCents: 300, leads: 0 });
    expect(await otherCurrencies(SCOPE)).toEqual([{ currency: "USD", amountCents: 1200 }]);
    expect(await total({ ...SCOPE, funnelId: "another" })).toMatchObject({ revenueCents: 0, customers: 0 });
  });

  it("cuts the days at midnight in Brasilia", async () => {
    await record(
      sale({ occurredAt: "2026-12-15T02:59:59Z", amountCents: 1 }),
      sale({ occurredAt: "2026-12-15T03:00:00Z", amountCents: 10 }),
      sale({ occurredAt: "2026-12-25T02:59:59Z", amountCents: 100 }),
      lead({ occurredAt: "2026-12-25T02:59:59Z" }),
      sale({ occurredAt: "2026-12-25T03:00:00Z", amountCents: 1000 })
    );
    expect((await total()).revenueCents).toBe(110);
    const days = await reportDays(SCOPE);
    expect(days).toHaveLength(10);
    expect(days[0]).toEqual({ date: "2026-12-15", revenueCents: 10, leads: 0 });
    expect(days[5]).toEqual({ date: "2026-12-20", revenueCents: 0, leads: 0 });
    expect(days[9]).toEqual({ date: "2026-12-24", revenueCents: 100, leads: 1 });
  });

  it("counts a customer once, also after the contact is deleted, and never a free one", async () => {
    await addContact("buyer");
    await record(
      sale({ contactId: "buyer", ...from("INSTAGRAM", "new") }),
      sale({ contactId: "buyer", ...from("INSTAGRAM", "old") }),
      sale({ subscriptionId: "sub_1" }),
      sale({ amountCents: 0 }),
      sale({ type: "RENEWAL" })
    );
    expect((await total()).customers).toBe(2);
    expect((await contentOf("new"))?.customers).toBe(1);
  });

  it("says meetings do not exist until the first one, and 0 after it", async () => {
    await record(lead(from("INSTAGRAM", "new")));
    expect((await contentOf("new"))?.calls).toBeNull();
    await record(sale({ type: "CALL", amountCents: 0, occurredAt: "2026-01-01T12:00:00Z" }));
    expect((await contentOf("new"))?.calls).toBe(0);
  });

  it("takes the views of the period from two readings", async () => {
    const day = (date: string) => new Date(`${date}T00:00:00Z`);
    await state.db.contentMetric.createMany({
      data: [
        { contentId: "new", date: day("2026-12-20"), views: 100, comments: 3 },
        { contentId: "new", date: day("2026-12-24"), views: 250, comments: 2 },
        { contentId: "new", date: day("2026-12-25"), views: 999, comments: 9 },
        { contentId: "old", date: day("2026-12-14"), views: 1000, comments: 10 },
        { contentId: "old", date: day("2026-12-24"), views: 1300, comments: 14 },
      ],
    });
    // Published in the period: everything it has came in the period.
    expect(await contentOf("new")).toMatchObject({ views: 250, comments: 3 });
    expect(await contentOf("old")).toMatchObject({ views: 300, comments: 4 });
    // No reading before the period, so nothing tells how much came in it.
    expect(await contentOf("old", { ...SCOPE, from: "2026-12-10" })).toMatchObject({ views: null });
    // Instagram refused the views all period long, but not the comments.
    await state.db.contentMetric.update({
      where: { contentId_date: { contentId: "old", date: day("2026-12-24") } },
      data: { views: null },
    });
    expect(await contentOf("old")).toMatchObject({ views: null, comments: 4 });
  });

  it("counts Directs and clicks by post, each person once", async () => {
    const direct = (commentId: string, mediaId: string | null, fields = {}) => ({
      workspaceId: "workspace", automationId: "campaign", instagramAccountId: "account",
      commenterId: commentId, commentText: "", commentId, mediaId, status: "SENT" as const, createdAt: NOON, ...fields,
    });
    await state.db.dmLog.createMany({
      data: [
        direct("1", "22"), direct("2", "23"), direct("3", "99"), direct("4", null),
        direct("reveal:1", "22"), direct("5", "22", { status: "FAILED" }),
        direct("6", "22", { createdAt: "2026-12-01T12:00:00Z" }),
      ],
    });
    await state.db.linkClick.createMany({
      data: [
        click("22", { recipientHash: "a", ipHash: "1" }), click("23", { recipientHash: "a", ipHash: "2" }),
        click("22", { ipHash: "1" }), click("22", { ipHash: "1" }), click("22", { recipientHash: "b", isBot: true }),
        click(null, { recipientHash: "c" }),
      ],
    });
    expect(await contentOf("old")).toMatchObject({ directs: 2, clicks: 2 });
    // A post that is not in the list yet, and the ones sent without a post.
    expect(await contentOf(null)).toMatchObject({ directs: 2, clicks: 1 });
    await state.db.content.create({
      data: { id: "no-post", funnelId: FUNNEL, source: "INSTAGRAM", channel: "dm", key: "instagram-dm", title: "instagram-dm" },
    });
    expect(await contentOf("no-post")).toMatchObject({ directs: 1, clicks: 1 });
    expect(await contentOf(null)).toMatchObject({ directs: 1, clicks: 0 });
  });

  it("adds up what an ad spent and showed on each day of the period", async () => {
    const spent = (date: string, spendCents: number, impressions: number) =>
      ({ funnelId: FUNNEL, adId: "1", contentId: "ad", date: new Date(date), spendCents, impressions, clicks: 7 });
    await state.db.adMetric.createMany({
      data: [spent("2026-12-14", 900, 9000), spent("2026-12-15", 100, 1000), spent("2026-12-24", 250, 2000), spent("2026-12-25", 900, 9000)],
    });
    // Someone commented on the ad and got a Direct. The clicks of an ad are the
    // arrivals on the site, or the person would count twice.
    await state.db.content.update({ where: { id: "ad" }, data: { externalIds: ["77"] } });
    await state.db.dmLog.create({
      data: {
        workspaceId: "workspace", automationId: "campaign", instagramAccountId: "account",
        commenterId: "x", commentText: "", commentId: "x", mediaId: "77", status: "SENT", createdAt: NOON,
      },
    });
    await state.db.linkClick.create({ data: click("77", { recipientHash: "x" }) });
    await state.db.visit.create({ data: { funnelId: FUNNEL, date: new Date("2026-12-20"), path: "/", source: "META_ADS", contentId: "ad" } });
    expect(await contentOf("ad")).toMatchObject({ spendCents: 350, views: 3000, directs: 1, clicks: 1 });
    expect(await contentOf(null)).toBeUndefined();
    expect(await contentOf("ad", { ...SCOPE, from: "2026-12-16", to: "2026-12-20" })).toMatchObject({ spendCents: null, views: null });
  });

  it("does not make up Directs and clicks where they are not measured", async () => {
    await record(lead(from("META_ADS", "ad")), lead(from("INSTAGRAM", "bio")), lead(from("INSTAGRAM", "new")));
    expect(await contentOf("ad")).toMatchObject({ views: null, directs: null, clicks: null, spendCents: null, leads: 1 });
    expect(await contentOf("bio")).toMatchObject({ directs: null, clicks: null });
    expect(await contentOf("new")).toMatchObject({ views: null, directs: 0, clicks: 0 });
  });

  it("counts the arrivals on the site as the clicks of what is not a Direct", async () => {
    const arrival = (date: string, source: "INSTAGRAM" | "META_ADS" | "DIRECT", contentId?: string) =>
      ({ funnelId: FUNNEL, date: new Date(date), path: "/", source, contentId });
    await state.db.visit.createMany({
      data: [
        arrival("2026-12-15", "META_ADS", "ad"), arrival("2026-12-24", "META_ADS", "ad"), arrival("2026-12-14", "META_ADS", "ad"),
        arrival("2026-12-25", "META_ADS", "ad"), arrival("2026-12-20", "INSTAGRAM", "new"),
        arrival("2026-12-20", "DIRECT"), arrival("2026-12-21", "DIRECT"),
      ],
    });
    await record(lead(from("INSTAGRAM", "bio")));
    expect(await contentOf("ad")).toMatchObject({ clicks: 2, directs: null, leads: 0 });
    // Measured, and nobody came.
    expect(await contentOf("bio")).toMatchObject({ clicks: 0, leads: 1 });
    // The link of the Direct already counted this person.
    expect(await contentOf("new")).toMatchObject({ clicks: 0 });
    // Nobody clicked a link: it belongs to the source, not to the list of contents.
    expect(await contentOf(null)).toBeUndefined();
    expect(await countDirectArrivals(SCOPE)).toBe(2);
    expect(await countArrivals(SCOPE, "source")).toEqual([
      { key: "DIRECT", count: 2 }, { key: "META_ADS", count: 2 }, { key: "INSTAGRAM", count: 1 },
    ]);
    expect(await countArrivals(SCOPE, "source", 1)).toHaveLength(1);
    expect((await reportArrivals(SCOPE)).filter(({ arrivals }) => arrivals)).toEqual([
      { date: "2026-12-15", arrivals: 1 }, { date: "2026-12-20", arrivals: 2 }, { date: "2026-12-21", arrivals: 1 }, { date: "2026-12-24", arrivals: 1 },
    ]);
    expect(await reportArrivals(SCOPE)).toHaveLength(10);
  });

  it("counts once who came by a Direct whose link has a name of its own", async () => {
    await state.db.content.create({
      data: { id: "named", funnelId: FUNNEL, source: "INSTAGRAM", channel: "dm", key: "guide", title: "guide" },
    });
    await state.db.linkClick.create({ data: click("11", { recipientHash: "a" }) });
    await state.db.visit.create({
      data: { funnelId: FUNNEL, date: new Date("2026-12-20"), path: "/", source: "INSTAGRAM", contentId: "named" },
    });
    expect(await contentOf("new")).toMatchObject({ clicks: 1 });
    expect(await contentOf("named")).toMatchObject({ clicks: null });
  });

  it("begins the days on the first one with the script", async () => {
    await state.db.visit.create({ data: { funnelId: FUNNEL, date: new Date("2026-12-22"), path: "/", source: "DIRECT" } });
    expect(await reportArrivals(SCOPE)).toEqual([
      { date: "2026-12-22", arrivals: 1 }, { date: "2026-12-23", arrivals: 0 }, { date: "2026-12-24", arrivals: 0 },
    ]);
  });

  it("does not call zero the arrivals of a time without the script", async () => {
    await state.db.visit.create({ data: { funnelId: FUNNEL, date: new Date("2026-12-25"), path: "/", source: "DIRECT" } });
    await record(lead(from("META_ADS", "ad")));
    expect(await contentOf("ad")).toMatchObject({ clicks: null });
    expect(await countDirectArrivals(SCOPE)).toBeNull();
  });

  it("takes the median between the first touch and the first paid purchase", async () => {
    const buy = async (id: string, firstTouchAt: string | null, ...occurredAt: string[]) => {
      await addContact(id, { firstTouchAt });
      await record(...occurredAt.map((at) => sale({ contactId: id, occurredAt: at })));
    };
    expect(await medianDaysToBuy(SCOPE)).toBeNull();
    await buy("a", "2026-12-19T15:00:00Z", NOON, "2026-12-23T15:00:00Z");
    await buy("b", "2026-12-18T15:00:00Z", NOON);
    await buy("c", "2026-12-10T15:00:00Z", NOON);
    await buy("no-touch", null, NOON);
    await buy("before", "2026-01-01T15:00:00Z", "2026-12-01T15:00:00Z", NOON);
    expect(await medianDaysToBuy(SCOPE)).toBe(2);
  });
});
