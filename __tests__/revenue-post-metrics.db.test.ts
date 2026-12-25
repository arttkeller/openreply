/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import { GET } from "@/app/api/cron/snapshot-content/route";
import { encryptToken } from "@/lib/meta/oauth";
import { findOrCreateContent } from "@/lib/revenue/content";

type Post = { id: string; mediaType?: string; productType?: string | null; caption?: string | null; permalink?: string; timestamp?: string };
const post = ({ id, ...rest }: Post) => ({
  id,
  mediaType: "VIDEO",
  productType: "REELS",
  caption: "First line\nSecond line",
  thumbnailUrl: `https://cdn.example/${id}.jpg`,
  permalink: `https://www.instagram.com/reel/${id}/`,
  timestamp: "2026-12-20T12:00:00+0000",
  likeCount: 7,
  commentsCount: 3,
  ...rest,
});
const NUMBERS = { views: 100, reach: 80, likes: 8, comments: 4, saved: 2, shares: 0, profileVisits: null, follows: null };
const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: "Refused" } }, { status });

describe.skipIf(!databaseUrl)("daily post metrics on a real Postgres", () => {
  let drop: () => Promise<void>;
  /** What Connect answers, by account: the posts and the numbers of each one. */
  let posts: Record<string, ReturnType<typeof post>[] | Response>;
  let insights: Record<string, object | Response>;
  let asked: URL[];

  async function run(at = "2026-12-25T05:00:00Z", secret = "cron") {
    vi.setSystemTime(at);
    return GET(
      new NextRequest("http://localhost/api/cron/snapshot-content", { headers: { authorization: `Bearer ${secret}` } })
    );
  }
  const contents = () =>
    state.db.content.findMany({ include: { metrics: { orderBy: { date: "asc" } } }, orderBy: { createdAt: "asc" } });
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const events = () => state.db.operationalEvent.findMany();

  async function addAccount(id: string) {
    await state.db.instagramAccount.create({
      data: {
        id, workspaceId: "workspace", instagramId: `pro-${id}`, username: id, provider: "CONNECT",
        connectAccountId: id, accessToken: "",
      },
    });
    await state.db.funnel.create({
      data: { id: `funnel-${id}`, workspaceId: "workspace", name: id, siteUrl: "https://shop.example", siteSecret: "x", instagramAccountId: id },
    });
  }

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    vi.stubEnv("CRON_SECRET", "cron");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("fetch", async (input: URL | string) => {
      const url = new URL(String(input));
      asked.push(url);
      const id = /\/media\/([^/]+)\/insights$/.exec(url.pathname)?.[1];
      if (!id) {
        const list = posts[url.searchParams.get("accountId")!];
        return list instanceof Response ? list : Response.json({ data: list, nextCursor: null });
      }
      const answer = insights[id] ?? NUMBERS;
      return answer instanceof Response ? answer : Response.json(answer);
    });
    const database = await createTestDatabase("post_metrics");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
    await state.db.connectConnection.create({ data: { workspaceId: "workspace", apiKey: encryptToken("key") } });
  });
  beforeEach(async () => {
    posts = {};
    insights = {};
    asked = [];
    await state.db.funnel.deleteMany();
    await state.db.instagramAccount.deleteMany();
    await state.db.operationalEvent.deleteMany();
    await addAccount("shop");
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await drop();
  });

  it("refuses a call without the secret", async () => {
    expect((await run(undefined, "guess")).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("records what each post had when the day closed, photos and carousels included", async () => {
    posts.shop = [
      post({ id: "1" }),
      post({ id: "2", mediaType: "IMAGE", productType: "FEED", permalink: "https://www.instagram.com/p/2/" }),
      post({ id: "3", mediaType: "CAROUSEL_ALBUM", productType: "FEED", caption: null, permalink: "https://www.instagram.com/p/3/" }),
    ];
    expect(await (await run()).json()).toMatchObject({ data: { posts: 3, failures: [] } });

    const [reel, photo, carousel] = await contents();
    expect(reel).toMatchObject({
      source: "INSTAGRAM", channel: "dm", key: "ig-1", externalIds: ["1"], title: "First line",
      thumbnailUrl: "https://cdn.example/1.jpg", permalink: "https://www.instagram.com/reel/1/",
      publishedAt: new Date("2026-12-20T12:00:00Z"),
    });
    expect(reel.metrics).toEqual([
      { contentId: reel.id, date: new Date("2026-12-24T00:00:00Z"), views: 100, reach: 80, likes: 8, comments: 4, saved: 2, shares: 0, clicks: null, spendCents: null },
    ]);
    expect(photo.metrics[0].views).toBe(100);
    expect(carousel.metrics[0].views).toBe(100);
    expect(carousel.title).toBe("ig-3");
    const kinds = asked.slice(1).map((url) => [url.pathname.split("/").at(-2), url.searchParams.get("kind")]);
    expect(Object.fromEntries(kinds)).toEqual({ 1: "reels", 2: null, 3: null });
  });

  it.each([
    ["2026-12-25T02:59:00Z", "2026-12-23"],
    ["2026-12-25T03:00:00Z", "2026-12-24"],
  ])("closes the day in Brasilia: %s records %s", async (at, date) => {
    posts.shop = [post({ id: "1" })];
    await run(at);
    expect((await contents())[0].metrics.map((metric) => day(metric.date))).toEqual([date]);
  });

  it("keeps the first reading of a day and adds one row a day", async () => {
    posts.shop = [post({ id: "1" })];
    await run("2026-12-25T05:00:00Z");
    insights["1"] = { ...NUMBERS, views: 140 };
    await run("2026-12-25T18:00:00Z");
    insights["1"] = { ...NUMBERS, views: 190 };
    await run("2026-12-26T05:00:00Z");
    const [{ metrics }] = await contents();
    expect(metrics.map(({ date, views }) => [day(date), views])).toEqual([["2026-12-24", 100], ["2026-12-25", 190]]);
  });

  it("leaves blank what Instagram did not say, and tells the diagnostics", async () => {
    posts.shop = [post({ id: "1" }), post({ id: "2" })];
    insights["1"] = { ...NUMBERS, views: null, shares: null };
    insights["2"] = refusal(422, "meta_100");
    expect((await run()).status).toBe(200);
    const [partial, refused] = await contents();
    expect(partial.metrics[0]).toMatchObject({ views: null, reach: 80, shares: null });
    // The list of posts already brings likes and comments.
    expect(refused.metrics[0]).toMatchObject({ views: null, reach: null, saved: null, likes: 7, comments: 3 });
    expect(await events()).toMatchObject([
      { source: "SYSTEM", level: "WARNING", workspaceId: "workspace", payload: { username: "shop", posts: 1 } },
    ]);
  });

  it("goes on when one account fails, and tells the diagnostics", async () => {
    await addAccount("other");
    posts.shop = refusal(422, "meta_190");
    posts.other = [post({ id: "9" })];
    expect(await (await run()).json()).toMatchObject({ data: { posts: 1, failures: [{ username: "shop" }] } });
    expect((await contents()).map(({ funnelId }) => funnelId)).toEqual(["funnel-other"]);
    expect(await events()).toMatchObject([{ source: "TOKEN_REFRESH", level: "ERROR", payload: { username: "shop" } }]);
  });

  it("reads an old post only while it brings clicks or sales", async () => {
    const timestamp = "2026-06-01T12:00:00+0000";
    posts.shop = ["quiet", "11", "12", "13"].map((id) => post({ id, timestamp }));
    await state.db.automation.create({
      data: { id: "campaign", workspaceId: "workspace", instagramAccountId: "shop", name: "x", dmMessage: "x", keywords: [] },
    });
    await state.db.trackedLink.create({
      data: { id: "link", workspaceId: "workspace", automationId: "campaign", slug: "slug", destinationUrl: "https://shop.example" },
    });
    const click = { workspaceId: "workspace", automationId: "campaign", instagramAccountId: "shop", trackedLinkId: "link", createdAt: new Date("2026-12-20T00:00:00Z") };
    await state.db.linkClick.createMany({ data: [{ ...click, mediaId: "11" }, { ...click, mediaId: "quiet", isBot: true }] });
    const { id: sold } = await findOrCreateContent("funnel-shop", { source: "INSTAGRAM", channel: "dm", key: "ig-12" });
    const { id: before } = await findOrCreateContent("funnel-shop", { source: "INSTAGRAM", channel: "dm", key: "ig-13" });
    const sale = { funnelId: "funnel-shop", type: "PURCHASE" as const, provider: "stripe", currency: "BRL", firstSource: "DIRECT" as const, lastSource: "INSTAGRAM" as const };
    await state.db.conversion.createMany({
      data: [
        { ...sale, externalId: "in_1", lastContentId: sold, occurredAt: new Date("2026-12-20T00:00:00Z") },
        { ...sale, externalId: "in_2", lastContentId: before, occurredAt: new Date("2026-06-02T00:00:00Z") },
      ],
    });
    await run();
    const read = (await contents()).filter(({ metrics }) => metrics.length).map(({ key }) => key);
    expect(read.sort()).toEqual(["ig-11", "ig-12"]);
  });

  it("joins the two contents of a post whose id changed, without losing a sale", async () => {
    const permalink = "https://www.instagram.com/reel/same/";
    posts.shop = [post({ id: "100", permalink })];
    await run("2026-12-23T05:00:00Z");
    await run("2026-12-24T05:00:00Z");
    const [kept] = await contents();

    // The account moved to another app, and a sale named the post by its new id.
    const { id: copy } = await findOrCreateContent("funnel-shop", { source: "INSTAGRAM", channel: "dm", key: "ig-200" });
    expect(copy).not.toBe(kept.id);
    const origins = { firstSource: "INSTAGRAM" as const, firstContentId: copy, lastSource: "INSTAGRAM" as const, lastContentId: copy };
    await state.db.contact.create({ data: { id: "maria", funnelId: "funnel-shop", externalId: "usr-1", ...origins } });
    await state.db.conversion.create({
      data: { id: "sale", funnelId: "funnel-shop", type: "PURCHASE", provider: "stripe", externalId: "in_1", currency: "BRL", occurredAt: new Date(), ...origins },
    });
    await state.db.contentMetric.createMany({
      data: [
        { contentId: copy, date: new Date("2026-12-23"), views: 130, likes: 1 },
        { contentId: copy, date: new Date("2026-12-20"), views: 5 },
      ],
    });
    await state.db.visit.create({
      data: { id: "arrival", funnelId: "funnel-shop", date: new Date("2026-12-24"), path: "/", source: "INSTAGRAM", contentId: copy },
    });
    posts.shop = [post({ id: "200", permalink })];
    expect(await (await run("2026-12-25T05:00:00Z")).json()).toMatchObject({ data: { failures: [] } });

    const all = await contents();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: kept.id, key: "ig-100", externalIds: ["100", "200"] });
    expect(all[0].metrics.map(({ date, views, likes }) => [day(date), views, likes])).toEqual([
      ["2026-12-20", 5, null], ["2026-12-22", 100, 8], ["2026-12-23", 130, 8], ["2026-12-24", 100, 8],
    ]);
    const moved = { firstContentId: kept.id, lastContentId: kept.id };
    expect(await state.db.contact.findUnique({ where: { id: "maria" } })).toMatchObject(moved);
    expect(await state.db.conversion.findUnique({ where: { id: "sale" } })).toMatchObject(moved);
    expect(await state.db.visit.findUnique({ where: { id: "arrival" } })).toMatchObject({ contentId: kept.id });
    expect((await findOrCreateContent("funnel-shop", { source: "INSTAGRAM", channel: "dm", key: "ig-200" })).id).toBe(kept.id);
  });
});
