/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  tasks: [] as Promise<unknown>[],
  hits: new Map<string, number>(),
  isRedisDown: false,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => ({
    eval: async (_script: string, _keys: number, key: string, seconds: number) => {
      if (state.isRedisDown) throw new Error("Redis is down");
      expect(key).not.toContain("203.0.113");
      expect(seconds).toBe(60);
      state.hits.set(key, (state.hits.get(key) ?? 0) + 1);
      return state.hits.get(key);
    },
  }),
}));
// `after` needs a live Next.js request; here the work it schedules just runs.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => Promise<unknown>) => void state.tasks.push(task()),
}));

import { POST } from "@/app/api/revenue/visits/[funnelId]/route";

const SITE = "https://shop.example";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Instagram 350.0";

async function visit(body: unknown = {}, headers: Record<string, string> = {}, funnelId = "shop") {
  const request = new Request("https://open.example/api/revenue/visits/shop", {
    method: "POST",
    headers: { origin: SITE, "user-agent": PHONE, "cf-connecting-ip": "203.0.113.1", ...headers },
    body: typeof body === "string" ? body : JSON.stringify({ path: "/", ...(body as object) }),
  });
  const response = await POST(request as NextRequest, { params: Promise.resolve({ funnelId }) });
  await Promise.all(state.tasks.splice(0));
  return response.status;
}
const saved = () =>
  state.db.visit.findMany({ include: { content: { select: { id: true, key: true } } }, orderBy: { path: "asc" } });

