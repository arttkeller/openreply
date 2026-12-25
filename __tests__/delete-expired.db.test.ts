/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));

import { GET } from "@/app/api/cron/delete-expired/route";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const run = (secret = "cron") =>
  GET(new NextRequest("http://localhost/api/cron/delete-expired", { headers: { authorization: `Bearer ${secret}` } }));

describe.skipIf(!databaseUrl)("retention on a real Postgres", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    vi.stubEnv("CRON_SECRET", "cron");
    const database = await createTestDatabase("delete_expired");
    ({ drop } = database);
    state.db = database.db;
    const { db } = state;
    const workspaceId = "workspace";
    await db.user.create({ data: { id: "user" } });
    await db.workspace.create({ data: { id: workspaceId, name: "Shop", ownerId: "user" } });
    await db.webhookEvent.createMany({
      data: [
        { id: "old", payload: {}, createdAt: daysAgo(91), workspaceId, status: "PROCESSED" },
        { id: "old-failure", payload: {}, createdAt: daysAgo(91), status: "FAILED" },
        { id: "recent", payload: {}, createdAt: daysAgo(89), workspaceId },
      ],
    });
    const failure = { source: "SYSTEM" as const, message: "x", payload: { bodyPreview: "{" } };
    await db.operationalEvent.createMany({
      data: [
        { ...failure, id: "old-excerpt", createdAt: daysAgo(91) },
        { ...failure, id: "recent-excerpt", createdAt: daysAgo(89) },
        { ...failure, id: "old-event", createdAt: daysAgo(91), payload: { username: "shop" } },
      ],
    });
    for (const id of ["shop", "other"])
      await db.funnel.create({ data: { id, workspaceId, name: id, siteUrl: "https://shop.example", siteSecret: "x" } });
    await db.conversion.create({
      data: {
        funnelId: "shop", type: "PURCHASE", provider: "stripe", externalId: "in_sold", currency: "BRL",
        occurredAt: daysAgo(400), firstSource: "DIRECT", lastSource: "DIRECT",
      },
    });
    await db.stripePayment.createMany({
      data: [
        { funnelId: "shop", invoiceId: "in_sold", paymentRef: "pi_1", createdAt: daysAgo(400) },
        { funnelId: "other", invoiceId: "in_sold", paymentRef: "pi_1", createdAt: daysAgo(400) },
        { funnelId: "shop", invoiceId: "in_unsold", paymentRef: "pi_2", createdAt: daysAgo(91) },
        { funnelId: "shop", invoiceId: "in_waiting", paymentRef: "pi_3", createdAt: daysAgo(89) },
      ],
    });
    await db.instagramAccount.create({ data: { id: "account", workspaceId, instagramId: "ig", username: "shop", accessToken: "" } });
    await db.automation.create({
      data: { id: "campaign", workspaceId, instagramAccountId: "account", name: "x", dmMessage: "x", keywords: [] },
    });
    await db.trackedLink.create({
      data: { id: "link", workspaceId, automationId: "campaign", slug: "slug", destinationUrl: "https://shop.example" },
    });
    const click = {
      workspaceId, automationId: "campaign", instagramAccountId: "account", trackedLinkId: "link",
      mediaId: "1", recipientHash: "person", ipHash: "address",
    };
    await db.linkClick.createMany({
      data: [{ ...click, id: "old", createdAt: daysAgo(366) }, { ...click, id: "recent", createdAt: daysAgo(364) }],
    });
    const visit = { funnelId: "shop", date: daysAgo(0), path: "/", source: "DIRECT" as const };
    await db.visit.createMany({
      data: [
        { ...visit, id: "old", visitorId: "gone", arrivedAt: daysAgo(366) },
        { ...visit, id: "older", visitorId: "back", arrivedAt: daysAgo(366) },
        { ...visit, id: "recent", visitorId: "back", arrivedAt: daysAgo(364) },
      ],
    });
    const contact = { funnelId: "shop", firstSource: "DIRECT" as const, lastSource: "DIRECT" as const };
    await db.contact.createMany({
      data: [
        { ...contact, externalId: "back", visitorId: "back", createdAt: daysAgo(366) },
        { ...contact, externalId: "gone", visitorId: "gone", createdAt: daysAgo(366) },
        // It can still arrive with the code.
        { ...contact, externalId: "new", visitorId: "new", createdAt: daysAgo(10) },
      ],
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await drop();
  });

  it("refuses a call without the secret", async () => {
    expect((await run("guess")).status).toBe(401);
    expect(await state.db.webhookEvent.count()).toBe(3);
  });

  it("deletes what passed its term and keeps the rest, also when it runs again", async () => {
    expect(await (await run()).json()).toMatchObject({ data: { webhookEvents: 2, excerpts: 1, stripePayments: 2, linkClicks: 1, visits: 2 } });
    expect(await (await run()).json()).toMatchObject({ data: { webhookEvents: 0, excerpts: 0, stripePayments: 0, linkClicks: 0, visits: 0 } });

    expect((await state.db.webhookEvent.findMany()).map(({ id }) => id)).toEqual(["recent"]);
    const events = await state.db.operationalEvent.findMany({ orderBy: { id: "asc" } });
    expect(events.map(({ id }) => id)).toEqual(["old-event", "recent-excerpt"]);
    const payments = await state.db.stripePayment.findMany({ orderBy: { invoiceId: "asc" } });
    expect(payments.map(({ funnelId, invoiceId }) => [funnelId, invoiceId])).toEqual([["shop", "in_sold"], ["shop", "in_waiting"]]);
    // The click still counts for the post. It no longer says who clicked.
    expect(await state.db.linkClick.findMany({ orderBy: { id: "asc" } })).toMatchObject([
      { id: "old", mediaId: "1", recipientHash: null, ipHash: null },
      { id: "recent", mediaId: "1", recipientHash: "person", ipHash: "address" },
    ]);
    const visits = await state.db.visit.findMany({ orderBy: { id: "asc" } });
    expect(visits.map(({ id, visitorId, arrivedAt }) => [id, visitorId, arrivedAt !== null])).toEqual([
      ["old", null, false], ["older", null, false], ["recent", "back", true],
    ]);
    const contacts = await state.db.contact.findMany({ orderBy: { externalId: "asc" } });
    expect(contacts.map(({ externalId, visitorId }) => [externalId, visitorId])).toEqual([["back", "back"], ["gone", null], ["new", "new"]]);
  });
});
