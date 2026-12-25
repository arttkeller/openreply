/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedNotice } from "./helpers/signed-notice";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import { POST } from "@/app/api/revenue/ingest/[funnelId]/route";
import { encryptToken } from "@/lib/meta/oauth";

const SECRET = "site-secret-only-for-this-test";
const SIGNUP = {
  type: "lead",
  externalId: "usr-1",
  name: "Maria",
  email: "maria@example.com",
  occurredAt: "2026-12-24T18:00:00.000Z",
  first: { source: "instagram", medium: "bio", at: "2026-12-20T10:00:00.000Z" },
  last: { source: "instagram", medium: "anuncio", content: "ad-relogio", at: "2026-12-24T17:50:00.000Z" },
};

describe.skipIf(!databaseUrl)("signup notices on a real Postgres", () => {
  let drop: () => Promise<void>;

  async function send(body: unknown, options: Partial<Parameters<typeof signedNotice>[1]> = {}, funnelId = "funnel") {
    const response = await POST(
      signedNotice(body, { secret: SECRET, header: "x-openreply-signature", ...options }),
      { params: Promise.resolve({ funnelId }) }
    );
    return response.status;
  }
  const contacts = () =>
    state.db.contact.findMany({ include: { firstContent: true, lastContent: true } });
  const conversions = () => state.db.conversion.findMany();

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    const database = await createTestDatabase("revenue_ingest");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
  });
  beforeEach(async () => {
    await state.db.funnel.deleteMany();
    await state.db.funnel.create({
      data: {
        id: "funnel",
        workspaceId: "workspace",
        name: "Shop",
        siteUrl: "https://shop.example",
        siteSecret: encryptToken(SECRET),
        excludedContacts: ["usr-left"],
      },
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await drop();
  });

  it("keeps the code of the arrivals, and never loses the signup for it", async () => {
    const visitorId = "bbbbbbbb-0000-4000-8000-000000000001";
    await send(SIGNUP);
    expect(await contacts()).toMatchObject([{ visitorId: null }]);
    await send({ ...SIGNUP, visitorId });
    expect(await contacts()).toMatchObject([{ visitorId }]);
    await send(SIGNUP);
    expect(await contacts()).toMatchObject([{ visitorId }]);
    expect(await send({ ...SIGNUP, externalId: "usr-2", visitorId: "' OR 1=1" })).toBe(200);
    expect((await contacts()).find(({ externalId }) => externalId === "usr-2")).toMatchObject({ visitorId: null });
  });

  describe("when the person refuses being recognized", () => {
    const CODE = "bbbbbbbb-0000-4000-8000-000000000001";
    const OTHER = CODE.replace(/1$/, "2");
    const arrivals = () => state.db.visit.findMany({ orderBy: { path: "asc" }, select: { path: true, visitorId: true, arrivedAt: true } });
    const received = async () => (await state.db.funnel.findFirstOrThrow()).lastSiteEventAt;

    beforeEach(async () => {
      await send({ ...SIGNUP, visitorId: CODE });
      const visit = { funnelId: "funnel", date: new Date("2026-12-24"), arrivedAt: new Date(), source: "DIRECT" as const };
      await state.db.visit.createMany({
        data: [{ ...visit, path: "/a", visitorId: CODE }, { ...visit, path: "/b", visitorId: CODE }, { ...visit, path: "/c", visitorId: OTHER }],
      });
    });

    it.each([
      ["the code of the browser", { visitorId: CODE }],
      // Another device, or a browser that was cleaned.
      ["only the account", { externalId: "usr-1" }],
    ])("lets go of the arrivals and of the account by %s, and still counts them", async (_by, person) => {
      const before = await received();
      expect(await send({ type: "refusal", ...person })).toBe(200);
      expect(await arrivals()).toMatchObject([
        { path: "/a", visitorId: null, arrivedAt: null }, { path: "/b", visitorId: null, arrivedAt: null }, { path: "/c", visitorId: OTHER },
      ]);
      expect(await contacts()).toMatchObject([{ externalId: "usr-1", name: "Maria", visitorId: null }]);
      expect(await conversions()).toHaveLength(1);
      // It is not a signup.
      expect(await received()).toEqual(before);
    });

    it("lets go of both when this browser has another code", async () => {
      await send({ type: "refusal", visitorId: OTHER, externalId: "usr-1" });
      expect((await arrivals()).map(({ visitorId }) => visitorId)).toEqual([null, null, null]);
    });

    it("answers well when there is nothing to let go of", async () => {
      expect(await send({ type: "refusal", visitorId: "nonsense", externalId: "usr-unknown" })).toBe(200);
      expect((await arrivals()).map(({ visitorId }) => visitorId)).toEqual([CODE, CODE, OTHER]);
      expect(await send({ type: "refusal", visitorId: CODE }, { secret: "guess" })).toBe(401);
    });
  });

  it("records the person and the signup with the first and the last origin", async () => {
    expect(await send(SIGNUP)).toBe(200);

    const [contact] = await contacts();
    expect(contact).toMatchObject({
      externalId: "usr-1",
      name: "Maria",
      email: "maria@example.com",
      isTest: false,
      firstSource: "INSTAGRAM",
      firstContent: { key: "instagram-bio", channel: "bio" },
      firstTouchAt: new Date("2026-12-20T10:00:00.000Z"),
      lastSource: "META_ADS",
      lastContent: { key: "ad-relogio" },
      lastTouchAt: new Date("2026-12-24T17:50:00.000Z"),
    });
    expect(await conversions()).toMatchObject([
      {
        type: "LEAD",
        provider: "site",
        externalId: "usr-1",
        contactId: contact.id,
        amountCents: 0,
        currency: "BRL",
        occurredAt: new Date("2026-12-24T18:00:00.000Z"),
        firstContentId: contact.firstContentId,
        lastContentId: contact.lastContentId,
      },
    ]);
    const { lastSiteEventAt, lastStripeEventAt } = await state.db.funnel.findUniqueOrThrow({
      where: { id: "funnel" },
    });
    expect(Date.now() - lastSiteEventAt!.getTime()).toBeLessThan(60_000);
    expect(lastStripeEventAt).toBeNull();
  });

  it("counts a repeated notice once, even when the copies arrive together", async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => send(SIGNUP)));
    expect(answers).toEqual(Array(6).fill(200));
    expect(await send({ ...SIGNUP, last: { source: "youtube" } })).toBe(200);
    expect(await contacts()).toMatchObject([{ lastSource: "META_ADS" }]);
    expect(await conversions()).toHaveLength(1);
  });

  it.each([
    ["no origin", {}, "DIRECT", "DIRECT"],
    ["empty origins", { first: {}, last: { source: null } }, "DIRECT", "DIRECT"],
    ["only the last one", { last: { source: "youtube" } }, "YOUTUBE", "YOUTUBE"],
    ["only the first one", { first: { source: "youtube" }, last: {} }, "YOUTUBE", "YOUTUBE"],
  ])("accepts a signup with %s", async (_label, origins, firstSource, lastSource) => {
    const { type, externalId, occurredAt } = SIGNUP;
    expect(await send({ type, externalId, occurredAt, ...origins })).toBe(200);
    expect(await contacts()).toMatchObject([{ name: null, email: null, firstSource, lastSource }]);
  });

  it("does not lose a signup to a strange link", async () => {
    const last = { source: "youtube", content: "x".repeat(2000), at: "yesterday" };
    expect(await send({ ...SIGNUP, first: null, last })).toBe(200);
    expect(await contacts()).toMatchObject([
      { lastSource: "YOUTUBE", lastTouchAt: null, lastContent: { key: "x".repeat(64) } },
    ]);
  });

  it("marks a signup of the test link as a test", async () => {
    await send({ ...SIGNUP, first: SIGNUP.first, last: { source: "teste", medium: "qa" } });
    expect(await contacts()).toMatchObject([{ isTest: true }]);
    expect(await conversions()).toMatchObject([{ isTest: true }]);
  });

  it("keeps nothing about someone who left the measurement", async () => {
    expect(await send({ ...SIGNUP, externalId: "usr-left" })).toBe(200);
    expect(await contacts()).toEqual([]);
    expect(await conversions()).toEqual([]);
    expect(await state.db.content.count()).toBe(0);
  });

  it("refuses what the site did not sign", async () => {
    expect(await send(SIGNUP, { secret: "another secret" })).toBe(401);
    expect(await send(SIGNUP, { header: "x-other" })).toBe(401);
    expect(await send(SIGNUP, { sent: JSON.stringify({ ...SIGNUP, externalId: "usr-2" }) })).toBe(401);
    expect(await send(SIGNUP, { age: 310 })).toBe(401);
    expect(await send(SIGNUP, { age: -310 })).toBe(401);
    expect(await send(SIGNUP, {}, "unknown")).toBe(404);
    expect(await contacts()).toEqual([]);
    expect(await send(SIGNUP, { age: 280 })).toBe(200);
  });

  it("refuses what is too big or does not make sense", async () => {
    expect(await send({ ...SIGNUP, name: "x".repeat(64 * 1024) })).toBe(413);
    expect(await send("not json")).toBe(400);
    expect(await send({ ...SIGNUP, type: "purchase" })).toBe(400);
    expect(await send({ ...SIGNUP, externalId: "" })).toBe(400);
    expect(await send({ ...SIGNUP, occurredAt: "yesterday" })).toBe(400);
    expect(await contacts()).toEqual([]);
  });

  it("asks for the notice again when the database fails, without writing personal data to the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = vi
      .spyOn(state.db.contact, "upsert")
      .mockRejectedValue(new Error("maria@example.com") as never);
    expect(await send(SIGNUP)).toBe(500);
    expect(JSON.stringify(log.mock.calls)).not.toContain("maria");
    failure.mockRestore();
    log.mockRestore();
    expect(await send(SIGNUP)).toBe(200);
  });
});