describe.skipIf(!databaseUrl)("arrivals on the site, on a real Postgres", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const database = await createTestDatabase("visits");
    state.db = database.db;
    drop = database.drop;
    await state.db.user.create({ data: { id: "user", email: "owner@example.com" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
    await state.db.funnel.create({
      data: { id: "shop", workspaceId: "workspace", name: "Shop", siteUrl: SITE, siteSecret: "x" },
    });
  });
  afterAll(() => drop?.());
  beforeEach(async () => {
    state.hits.clear();
    state.isRedisDown = false;
    vi.useRealTimers();
    await state.db.visit.deleteMany();
    await state.db.content.deleteMany();
  });

  it("keeps the day, the page, the origin and nothing that tells one person from another", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-25T01:30:00Z"), toFake: ["Date"] });
    await visit({ path: "/planos", source: "instagram", medium: "bio", referrer: "l.instagram.com" });
    const [{ id, content, contentId, ...row }] = await saved();
    // 22:30 of the 24th in Brasilia.
    expect(row).toEqual({
      funnelId: "shop", date: new Date("2026-12-24"), path: "/planos", source: "INSTAGRAM", referrerHost: "l.instagram.com",
      visitorId: null, arrivedAt: null,
    });
    expect(content).toEqual({ id: contentId, key: "instagram-bio" });
    // A cuid would carry the time, and with it one arrival could be told from the others.
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
  });

  it("finds the post of a link by any of its ids", async () => {
    await state.db.content.create({
      data: { id: "post", funnelId: "shop", source: "INSTAGRAM", channel: "dm", key: "ig-1", externalIds: ["1", "2"], title: "Post" },
    });
    await visit({ content: "ig-2" });
    await visit({ content: "ad-clock", source: "instagram" });
    await visit({ content: "ad-clock", source: "instagram" });
    expect((await saved()).map(({ source, content }) => [source, content?.key]).sort()).toEqual([
      ["INSTAGRAM", "ig-1"], ["META_ADS", "ad-clock"], ["META_ADS", "ad-clock"],
    ]);
    expect(await state.db.content.count()).toBe(2);
  });

  it("calls a visit without a campaign direct", async () => {
    await visit({ referrer: "www.google.com" });
    expect(await saved()).toMatchObject([{ source: "DIRECT", contentId: null, referrerHost: "www.google.com" }]);
  });

  it("answers the same, and records nothing, for what is not an arrival", async () => {
    expect(await visit({}, { origin: "https://other.example" })).toBe(204);
    expect(await visit({}, { origin: "" })).toBe(204);
    expect(await visit({}, {}, "unknown")).toBe(204);
    expect(await visit({}, { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" })).toBe(204);
    expect(await visit({ source: "teste" })).toBe(204);
    // Back from paying or from changing the card.
    expect(await visit({ path: "/app/billing", referrer: "billing.stripe.com" })).toBe(204);
    expect(await visit("not json")).toBe(204);
    expect(await visit({ path: "planos" })).toBe(204);
    expect(await visit({ path: "/".padEnd(5000, "a") })).toBe(204);
    expect(await saved()).toEqual([]);
  });

  it("keeps out of the page what a link should not have in it", async () => {
    await visit({ path: "/a?token=1#t" });
    await visit({ path: "/b/ana%40example.com/c" });
    await visit({ path: `/c${"c".repeat(400)}`, referrer: "not a host" });
    expect((await saved()).map(({ path }) => path)).toEqual(["/a", "/b/…/c", `/c${"c".repeat(198)}`]);
    expect((await saved())[2].referrerHost).toBeNull();
  });

  describe("of who accepted being recognized", () => {
    const ID = "aaaaaaaa-0000-4000-8000-000000000001";
    const CODE = "bbbbbbbb-0000-4000-8000-000000000001";
    const tied = async () =>
      (await saved()).map(({ id, path, visitorId, arrivedAt }) => ({ id, path, visitorId, arrivedAt }));

    it("ties the arrival that was already counted, with the time it happened", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-24T15:00:00Z"), toFake: ["Date"] });
      await visit({ id: ID });
      expect(await tied()).toEqual([{ id: ID, path: "/", visitorId: null, arrivedAt: null }]);
      vi.setSystemTime(new Date("2026-12-24T15:10:00Z"));
      await visit({ id: ID, visitor: CODE, ago: 600 });
      expect(await tied()).toEqual([{ id: ID, path: "/", visitorId: CODE, arrivedAt: new Date("2026-12-24T15:00:00Z") }]);
      // The first one can arrive last.
      await visit({ id: ID });
      expect(await tied()).toMatchObject([{ visitorId: CODE }]);
    });

    it("counts it even if the first notice got lost", async () => {
      await visit({ id: ID, visitor: CODE, source: "instagram", medium: "bio" });
      expect(await saved()).toMatchObject([{ visitorId: CODE, source: "INSTAGRAM", content: { key: "instagram-bio" } }]);
    });

    it("only takes a real code, from the site itself", async () => {
      await visit({ id: ID });
      await visit({ id: ID, visitor: CODE }, { origin: "https://other.example" });
      await visit({ path: "/b", visitor: "not a code" });
      expect(await tied()).toMatchObject([{ path: "/", visitorId: null }]);
    });
  });

  it("stops counting an address that sends too many, for a minute", async () => {
    for (let count = 0; count < 61; count++) await visit();
    expect(await state.db.visit.count()).toBe(60);
    // The first address of x-forwarded-for is written by whoever sends it.
    await visit({}, { "x-forwarded-for": "198.51.100.7" });
    expect(await state.db.visit.count()).toBe(60);
    await visit({}, { "cf-connecting-ip": "203.0.113.2" });
    expect(await state.db.visit.count()).toBe(61);
  });

  it("has a limit for the whole site too, whatever address is told", async () => {
    state.hits.set("rate:visit:funnel:shop", 599);
    await visit({}, { "cf-connecting-ip": "203.0.113.3" });
    await visit({}, { "cf-connecting-ip": "203.0.113.4" });
    expect(await state.db.visit.count()).toBe(1);
    // Nobody makes up a key: only a site that exists has one.
    await visit({}, {}, "unknown");
    expect([...state.hits.keys()].filter((key) => key.includes("unknown"))).toEqual([]);
  });

  it("does not take long to read an address made to be slow", async () => {
    const start = performance.now();
    for (let count = 0; count < 50; count++) await visit({ path: `/${"a".repeat(4000)}` });
    expect(performance.now() - start).toBeLessThan(1000);
    expect((await saved())[0].path).toHaveLength(200);
  });

  it("does not let a flood of made up campaigns fill the list of contents", async () => {
    await state.db.content.createMany({
      data: Array.from({ length: 500 }, (_, index) => ({
        funnelId: "shop", source: "OTHER" as const, key: `junk-${index}`, title: "Junk",
      })),
    });
    await visit({ source: "x", content: "one-more" });
    await visit({ source: "blog", content: "junk-7" });
    expect(await state.db.content.count()).toBe(500);
    expect((await saved()).map(({ source, content }) => [source, content?.key]).sort()).toEqual([["OTHER", "junk-7"], ["X", undefined]]);
  });

  it("leaves the site alone when the limit cannot be checked", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.isRedisDown = true;
    expect(await visit()).toBe(204);
    expect(await saved()).toEqual([]);
    expect(log).toHaveBeenCalledWith("[Visits] Not recorded:", "Error");
  });
});
