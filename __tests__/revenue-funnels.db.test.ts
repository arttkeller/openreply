/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  context: null as { workspaceId: string; role: string } | null,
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

// "inside.example" stands for a name that points to a private network.
vi.mock("@/lib/utils/post-public", () => ({
  resolvePublic: async (address: string) => {
    if (new URL(address).hostname === "inside.example") throw new Error("Not open on the internet");
  },
}));

import { GET, PATCH, POST } from "@/app/api/revenue/funnels/route";
import { decryptToken } from "@/lib/meta/oauth";

const SHOP = {
  name: "Shop",
  siteUrl: "https://shop.example/pricing?x=1",
  instagramAccountId: "account",
  currency: "brl",
  stripeProductIds: ["prod_a1", "prod_b2"],
};
const STRIPE_SECRET = "whsec_only-for-this-test";

describe.skipIf(!databaseUrl)("funnel settings on a real Postgres", () => {
  let drop: () => Promise<void>;

  async function call(handler: typeof POST, method: string, body?: unknown, origin = "https://open.example") {
    const response = await handler(
      new Request("https://open.example/api/revenue/funnels", {
        method,
        headers: { "content-type": "application/json", origin },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    );
    return { status: response.status, body: await response.json() };
  }
  const create = async () => (await call(POST, "POST", SHOP)).body.data as { id: string; siteSecret: string };
  const stored = (id: string) => state.db.funnel.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    vi.stubEnv("NEXTAUTH_URL", "https://open.example");
    const database = await createTestDatabase("revenue_funnels");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    for (const [id, account] of [["workspace", "account"], ["other", "stranger"]]) {
      await state.db.workspace.create({ data: { id, name: id, ownerId: "user" } });
      await state.db.instagramAccount.create({
        data: { id: account, workspaceId: id, instagramId: account, username: account, accessToken: "token" },
      });
    }
  });
  beforeEach(async () => {
    state.context = { workspaceId: "workspace", role: "ADMIN" };
    await state.db.funnel.deleteMany();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await drop();
  });

  it("shows the secret of the site once, and stores it encrypted", async () => {
    const { id, siteSecret } = await create();
    expect(siteSecret).toMatch(/^[a-f0-9]{64}$/);

    const funnel = await stored(id);
    expect(funnel).toMatchObject({
      workspaceId: "workspace",
      siteUrl: "https://shop.example",
      currency: "BRL",
      stripeProductIds: ["prod_a1", "prod_b2"],
    });
    expect(funnel.siteSecret).not.toContain(siteSecret);
    expect(decryptToken(funnel.siteSecret)).toBe(siteSecret);

    const list = await call(GET, "GET");
    expect(list.body.data).toEqual([
      {
        id,
        name: "Shop",
        siteUrl: "https://shop.example",
        instagramAccountId: "account",
        currency: "BRL",
        stripeProductIds: ["prod_a1", "prod_b2"],
        adsAccountId: null,
        hasStripeSecret: false,
        hasAdsToken: false,
        lastSiteEventAt: null,
        lastStripeEventAt: null,
        lastAdsReadAt: null,
        lastSentAt: null,
        lastVisitOn: null,
        outgoingHost: null,
      },
    ]);
    expect(JSON.stringify(list.body)).not.toContain(funnel.siteSecret);

    await state.db.visit.createMany({
      data: ["2026-12-24", "2026-12-25"].map((date) => ({ funnelId: id, date: new Date(date), path: "/", source: "DIRECT" as const })),
    });
    expect((await call(GET, "GET")).body.data).toMatchObject([{ lastVisitOn: "2026-12-25" }]);
  });

  it("keeps the Stripe secret encrypted, and a save without it does not erase it", async () => {
    const { id } = await create();
    await call(PATCH, "PATCH", { id, ...SHOP, stripeWebhookSecret: STRIPE_SECRET });
    await call(PATCH, "PATCH", { id, ...SHOP, name: "New name", instagramAccountId: null });

    const funnel = await stored(id);
    expect(funnel).toMatchObject({ name: "New name", instagramAccountId: null });
    expect(funnel.stripeWebhookSecret).not.toContain(STRIPE_SECRET);
    expect(decryptToken(funnel.stripeWebhookSecret!)).toBe(STRIPE_SECRET);
    const list = await call(GET, "GET");
    expect(list.body.data[0].hasStripeSecret).toBe(true);
    expect(JSON.stringify(list.body)).not.toMatch(/whsec_/);
  });

  it("changes the secret of the site only when asked", async () => {
    const { id, siteSecret } = await create();
    expect((await call(PATCH, "PATCH", { id, ...SHOP })).body).toEqual({ success: true, data: { id } });
    expect(decryptToken((await stored(id)).siteSecret)).toBe(siteSecret);

    const renewed = (await call(PATCH, "PATCH", { id, newSiteSecret: true })).body.data;
    expect(renewed.siteSecret).toMatch(/^[a-f0-9]{64}$/);
    expect(renewed.siteSecret).not.toBe(siteSecret);
    expect(await stored(id)).toMatchObject({ name: "Shop" });
    expect(decryptToken((await stored(id)).siteSecret)).toBe(renewed.siteSecret);
  });

  it("keeps the address of the other tool encrypted, and shows only its site", async () => {
    const { id } = await create();
    const outgoingUrl = "https://hooks.example/catch/secret-path";
    const { outgoingSecret } = (await call(PATCH, "PATCH", { id, outgoingUrl })).body.data;
    expect(outgoingSecret).toMatch(/^[a-f0-9]{64}$/);
    const funnel = await stored(id);
    expect(decryptToken(funnel.outgoingUrl!)).toBe(outgoingUrl);
    expect(decryptToken(funnel.outgoingSecret!)).toBe(outgoingSecret);
    const list = await call(GET, "GET");
    expect(list.body.data).toMatchObject([{ outgoingHost: "hooks.example" }]);
    expect(JSON.stringify(list.body)).not.toMatch(/secret-path|outgoingUrl|outgoingSecret/);

    // Another setting does not touch it. Saving the address again changes the secret.
    expect((await call(PATCH, "PATCH", { id, name: "New name" })).body.data).toEqual({ id });
    expect(await stored(id)).toMatchObject({ outgoingUrl: funnel.outgoingUrl, outgoingSecret: funnel.outgoingSecret });
    expect((await call(PATCH, "PATCH", { id, outgoingUrl })).body.data.outgoingSecret).not.toBe(outgoingSecret);

    expect((await call(PATCH, "PATCH", { id, outgoingUrl: null })).body.data).toEqual({ id });
    expect(await stored(id)).toMatchObject({ outgoingUrl: null, outgoingSecret: null });
  });

  it.each(["http://hooks.example/", "https://inside.example/", "ftp://hooks.example", "hooks.example", ""])(
    "refuses to send to %s",
    async (outgoingUrl) => {
      const { id } = await create();
      expect((await call(PATCH, "PATCH", { id, outgoingUrl })).status).toBe(400);
      expect((await stored(id)).outgoingUrl).toBeNull();
    }
  );

  it.each([
    ["an address without https", { siteUrl: "http://shop.example" }],
    ["an address that is not a site", { siteUrl: "javascript:alert(1)" }],
    ["a product that is not from Stripe", { stripeProductIds: ["price_1"] }],
    ["no product, which would drop every sale", { stripeProductIds: [] }],
    ["a currency that does not exist", { currency: "R$" }],
    ["no name", { name: "  " }],
    ["an Instagram account of someone else", { instagramAccountId: "stranger" }],
  ])("refuses %s", async (_label, change) => {
    expect((await call(POST, "POST", { ...SHOP, ...change })).status).toBe(400);
    expect(await state.db.funnel.count()).toBe(0);
  });

  it("refuses a Stripe API key pasted in the place of the signing secret", async () => {
    const { id } = await create();
    const answer = await call(PATCH, "PATCH", { id, ...SHOP, stripeWebhookSecret: "sk_live_not-this-one" });
    expect(answer.status).toBe(400);
    expect(JSON.stringify(answer.body)).not.toContain("sk_live");
    expect((await stored(id)).stripeWebhookSecret).toBeNull();
  });

  it("is only for who manages this workspace", async () => {
    const { id } = await create();
    state.context = { workspaceId: "workspace", role: "MEMBER" };
    expect((await call(GET, "GET")).status).toBe(403);
    expect((await call(POST, "POST", SHOP)).status).toBe(403);
    state.context = null;
    expect((await call(PATCH, "PATCH", { id, newSiteSecret: true })).status).toBe(401);

    state.context = { workspaceId: "other", role: "OWNER" };
    expect((await call(GET, "GET")).body.data).toEqual([]);
    expect((await call(PATCH, "PATCH", { id, newSiteSecret: true })).status).toBe(404);

    state.context = { workspaceId: "workspace", role: "OWNER" };
    expect((await call(POST, "POST", SHOP, "https://evil.example")).status).toBe(403);
  });
});
