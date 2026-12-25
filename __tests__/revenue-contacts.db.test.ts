/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../app/generated/prisma/client";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  context: null as null | { workspaceId: string; role: "OWNER" | "ADMIN" | "MEMBER" },
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: async () => state.context,
  canManageWorkspace: (role: string) => role !== "MEMBER",
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { excludeContact, setContactTest } from "@/lib/revenue/contact-actions";
import { listContacts, readJourney } from "@/lib/revenue/contacts";
import { sumConversions, type Scope } from "@/lib/revenue/report";
import { recordSignup } from "@/lib/revenue/signup";

const FUNNEL = "funnel";
const SCOPE: Scope = { funnelId: FUNNEL, currency: "BRL", accountId: null, from: "2026-12-01", to: "2026-12-31", touch: "last" };

describe.skipIf(!databaseUrl)("contacts on a real Postgres", () => {
  let drop: () => Promise<void>;
  let serial = 0;

  async function addContact(
    id: string,
    sales: Partial<Prisma.ConversionCreateManyInput>[],
    fields: Partial<Prisma.ContactUncheckedCreateInput> = {}
  ) {
    await state.db.contact.create({
      data: {
        id, funnelId: FUNNEL, externalId: `site-${id}`, name: id, email: `${id}@example.com`,
        firstSource: "INSTAGRAM", firstContentId: "post", lastSource: "META_ADS", lastContentId: "ad", ...fields,
      },
    });
    await state.db.conversion.createMany({
      data: sales.map((sale) => ({
        funnelId: FUNNEL, contactId: id, type: "LEAD" as const, provider: "site", externalId: String(++serial),
        currency: "BRL", occurredAt: "2026-12-20T12:00:00Z", isTest: Boolean(fields.isTest),
        firstSource: "INSTAGRAM" as const, firstContentId: "post", lastSource: "META_ADS" as const, lastContentId: "ad", ...sale,
      })),
    });
  }
  const paid = (occurredAt: string, fields = {}) => ({ type: "PURCHASE" as const, provider: "stripe", amountCents: 1000, occurredAt, ...fields });
  const revenue = async () => (await sumConversions(SCOPE, "total"))[0].revenueCents;
  const funnel = () => state.db.funnel.findUniqueOrThrow({ where: { id: FUNNEL } });

  beforeAll(async () => {
    const database = await createTestDatabase("contacts");
    state.db = database.db;
    drop = database.drop;
    await state.db.user.create({ data: { id: "user", email: "owner@example.com" } });
    for (const id of ["workspace", "other"])
      await state.db.workspace.create({ data: { id, name: id, ownerId: "user" } });
  });
  afterAll(() => drop?.());
  beforeEach(async () => {
    state.context = { workspaceId: "workspace", role: "OWNER" };
    await state.db.funnel.deleteMany();
    await state.db.funnel.create({
      data: { id: FUNNEL, workspaceId: "workspace", name: "Shop", siteUrl: "https://shop.example", siteSecret: "x" },
    });
    await state.db.content.createMany({
      data: [
        { id: "post", funnelId: FUNNEL, source: "INSTAGRAM", channel: "dm", key: "ig-1", title: "The post" },
        { id: "ad", funnelId: FUNNEL, source: "META_ADS", key: "ad-clock", title: "The ad" },
      ],
    });
  });

  it("lists who moved in the period, by the furthest step and the chosen touch", async () => {
    await addContact("signup", [{}]);
    await addContact("meeting", [{}, { type: "CALL", occurredAt: "2026-12-21T12:00:00Z" }]);
    await addContact("customer", [{}, paid("2026-12-22T12:00:00Z")]);
    await addContact("free", [{ occurredAt: "2026-12-18T12:00:00Z" }, paid("2026-12-19T12:00:00Z", { amountCents: 0 })]);
    await addContact("renewed", [paid("2026-12-18T12:00:00Z", { type: "RENEWAL" })]);
    await addContact("refunded", [paid("2026-12-17T12:00:00Z", { type: "REFUND", amountCents: -1000 })]);
    await addContact("test", [paid("2026-12-23T12:00:00Z")], { isTest: true });
    await addContact("old", [{ occurredAt: "2026-11-20T12:00:00Z" }]);

    const contacts = await listContacts(SCOPE);
    expect(contacts.map(({ name, stage }) => [name, stage])).toEqual([
      ["test", "PURCHASE"], ["customer", "PURCHASE"], ["meeting", "CALL"], ["signup", "LEAD"], ["free", "LEAD"],
      ["renewed", "RENEWAL"], ["refunded", "OTHER"],
    ]);
    expect(contacts[0].isTest).toBe(true);
    expect(contacts[1]).toMatchObject({
      email: "customer@example.com", phone: null, source: "META_ADS", contentId: "ad", content: "The ad",
      at: new Date("2026-12-22T12:00:00Z"),
    });
    expect((await listContacts({ ...SCOPE, touch: "first" }))[1]).toMatchObject({ source: "INSTAGRAM", content: "The post" });
  });

  it("gives a buyer the origin of the purchase, like the sums do", async () => {
    await addContact("buyer", [
      { lastSource: "INSTAGRAM", lastContentId: "post" },
      paid("2026-12-22T12:00:00Z"),
      { type: "CALL", occurredAt: "2026-12-23T12:00:00Z", lastSource: "YOUTUBE", lastContentId: null },
    ], { lastSource: "INSTAGRAM", lastContentId: "post" });
    expect(await listContacts(SCOPE)).toMatchObject([{ source: "META_ADS", contentId: "ad", content: "The ad" }]);
    const journey = await readJourney("workspace", "buyer");
    expect(journey?.events.map(({ kind, source, content }) => [kind, source, content])).toContainEqual(["PURCHASE", "META_ADS", "The ad"]);
  });

  it("leaves money that never moved out of the journey", async () => {
    await addContact("buyer", [
      paid("2026-12-22T12:00:00Z"),
      paid("2026-12-21T12:00:00Z", { amountCents: 0 }),
      paid("2026-12-23T12:00:00Z", { type: "REFUND", amountCents: 0 }),
      paid("2026-12-23T12:00:00Z", { type: "DISPUTE", amountCents: 0 }),
    ]);
    const journey = await readJourney("workspace", "buyer");
    expect(journey?.events.map(({ kind }) => kind)).toEqual(["FIRST_TOUCH", "LAST_TOUCH", "PURCHASE", "DISPUTE"]);
  });

  it("leaves out what the sums leave out: a test sale and an undone refund", async () => {
    const undone = { type: "REFUND" as const, amountCents: 0 };
    await addContact("tried", [paid("2026-12-22T12:00:00Z", { isTest: true })]);
    await addContact("kept", [paid("2026-12-23T12:00:00Z", undone)]);
    await addContact("buyer", [paid("2026-12-20T12:00:00Z"), paid("2026-12-23T12:00:00Z", undone)]);
    expect(await listContacts(SCOPE)).toMatchObject([{ id: "buyer", at: new Date("2026-12-20T12:00:00Z") }]);
    expect((await readJourney("workspace", "tried"))?.events.map(({ kind }) => kind)).toEqual(["FIRST_TOUCH", "LAST_TOUCH"]);
  });

  it("tells the journey from the first touch to the refund", async () => {
    await addContact(
      "buyer",
      [
        paid("2026-12-22T12:00:00Z"),
        { occurredAt: "2026-12-20T12:00:00Z" },
        paid("2026-12-24T12:00:00Z", { type: "REFUND", amountCents: -1000 }),
      ],
      { firstTouchAt: "2026-12-18T12:00:00Z", lastTouchAt: "2026-12-20T11:00:00Z" }
    );
    const journey = await readJourney("workspace", "buyer");
    expect(journey).toMatchObject({ touchCount: 2, daysToBuy: 4 });
    expect(journey?.events.map(({ kind, amountCents }) => [kind, amountCents])).toEqual([
      ["FIRST_TOUCH", null], ["LAST_TOUCH", null], ["LEAD", 0], ["PURCHASE", 1000], ["REFUND", -1000],
    ]);
    expect(journey?.events[0]).toMatchObject({ source: "INSTAGRAM", content: "The post" });
    expect(await readJourney("other", "buyer")).toBeNull();
  });

  describe("with the arrivals the person allowed", () => {
    const CODE = "bbbbbbbb-0000-4000-8000-000000000001";
    const arrive = (at: string, fields: Partial<Prisma.VisitCreateManyInput> = {}) => ({
      funnelId: FUNNEL, date: new Date(at.slice(0, 10)), arrivedAt: at, path: "/", source: "DIRECT" as const, visitorId: CODE, ...fields,
    });

    it("puts them in the journey, without repeating the first and the last touch", async () => {
      await addContact(
        "buyer",
        [{ occurredAt: "2026-12-20T12:00:00Z" }, paid("2026-12-22T12:00:00Z")],
        { visitorId: CODE, firstTouchAt: "2026-12-18T12:00:00Z", lastTouchAt: "2026-12-20T11:00:00Z" }
      );
      await state.db.visit.createMany({
        data: [
          // The clocks of the browser and of the server do not agree to the second.
          arrive("2026-12-18T11:59:30Z", { source: "INSTAGRAM", contentId: "post" }),
          arrive("2026-12-20T11:01:00Z", { source: "META_ADS", contentId: "ad" }),
          arrive("2026-12-19T12:00:00Z", { path: "/planos" }),
          arrive("2026-12-23T12:00:00Z", { source: "INSTAGRAM", contentId: "post", path: "/login" }),
          arrive("2026-12-19T12:00:00Z", { visitorId: CODE.replace(/1$/, "2") }),
          arrive("2026-12-19T12:00:00Z", { visitorId: null, arrivedAt: null }),
        ],
      });
      const journey = await readJourney("workspace", "buyer");
      expect(journey?.touchCount).toBe(4);
      expect(journey?.events.map(({ kind, source, content }) => [kind, source, content])).toEqual([
        ["FIRST_TOUCH", "INSTAGRAM", "The post"], ["VISIT", "DIRECT", "/planos"], ["LAST_TOUCH", "META_ADS", "The ad"],
        ["LEAD", null, null], ["PURCHASE", null, null], ["VISIT", "INSTAGRAM", "The post · /login"],
      ]);
    });

    it("shows none to who has no code, not even the arrivals of nobody", async () => {
      await addContact("signup", [{}]);
      await state.db.visit.create({ data: arrive("2026-12-19T12:00:00Z", { visitorId: null }) });
      expect((await readJourney("workspace", "signup"))?.events.map(({ kind }) => kind)).not.toContain("VISIT");
    });

    it("lets go of them when the person is deleted", async () => {
      await addContact("buyer", [{}], { visitorId: CODE });
      await state.db.visit.createMany({ data: [arrive("2026-12-19T12:00:00Z")] });
      await excludeContact(FUNNEL, "site-buyer");
      expect(await state.db.visit.findMany()).toMatchObject([{ path: "/", visitorId: null, arrivedAt: null }]);
    });
  });

  it("does not make up a touch", async () => {
    const direct = { firstSource: "DIRECT", firstContentId: null, lastSource: "DIRECT", lastContentId: null } as const;
    await addContact("direct", [{}], direct);
    expect(await readJourney("workspace", "direct")).toMatchObject({ touchCount: 0, daysToBuy: null });
    // Born from the purchase, which only tells the date of the first one.
    await addContact("late", [paid("2026-12-22T12:00:00Z")], {
      lastSource: "INSTAGRAM", lastContentId: "post", firstTouchAt: "2026-12-18T12:00:00Z",
    });
    expect((await readJourney("workspace", "late"))?.touchCount).toBe(1);
    // It came back by an ad, on a day nobody told.
    await addContact("later", [paid("2026-12-22T12:00:00Z")], { firstTouchAt: "2026-12-18T12:00:00Z" });
    expect((await readJourney("workspace", "later"))?.events.map(({ kind }) => kind)).toEqual(["FIRST_TOUCH", "LAST_TOUCH", "PURCHASE"]);
  });

  it("takes a contact marked as test out of the sums, and brings it back", async () => {
    await addContact("buyer", [paid("2026-12-22T12:00:00Z")]);
    await setContactTest("buyer", true);
    expect(await revenue()).toBe(0);
    await setContactTest("buyer", false);
    expect(await revenue()).toBe(1000);
  });

  it("deletes the person and keeps the sale, and no notice brings the person back", async () => {
    await addContact("buyer", [{}, paid("2026-12-22T12:00:00Z")]);
    await excludeContact(FUNNEL, "site-buyer");
    await excludeContact(FUNNEL, "site-buyer");
    expect(await state.db.contact.count()).toBe(0);
    expect(await revenue()).toBe(1000);
    expect((await funnel()).excludedContacts).toEqual(["site-buyer"]);
    await recordSignup(await funnel(), { type: "lead", externalId: "site-buyer", occurredAt: "2026-12-25T12:00:00Z" });
    expect(await state.db.contact.count()).toBe(0);
  });

  it("keeps a deleted test out of the sums, so what its subscription brings later is a test too", async () => {
    await addContact("tester", [{}, paid("2026-12-22T12:00:00Z", { subscriptionId: "sub" })], { isTest: true });
    await excludeContact(FUNNEL, "site-tester");
    expect(await revenue()).toBe(0);
    expect(await state.db.conversion.findFirst({ where: { subscriptionId: "sub" } })).toMatchObject({ isTest: true, contactId: null });
  });

  it("accepts the code of who is not a contact yet", async () => {
    await excludeContact(FUNNEL, " site-nobody ");
    expect((await funnel()).excludedContacts).toEqual(["site-nobody"]);
  });

  it("refuses members, visitors, other workspaces and anything that is not text", async () => {
    await addContact("buyer", [paid("2026-12-22T12:00:00Z")]);
    for (const context of [null, { workspaceId: "workspace", role: "MEMBER" as const }, { workspaceId: "other", role: "OWNER" as const }]) {
      state.context = context;
      await expect(setContactTest("buyer", true)).rejects.toThrow();
      await expect(excludeContact(FUNNEL, "site-buyer")).rejects.toThrow();
    }
    state.context = { workspaceId: "workspace", role: "ADMIN" };
    await expect(setContactTest({ not: "" } as unknown as string, true)).rejects.toThrow();
    await expect(excludeContact(FUNNEL, { not: "" } as unknown as string)).rejects.toThrow();
    await expect(excludeContact(FUNNEL, " ")).rejects.toThrow();
    expect(await state.db.contact.count()).toBe(1);
    expect(await revenue()).toBe(1000);
  });
});
