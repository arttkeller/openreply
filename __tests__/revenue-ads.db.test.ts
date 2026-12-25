/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  context: { workspaceId: "workspace", role: "OWNER" },
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: (role: string) => role !== "MEMBER",
  getCurrentWorkspaceContext: async () => state.context,
}));

import { GET as snapshot } from "@/app/api/cron/snapshot-content/route";
import { GET, PATCH } from "@/app/api/revenue/funnels/route";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { findOrCreateContent } from "@/lib/revenue/content";
import { reportContents } from "@/lib/revenue/report";

const TOKEN = "EAA-only-for-this-test";
const IG = "17841460000000000";
const LINK = "https://shop.example/?utm_source=instagram&utm_medium=anuncio&utm_content=";

type Day = { ad: string; date: string; spend: string; impressions?: string; clicks?: string; currency?: string };
/** A row of the insights, shaped like the ones Meta sent on 2026-12-25. */
const day = ({ ad, date, spend, impressions = "1000", clicks = "10", currency = "BRL" }: Day) => ({
  ad_id: ad, date_start: date, date_stop: date, account_currency: currency, spend, impressions, inline_link_clicks: clicks,
});
type AdFields = { id: string; name?: string; link?: string | null; tags?: string; post?: string; instagram?: string; spec?: object; more?: object };
const ad = ({ id, name = id, link = LINK + name, tags, post, instagram = IG, spec, more }: AdFields) => ({
  id,
  name,
  creative: {
    id: `creative-${id}`,
    effective_instagram_media_id: post,
    instagram_permalink_url: `https://www.instagram.com/p/${id}/`,
    url_tags: tags,
    ...more,
    object_story_spec: spec ?? {
      page_id: "1",
      instagram_user_id: instagram,
      video_data: { message: "Text of the ad", call_to_action: { type: "LEARN_MORE", ...(link ? { value: { link } } : {}) } },
    },
  },
});

