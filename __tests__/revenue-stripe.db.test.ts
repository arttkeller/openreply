/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedNotice } from "./helpers/signed-notice";
import { dispute, invoicePaid, invoicePaymentPaid, refund } from "./helpers/stripe-notices";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import { POST } from "@/app/api/revenue/stripe/[funnelId]/route";
import { encryptToken } from "@/lib/meta/oauth";
import { STRIPE_EVENTS } from "@/lib/revenue/stripe-events";
import { recordSignup } from "@/lib/revenue/signup";

const SECRET = "whsec_only-for-this-test";
const POST_KEY = "ig-18005743815103254";
const FROM_POST = {
  utm_source: "instagram",
  utm_medium: "dm",
  utm_content: POST_KEY,
  first_utm_source: "instagram",
  first_utm_medium: "bio",
};
const BIO_THEN_POST = { firstContent: { key: "instagram-bio" }, lastContent: { key: POST_KEY } };

describe.skipIf(!databaseUrl)("Stripe notices on a real Postgres", () => {
  let drop: () => Promise<void>;

  async function sendTo(funnelId: string, ...notices: object[]) {
    for (const notice of notices) {
      const response = await POST(
        signedNotice(notice, { secret: SECRET, header: "stripe-signature" }),
        { params: Promise.resolve({ funnelId }) }
      );
      expect(response.status).toBe(200);
    }
  }
  const send = (...notices: object[]) => sendTo("funnel", ...notices);
  const sales = () =>
    state.db.conversion.findMany({
      orderBy: [{ occurredAt: "asc" }, { externalId: "asc" }],
      include: { firstContent: true, lastContent: true, contact: true },
    });
  const total = async () =>
    (await sales()).reduce((sum, { amountCents }) => sum + amountCents, 0);
  const contacts = () => state.db.contact.findMany();
  const problems = () => state.db.operationalEvent.findMany();
  const funnel = () => state.db.funnel.findUniqueOrThrow({ where: { id: "funnel" } });
  const leave = async (externalId: string) => {
    await state.db.funnel.update({
      where: { id: "funnel" },
      data: { excludedContacts: { push: externalId } },
    });
    await state.db.contact.deleteMany({ where: { externalId } });
  };

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    const database = await createTestDatabase("revenue_stripe");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
  });
  beforeEach(async () => {
    await state.db.operationalEvent.deleteMany();
    await state.db.funnel.deleteMany();
    await state.db.funnel.create({
      data: {
        id: "funnel",
        workspaceId: "workspace",
        name: "Shop",
        siteUrl: "https://shop.example",
        siteSecret: "unused",
        stripeWebhookSecret: encryptToken(SECRET),
        stripeProductIds: ["prod_other", "prod_shop"],
      },
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await drop();
  });

  it("records a purchase with its origins, and creates the contact the signup did not", async () => {
    await send(
      invoicePaid({
        metadata: {
          ...FROM_POST,
          first_touch_at: "2026-12-20T10:00:00.000Z",
        },
      })
    );
    expect(await sales()).toMatchObject([
      {
        type: "PURCHASE",
        provider: "stripe",
        externalId: "in_1",
        subscriptionId: "sub_1",
        amountCents: 4900,
        currency: "BRL",
        isTest: false,
        occurredAt: new Date(1798070138 * 1000),
        firstSource: "INSTAGRAM",
        firstContent: { key: "instagram-bio" },
        lastSource: "INSTAGRAM",
        lastContent: { key: POST_KEY },
        contact: {
          externalId: "usr-1",
          name: "Maria",
          email: "maria@example.com",
          firstTouchAt: new Date("2026-12-20T10:00:00.000Z"),
        },
      },
    ]);
    expect((await funnel()).lastStripeEventAt).not.toBeNull();
    expect(await problems()).toEqual([]);
  });

  it("uses the origin of the signup when the payment does not bring one", async () => {
    await recordSignup(await funnel(), {
      type: "lead",
      externalId: "usr-1",
      name: "Maria Silva",
      occurredAt: "2026-12-24T18:00:00.000Z",
      first: { source: "youtube" },
      last: { source: "instagram", content: POST_KEY },
    });
    await send(invoicePaid());
    expect(await contacts()).toMatchObject([{ name: "Maria Silva" }]);
    expect((await sales()).find(({ type }) => type === "PURCHASE")).toMatchObject({
      firstSource: "YOUTUBE",
      lastContent: { key: POST_KEY },
      contact: { externalId: "usr-1" },
    });
  });

  it.each([
    ["the payment before the signup", { first: { source: "youtube" } }, { first_utm_source: "linkedin" }, "LINKEDIN"],
    ["the signup before the last visit", { first: { source: "youtube" } }, { utm_source: "x" }, "YOUTUBE"],
    ["the last visit when nothing else is known", {}, { utm_source: "x" }, "X"],
  ])("takes the first origin from %s", async (_label, visits, metadata: Record<string, string>, firstSource) => {
    await recordSignup(await funnel(), {
      type: "lead",
      externalId: "usr-1",
      occurredAt: "2026-12-24T18:00:00.000Z",
      ...visits,
    });
    await send(invoicePaid({ metadata }));
    expect((await sales()).find(({ type }) => type === "PURCHASE")).toMatchObject({ firstSource });
  });

  it("follows the contact that the signup created in the same instant", async () => {
    const signup = {
      type: "lead",
      externalId: "usr-1",
      occurredAt: "2026-12-24T18:00:00.000Z",
      last: { source: "teste", content: "qa" },
    };
    const row = await funnel();
    const upsert = state.db.contact.upsert.bind(state.db.contact);
    const race = vi.spyOn(state.db.contact, "upsert").mockImplementationOnce(((args: never) =>
      recordSignup(row, signup).then(() => upsert(args))) as never);
    await send(invoicePaid());
    race.mockRestore();
    expect((await sales()).find(({ type }) => type === "PURCHASE")).toMatchObject({
      isTest: true,
      lastContent: { key: "qa" },
    });
  });

  it("counts a repeated notice once", async () => {
    await Promise.all(Array.from({ length: 6 }, () => send(invoicePaid())));
    await send(invoicePaid({}, { id: "evt_another_notice_of_the_same_invoice" }));
    expect(await sales()).toHaveLength(1);
    expect(await contacts()).toHaveLength(1);
  });

  it.each([
    ["the invoice first", [invoicePaid({ metadata: FROM_POST }), invoicePaymentPaid()]],
    ["the payment first", [invoicePaymentPaid(), invoicePaid({ metadata: FROM_POST })]],
  ])("takes a refund out of the content of the sale, with %s", async (_label, arrival) => {
    await send(...arrival, refund("created", { amount: 1900 }), refund("created", { amount: 1900 }));
    expect(await total()).toBe(3000);
    expect((await sales())[1]).toMatchObject({
      type: "REFUND",
      externalId: "re_1",
      amountCents: -1900,
      subscriptionId: "sub_1",
      ...BIO_THEN_POST,
      contact: { externalId: "usr-1" },
    });
  });

  it.each([
    ["fails", [refund("created"), refund("failed", { status: "failed" })]],
    ["fails, and the notices arrive the other way round", [refund("failed", { status: "failed" }), refund("created")]],
    ["is canceled in the dashboard", [refund("created"), refund("updated", { status: "canceled" }), refund("updated", { status: "canceled" })]],
  ])("gives the money back when the refund %s", async (_label, notices) => {
    await send(invoicePaid(), invoicePaymentPaid(), ...notices);
    expect(await total()).toBe(4900);
    expect(await sales()).toMatchObject([{ type: "PURCHASE" }, { type: "REFUND", amountCents: 0 }]);
  });

  it("does not take out a refund twice when it is only updated", async () => {
    await send(invoicePaid(), invoicePaymentPaid(), refund("created", { status: "pending" }), refund("updated"));
    expect(await total()).toBe(0);
  });

  it("ignores a bank inquiry, in which no money leaves", async () => {
    await send(
      invoicePaid(),
      invoicePaymentPaid(),
      dispute("created", { status: "warning_needs_response", moved: [] }),
      dispute("closed", { status: "warning_closed", moved: [] })
    );
    expect(await sales()).toHaveLength(1);
  });

  it("takes out a lost dispute", async () => {
    await send(invoicePaid(), invoicePaymentPaid(), dispute("created"), dispute("funds_withdrawn"), dispute("closed", { status: "lost" }));
    expect((await sales())[1]).toMatchObject({ type: "DISPUTE", externalId: "du_1", amountCents: -4900 });
    expect(await total()).toBe(0);
  });

  it.each([
    ["in order", [dispute("funds_withdrawn"), dispute("funds_reinstated", { status: "won", moved: [-4900, 4900] })]],
    ["out of order", [dispute("funds_reinstated", { status: "won", moved: [-4900, 4900] }), dispute("funds_withdrawn")]],
  ])("gives the money of a won dispute back, %s", async (_label, notices) => {
    await send(invoicePaid(), invoicePaymentPaid(), ...notices);
    expect(await total()).toBe(4900);
  });

  it("keeps out what a dispute did not return, when part had already been refunded", async () => {
    await send(
      invoicePaid(),
      invoicePaymentPaid(),
      refund("created", { amount: 1900 }),
      dispute("funds_withdrawn"),
      dispute("funds_reinstated", { moved: [-4900, 1900] })
    );
    expect(await total()).toBe(0);
  });

  it("does not mix currencies when the account receives in another one", async () => {
    const moved = [-27000, 26000];
    await send(
      invoicePaid(),
      invoicePaymentPaid(),
      dispute("funds_withdrawn", { moved: [-27000], settled: "usd" }),
      dispute("funds_reinstated", { moved, settled: "usd", status: "lost" })
    );
    expect(await total()).toBe(0);
    await send(dispute("funds_reinstated", { moved, settled: "usd", status: "won" }));
    expect(await total()).toBe(4900);
  });

  it("leaves out the other businesses of the same Stripe account", async () => {
    await send(invoicePaid({ product: "prod_course" }), invoicePaymentPaid(), refund("created"), dispute("funds_withdrawn"));
    expect(await sales()).toEqual([]);
    expect(await contacts()).toEqual([]);
    expect(await problems()).toEqual([]);
  });

  it("keeps the currency of the payment", async () => {
    await send(invoicePaid({ currency: "usd" }), invoicePaymentPaid(), refund("created", { currency: "usd" }));
    expect(await sales()).toMatchObject([
      { currency: "USD", amountCents: 4900 },
      { currency: "USD", amountCents: -4900 },
    ]);
  });

  it("does not mix two businesses that receive the same notices", async () => {
    await state.db.funnel.create({
      data: {
        id: "course",
        workspaceId: "workspace",
        name: "Course",
        siteUrl: "https://course.example",
        siteSecret: "unused",
        stripeWebhookSecret: encryptToken(SECRET),
        stripeProductIds: ["prod_course"],
      },
    });
    const ofTheShop = [invoicePaid({ metadata: FROM_POST }), invoicePaymentPaid(), refund("created")];
    await send(...ofTheShop);
    await sendTo("course", ...ofTheShop);
    expect((await sales()).map(({ funnelId }) => funnelId)).toEqual(["funnel", "funnel"]);

    const ofTheCourse = invoicePaid({
      id: "in_course",
      reason: "subscription_cycle",
      product: "prod_course",
      metadata: FROM_POST,
    });
    await sendTo("course", ofTheCourse, invoicePaymentPaid("in_course", "pi_course"));
    const sale = (await sales()).find(({ funnelId }) => funnelId === "course");
    expect(sale).toMatchObject({
      type: "RENEWAL",
      contact: null,
      firstContent: { funnelId: "course" },
      lastContent: { funnelId: "course", key: POST_KEY },
    });
  });

  it("does not count the free invoice of a coupon, and counts the first paid one as the purchase", async () => {
    await send(invoicePaid({ amount: 0, metadata: FROM_POST }));
    expect(await sales()).toMatchObject([{ type: "PURCHASE", amountCents: 0 }]);
    await send(
      invoicePaid({ id: "in_2", reason: "subscription_cycle", status_transitions: { paid_at: 1800748537 } }),
      invoicePaid({ id: "in_3", reason: "subscription_cycle", status_transitions: { paid_at: 1803340537 } })
    );
    expect(await sales()).toMatchObject([
      { externalId: "in_1", type: "PURCHASE", amountCents: 0 },
      { externalId: "in_2", type: "PURCHASE", amountCents: 4900, lastContent: { key: POST_KEY } },
      { externalId: "in_3", type: "RENEWAL", amountCents: 4900, lastContent: { key: POST_KEY } },
    ]);
  });

  it("keeps renewals and plan changes on the content of the purchase", async () => {
    await send(
      invoicePaid({ metadata: FROM_POST }),
      invoicePaid({ id: "in_2", reason: "subscription_update", metadata: { utm_source: "youtube" } }),
      invoicePaid({ id: "in_3", reason: "subscription_cycle", metadata: { utm_source: "youtube" } }),
      invoicePaid({ id: "in_4", reason: "subscription_update", amount: 0 })
    );
    expect(await sales()).toMatchObject([
      { type: "PURCHASE", ...BIO_THEN_POST },
      { type: "UPGRADE", ...BIO_THEN_POST },
      { type: "RENEWAL", ...BIO_THEN_POST },
    ]);
    expect(await state.db.content.count()).toBe(2);
  });

  it("records the renewal of an older subscription without creating a contact", async () => {
    await send(invoicePaid({ reason: "subscription_cycle", metadata: FROM_POST }));
    expect(await sales()).toMatchObject([
      { type: "RENEWAL", amountCents: 4900, contact: null, lastContent: { key: POST_KEY } },
    ]);
    expect(await contacts()).toEqual([]);
  });

  it("counts an invoice without a subscription as a purchase", async () => {
    await send(invoicePaid({ reason: "manual", subscription: null }));
    expect(await sales()).toMatchObject([
      { type: "PURCHASE", lastSource: "DIRECT", contact: null },
    ]);
  });

  it("creates the contact of a purchase that arrives after the next invoice", async () => {
    await send(
      invoicePaid({ id: "in_2", reason: "subscription_update", metadata: FROM_POST }),
      invoicePaid({ metadata: FROM_POST })
    );
    expect(await contacts()).toMatchObject([{ externalId: "usr-1" }]);
    expect((await sales())[0]).toMatchObject({
      type: "PURCHASE",
      contact: { externalId: "usr-1" },
      ...BIO_THEN_POST,
    });
  });

  it("does not bring back someone who left, in the renewal nor in a repeated notice", async () => {
    const purchase = invoicePaid({ metadata: FROM_POST });
    await send(purchase);
    await leave("usr-1");
    await send(purchase, invoicePaid({ id: "in_2", reason: "subscription_cycle", metadata: FROM_POST }));
    expect(await contacts()).toEqual([]);
    expect(await sales()).toMatchObject([
      { type: "PURCHASE", contact: null },
      { type: "RENEWAL", contact: null, lastContent: { key: POST_KEY } },
    ]);
  });

  it("adds up the purchase of someone who left before buying, without the person", async () => {
    await leave("usr-1");
    await send(invoicePaid({ metadata: FROM_POST }), invoicePaid({ id: "in_2", reason: "subscription_cycle" }));
    expect(await total()).toBe(9800);
    expect(await contacts()).toEqual([]);
    expect(JSON.stringify(await sales())).not.toMatch(/Maria|maria|usr-1/);
  });

  it.each([
    ["the test link", invoicePaid({ metadata: { utm_source: "teste" } })],
    ["the test mode", invoicePaid({}, { livemode: false })],
  ])("marks a purchase of %s as a test, and its refund too", async (_label, purchase) => {
    await send(purchase, invoicePaymentPaid(), refund("created"), invoicePaid({ id: "in_2", reason: "subscription_cycle" }));
    expect((await sales()).map(({ isTest }) => isTest)).toEqual([true, true, true]);
    expect(await contacts()).toMatchObject([{ isTest: true }]);
  });

  it("reports a refund of a payment it never saw, with nothing but the id", async () => {
    await send(refund("created", { payment_intent: "pi_old" }));
    expect(await sales()).toEqual([]);
    expect(await problems()).toMatchObject([
      { workspaceId: "workspace", source: "SYSTEM", level: "ERROR", payload: { id: "re_1" } },
    ]);
  });

  it("reports a notice in a version it cannot read", async () => {
    await send(
      invoicePaid({}, { api_version: "2025-02-24.acacia" }),
      { ...invoicePaid(), data: { object: { id: "in_9", customer_email: "maria@example.com" } } },
      { id: "evt_thin", object: "v2.core.event", type: "v1.invoice.paid", livemode: true }
    );
    expect(await sales()).toEqual([]);
    const reported = await problems();
    expect(reported).toHaveLength(3);
    expect(JSON.stringify(reported)).not.toContain("maria");
  });

  it("does not look connected when the endpoint sends what it cannot read", async () => {
    await send(
      invoicePaid({}, { api_version: "2025-02-24.acacia" }),
      { id: "evt_thin", object: "v2.core.event", type: "v1.invoice.paid", livemode: true }
    );
    expect((await funnel()).lastStripeEventAt).toBeNull();
  });

  it("answers every event of the settings screen, and ignores the rest", async () => {
    const handled = [
      invoicePaid(),
      invoicePaymentPaid(),
      refund("created"),
      refund("updated"),
      refund("failed"),
      dispute("funds_withdrawn"),
      dispute("funds_reinstated"),
    ];
    expect(handled.map(({ type }) => type)).toEqual([...STRIPE_EVENTS]);
    await send(
      { ...invoicePaid(), type: "customer.created" },
      { ...invoicePaid(), type: "balance.available", data: { object: { object: "balance" } } }
    );
    expect(await sales()).toEqual([]);
    expect(await problems()).toEqual([]);
  });

  it("needs the signing secret, and accepts the two signatures of a secret being replaced", async () => {
    const post = (request: Request) =>
      POST(request, { params: Promise.resolve({ funnelId: "funnel" }) });
    const sign = (secret: string) => signedNotice(invoicePaid(), { secret, header: "stripe-signature" });
    expect((await post(sign("whsec_other"))).status).toBe(401);

    const both = sign(SECRET);
    const [time, signature] = both.headers.get("stripe-signature")!.split(",");
    both.headers.set("stripe-signature", `${time},v1=${"0".repeat(64)},${signature},v0=x`);
    expect((await post(both)).status).toBe(200);

    await state.db.funnel.update({ where: { id: "funnel" }, data: { stripeWebhookSecret: null } });
    expect((await post(sign(SECRET))).status).toBe(404);
  });
});