describe.skipIf(!databaseUrl)("spend of the Meta ads on a real Postgres", () => {
  let drop: () => Promise<void>;
  let days: ReturnType<typeof day>[];
  let ads: ReturnType<typeof ad>[];
  let refusal: object | null;
  let asked: { url: URL; authorization: string | null }[];

  async function run(at = "2026-12-25T05:00:00Z") {
    vi.setSystemTime(at);
    const response = await snapshot(
      new NextRequest("http://localhost/api/cron/snapshot-content", { headers: { authorization: "Bearer cron" } })
    );
    return (await response.json()).data;
  }
  async function call(handler: typeof PATCH, method: string, body?: object) {
    const response = await handler(
      new Request("https://open.example/api/revenue/funnels", {
        method,
        headers: { "content-type": "application/json", origin: "https://open.example" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    );
    return { status: response.status, body: await response.json() };
  }
  const connect = (accountId = "act_1170") => call(PATCH, "PATCH", { id: "shop", ads: { accountId, token: TOKEN } });
  const stored = () => state.db.funnel.findUniqueOrThrow({ where: { id: "shop" } });
  /** `[key, day, cents, impressions, clicks]` of everything recorded. */
  async function recorded() {
    const rows = await state.db.adMetric.findMany({
      include: { content: true },
      orderBy: [{ content: { key: "asc" } }, { date: "asc" }, { adId: "asc" }],
    });
    return rows.map(({ content, date, spendCents, impressions, clicks }) => [
      content.key, date.toISOString().slice(0, 10), spendCents, impressions, clicks,
    ]);
  }
  const spendOf = async (key: string) =>
    (await recorded()).filter(([name]) => name === key).reduce((sum, [, , cents]) => sum + Number(cents), 0);

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    vi.stubEnv("CRON_SECRET", "cron");
    vi.stubEnv("NEXTAUTH_URL", "https://open.example");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname !== "graph.facebook.com") return Response.json({ data: [], nextCursor: null });
      asked.push({ url, authorization: new Headers(init?.headers).get("authorization") });
      if (refusal) return Response.json({ error: refusal }, { status: 400 });
      const all: unknown[] = url.pathname.endsWith("/insights") ? days : ads;
      // Two rows in each page, and an address for the next one that has the token.
      const start = Number(url.searchParams.get("after") ?? 0);
      return Response.json({
        data: all.slice(start, start + 2),
        paging: {
          cursors: { before: String(start), after: String(start + 2) },
          ...(start + 2 < all.length ? { next: `https://graph.facebook.com/x?access_token=${TOKEN}` } : {}),
        },
      });
    });
    const database = await createTestDatabase("ads");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
    await state.db.connectConnection.create({ data: { workspaceId: "workspace", apiKey: encryptToken("key") } });
    await state.db.instagramAccount.create({
      data: { id: "account", workspaceId: "workspace", instagramId: IG, username: "shop", provider: "CONNECT", connectAccountId: "c", accessToken: "" },
    });
  });
  beforeEach(async () => {
    vi.setSystemTime("2026-12-25T13:00:00Z");
    state.context.role = "OWNER";
    [days, ads, asked, refusal] = [[], [], [], null];
    await state.db.funnel.deleteMany();
    await state.db.operationalEvent.deleteMany();
    await state.db.funnel.create({
      data: {
        id: "shop", workspaceId: "workspace", name: "Shop", siteUrl: "https://shop.example", siteSecret: "x",
        instagramAccountId: "account", adsAccountId: "1170", adsToken: encryptToken(TOKEN),
      },
    });
  });
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await drop();
  });

  describe("daily reading", () => {
    it("records what each ad spent on each day, over every page", async () => {
      ads = [ad({ id: "1", name: "ad-relogio" }), ad({ id: "2", name: "vd-ec-40" }), ad({ id: "3", name: "ad-quieto" })];
      days = [
        day({ ad: "1", date: "2026-12-23", spend: "9.07", impressions: "1402", clicks: "24" }),
        day({ ad: "1", date: "2026-12-24", spend: "16.26" }),
        day({ ad: "2", date: "2026-12-24", spend: "0.1", impressions: "3", clicks: "0" }),
      ];
      expect(await run()).toMatchObject({ ads: 2, failures: [] });
      expect(await recorded()).toEqual([
        ["ad-relogio", "2026-12-23", 907, 1402, 24],
        ["ad-relogio", "2026-12-24", 1626, 1000, 10],
        ["vd-ec-40", "2026-12-24", 10, 3, 0],
      ]);
      // An ad that never ran does not fill the list.
      expect(await state.db.content.findMany({ orderBy: { key: "asc" } })).toMatchObject([
        { source: "META_ADS", channel: null, key: "ad-relogio", title: "ad-relogio", permalink: "https://www.instagram.com/p/1/" },
        { source: "META_ADS", key: "vd-ec-40" },
      ]);
      expect((await stored()).lastAdsReadAt).toEqual(new Date("2026-12-25T05:00:00Z"));
    });

    it("asks for the 28 days that Meta still corrects, and keeps the token out of the address", async () => {
      ads = ["1", "2", "3"].map((id) => ad({ id }));
      await run();
      const [insights] = asked.filter(({ url }) => url.pathname.endsWith("/act_1170/insights"));
      expect(JSON.parse(insights.url.searchParams.get("time_range")!)).toEqual({ since: "2026-11-27", until: "2026-12-24" });
      expect(insights.url.searchParams.get("level")).toBe("ad");
      expect(insights.url.searchParams.get("time_increment")).toBe("1");
      expect(asked).toHaveLength(3);
      for (const { url, authorization } of asked) {
        expect(authorization).toBe(`Bearer ${TOKEN}`);
        expect(url.href).not.toContain(TOKEN);
      }
    });

    it("takes the corrected number, and keeps the days that Meta no longer sends", async () => {
      ads = [ad({ id: "1", name: "ad-relogio" })];
      days = [day({ ad: "1", date: "2026-12-23", spend: "9.07" }), day({ ad: "1", date: "2026-12-24", spend: "16.26" })];
      await run();
      days = [day({ ad: "1", date: "2026-12-24", spend: "15.90", impressions: "990", clicks: "9" })];
      await run("2026-12-26T05:00:00Z");
      expect(await recorded()).toEqual([
        ["ad-relogio", "2026-12-23", 907, 1000, 10],
        ["ad-relogio", "2026-12-24", 1590, 990, 9],
      ]);
    });

    it("follows the mark of the link, and adds up the ads that share it", async () => {
      ads = [
        ad({ id: "1", name: "ad-relogio" }),
        ad({ id: "2", name: "ad-relogio – Copy", link: `${LINK}ad-relogio` }),
        // Meta fills these in only when it shows the ad.
        ad({ id: "3", name: "Natal 1", link: `${LINK}{{ad.name}}` }),
        ad({ id: "4", name: "By number", link: `${LINK}n-{{ad.id}}` }),
        ad({ id: "5", name: "By campaign", link: `${LINK}{{campaign.name}}` }),
        ad({ id: "6", name: "Video 3", link: "https://shop.example/planos", tags: "utm_medium=anuncio&utm_content=pascoa" }),
        ad({ id: "7", name: "Natal 2", link: "https://shop.example/planos" }),
        ad({ id: "8", name: "🎁", link: "https://shop.example/" }),
      ];
      days = ads.map(({ id }) => day({ ad: id, date: "2026-12-24", spend: "1.10" }));
      await run();
      expect((await recorded()).map(([key]) => key)).toEqual([
        "ad-8", "ad-relogio", "ad-relogio", "by-campaign", "n-4", "natal-1", "natal-2", "pascoa",
      ]);
    });

    it("counts a day once when the ad gets another name", async () => {
      ads = [ad({ id: "1", name: "Natal", link: "https://shop.example/" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "10" })];
      await run();
      ads = [ad({ id: "1", name: "Natal B", link: "https://shop.example/" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "11" }), day({ ad: "1", date: "2026-12-25", spend: "5" })];
      await run("2026-12-26T05:00:00Z");
      expect(await recorded()).toEqual([
        ["natal", "2026-12-24", 1100, 1000, 10],
        ["natal-b", "2026-12-25", 500, 1000, 10],
      ]);
    });

    it("keeps what a deleted ad spent when another one has the same mark", async () => {
      ads = [ad({ id: "1", name: "ad-relogio" }), ad({ id: "2", name: "copy", link: `${LINK}ad-relogio` })];
      days = ads.map(({ id }) => day({ ad: id, date: "2026-12-24", spend: "10" }));
      await run();
      ads.pop();
      days.pop();
      await run("2026-12-26T05:00:00Z");
      expect(await spendOf("ad-relogio")).toBe(2000);
    });

    it("knows an ad by its number, which Meta writes in a link without a mark", async () => {
      const bio = { source: "INSTAGRAM" as const, channel: "bio", key: "120252730672800638" };
      const { id: early } = await findOrCreateContent("shop", bio);
      await state.db.visit.create({ data: { id: "early", funnelId: "shop", date: new Date("2026-12-24"), path: "/", source: "INSTAGRAM", contentId: early } });
      ads = [ad({ id: bio.key, name: "ad-relogio" })];
      days = [day({ ad: bio.key, date: "2026-12-24", spend: "10" })];
      await run();
      const [content, ...others] = await state.db.content.findMany();
      expect(others).toEqual([]);
      expect(content).toMatchObject({ source: "META_ADS", key: "ad-relogio" });
      expect(await state.db.visit.findUnique({ where: { id: "early" } })).toMatchObject({ source: "META_ADS", contentId: content.id });
      expect(await findOrCreateContent("shop", bio)).toEqual({ id: content.id, source: "META_ADS" });
    });

    it("leaves out the ads of another business in the same ad account", async () => {
      ads = [
        ad({ id: "1", name: "ours-by-link", instagram: "999" }),
        ad({ id: "2", name: "ours-by-profile", link: null }),
        // An ad with many videos keeps its link apart, and one made from a post
        // of the profile only tells the profile.
        ad({ id: "5", name: "many-videos", spec: { page_id: "1" }, more: { asset_feed_spec: { link_urls: [{ website_url: `${LINK}ours-by-feed` }] } } }),
        ad({ id: "6", name: "ours-by-post", spec: {}, more: { object_story_spec: undefined, instagram_user_id: IG } }),
        ad({ id: "3", name: "theirs", instagram: "999", link: "https://other.example/?utm_content=ad-relogio" }),
        ad({ id: "4", name: "looks-like-ours", instagram: "999", link: "https://shop.example.evil.test/" }),
      ];
      days = [...ads.map(({ id }) => id), "deleted"].map((id) => day({ ad: id, date: "2026-12-24", spend: "1" }));
      expect(await run()).toMatchObject({ ads: 4 });
      expect((await recorded()).map(([key]) => key)).toEqual(["ours-by-feed", "ours-by-link", "ours-by-post", "ours-by-profile"]);
    });

    it("counts in the smallest unit of a currency without cents", async () => {
      await state.db.funnel.updateMany({ data: { currency: "JPY" } });
      ads = [ad({ id: "1" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "1200", currency: "JPY" })];
      await run();
      expect(await recorded()).toEqual([["1", "2026-12-24", 1200, 1000, 10]]);
    });

    it("does not ask without a token", async () => {
      await state.db.funnel.updateMany({ data: { adsToken: null } });
      expect(await run()).toEqual({ posts: 0, ads: 0, failures: [] });
      expect(asked).toEqual([]);
    });
  });

  describe("who comments on an ad", () => {
    const post = { source: "INSTAGRAM" as const, channel: "dm", key: "ig-18139" };
    beforeEach(() => {
      ads = [ad({ id: "1", name: "ad-relogio", post: "18139" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "10" })];
    });

    it("counts for the ad, also what came before the first reading", async () => {
      const { id: copy } = await findOrCreateContent("shop", post);
      const origins = { firstSource: "INSTAGRAM" as const, firstContentId: copy, lastSource: "INSTAGRAM" as const, lastContentId: copy };
      await state.db.contact.create({ data: { id: "maria", funnelId: "shop", externalId: "usr-1", ...origins } });
      await state.db.conversion.create({
        data: { id: "sale", funnelId: "shop", type: "PURCHASE", provider: "stripe", externalId: "in_1", amountCents: 3000, currency: "BRL", occurredAt: new Date("2026-12-24T15:00:00Z"), ...origins },
      });
      await state.db.visit.create({ data: { id: "arrival", funnelId: "shop", date: new Date("2026-12-24"), path: "/", source: "INSTAGRAM", contentId: copy } });
      await run();

      const [content, ...others] = await state.db.content.findMany();
      expect(others).toEqual([]);
      expect(content).toMatchObject({ source: "META_ADS", key: "ad-relogio", externalIds: ["18139"] });
      const moved = { firstSource: "META_ADS", firstContentId: content.id, lastSource: "META_ADS", lastContentId: content.id };
      expect(await state.db.contact.findUnique({ where: { id: "maria" } })).toMatchObject(moved);
      expect(await state.db.conversion.findUnique({ where: { id: "sale" } })).toMatchObject(moved);
      expect(await state.db.visit.findUnique({ where: { id: "arrival" } })).toMatchObject({ source: "META_ADS", contentId: content.id });
      // The next sale already finds the ad.
      expect(await findOrCreateContent("shop", post)).toEqual({ id: content.id, source: "META_ADS" });

      const scope = { funnelId: "shop", currency: "BRL", accountId: "account", from: "2026-12-24", to: "2026-12-24", touch: "last" as const };
      expect(await reportContents(scope)).toMatchObject([
        { content: { title: "ad-relogio" }, revenueCents: 3000, spendCents: 1000, customers: 1, views: 1000, clicks: 1 },
      ]);
    });

    it("counts for one ad only when two of them use the same post", async () => {
      ads.push(ad({ id: "2", name: "ad-copia", post: "18139" }));
      days.push(day({ ad: "2", date: "2026-12-24", spend: "1" }));
      await run();
      await run("2026-12-26T05:00:00Z");
      expect(await state.db.content.findMany({ orderBy: { key: "asc" } })).toMatchObject([
        { key: "ad-copia", externalIds: [] },
        { key: "ad-relogio", externalIds: ["18139"] },
      ]);
    });

    it("leaves a post of the profile alone when an ad uses it", async () => {
      const { id } = await findOrCreateContent("shop", post);
      await state.db.content.update({ where: { id }, data: { publishedAt: new Date("2026-12-20"), title: "My post" } });
      await run();
      // Meta sends no text or video with an ad made from a post that exists.
      ads = [ad({ id: "1", name: "ad-relogio", post: "18140", spec: { page_id: "1", instagram_user_id: IG } })];
      await run("2026-12-26T05:00:00Z");
      expect(await state.db.content.findMany({ orderBy: { key: "asc" } })).toMatchObject([
        { key: "ad-relogio", externalIds: [] },
        { key: "ig-18139", title: "My post", externalIds: ["18139"] },
      ]);
    });
  });

  describe("a refusal", () => {
    it("shows up in the diagnostics, without a word about the Instagram account", async () => {
      refusal = { message: "Error validating access token", type: "OAuthException", code: 190 };
      const { ads: read, failures } = await run();
      expect(read).toBe(0);
      expect(failures).toMatchObject([{ username: "Shop", reason: expect.stringContaining("Error validating access token") }]);
      const events = await state.db.operationalEvent.findMany();
      expect(events).toMatchObject([{ source: "SYSTEM", level: "WARNING", workspaceId: "workspace", message: "Could not read the spend of the Meta ads" }]);
      expect(JSON.stringify(events)).not.toContain(TOKEN);
      expect((await stored()).lastAdsReadAt).toBeNull();
    });

    it("writes nothing when the account spends in another currency", async () => {
      ads = [ad({ id: "1" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "1", currency: "USD" })];
      expect((await run()).failures).toHaveLength(1);
      expect(await recorded()).toEqual([]);
    });
  });

  describe("settings", () => {
    beforeEach(() => state.db.funnel.updateMany({ data: { adsAccountId: null, adsToken: null } }));

    it("reads the spend at once, and keeps the token encrypted", async () => {
      ads = [ad({ id: "1", name: "ad-relogio" })];
      days = [day({ ad: "1", date: "2026-12-24", spend: "16.26" })];
      expect(await connect()).toEqual({ status: 200, body: { success: true, data: { id: "shop" } } });
      expect(await recorded()).toEqual([["ad-relogio", "2026-12-24", 1626, 1000, 10]]);

      const funnel = await stored();
      expect(funnel.adsAccountId).toBe("1170");
      expect(funnel.adsToken).not.toContain(TOKEN);
      expect(decryptToken(funnel.adsToken!)).toBe(TOKEN);
      const { body } = await call(GET, "GET");
      expect(body.data).toMatchObject([{ adsAccountId: "1170", hasAdsToken: true, lastAdsReadAt: "2026-12-25T13:00:00.000Z" }]);
      expect(body.data[0]).not.toHaveProperty("adsToken");
    });

    it("saves nothing that Meta refuses, and says why", async () => {
      refusal = { message: "Ad account owner has NOT grant ads_read permission", type: "OAuthException", code: 200 };
      const { status, body } = await connect();
      expect(status).toBe(502);
      expect(body.error).toContain("ads_read");
      expect(await stored()).toMatchObject({ adsAccountId: null, adsToken: null });
    });

    it("saves nothing from an account in another currency", async () => {
      days = [day({ ad: "1", date: "2026-12-24", spend: "1", currency: "USD" })];
      expect((await connect()).status).toBe(502);
      expect((await stored()).adsToken).toBeNull();
    });

    it("refuses an account that is not a number, a member and the business of someone else", async () => {
      expect((await connect("act_1/../me")).status).toBe(400);
      state.context.role = "MEMBER";
      expect((await connect()).status).toBe(403);
      state.context.role = "OWNER";
      expect((await call(PATCH, "PATCH", { id: "ghost", ads: { accountId: "1170", token: TOKEN } })).status).toBe(404);
      expect(asked).toEqual([]);
    });
  });
});
