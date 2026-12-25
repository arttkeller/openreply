/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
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

import { findOrCreateContent } from "@/lib/revenue/content";
import { resolveOrigin } from "@/lib/revenue/origin";

const POST = "18005743815103254";

describe.skipIf(!databaseUrl)("revenue tables on a real Postgres", () => {
  let drop: () => Promise<void>;
  const content = async (utmContent: string) =>
    (await findOrCreateContent("funnel", resolveOrigin({ content: utmContent })!)).id;

  beforeAll(async () => {
    const database = await createTestDatabase("revenue_tables");
    ({ drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user" } });
    await state.db.workspace.create({ data: { id: "workspace", name: "Shop", ownerId: "user" } });
    await state.db.instagramAccount.create({
      data: { id: "account", workspaceId: "workspace", instagramId: "ig", username: "shop", accessToken: "token" },
    });
    await state.db.funnel.create({
      data: {
        id: "funnel",
        workspaceId: "workspace",
        name: "Shop",
        siteUrl: "https://shop.example",
        siteSecret: "encrypted",
        instagramAccountId: "account",
      },
    });
  });
  afterAll(() => drop());

  it("keeps one content per origin, even when many notices arrive at once", async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, () => content(`ig-${POST}`)));
    expect(new Set(ids).size).toBe(1);
    expect(await state.db.content.findMany()).toMatchObject([
      { source: "INSTAGRAM", channel: "dm", key: `ig-${POST}`, title: `ig-${POST}`, externalIds: [POST] },
    ]);
    expect(await content("ad-relogio")).not.toBe(ids[0]);
  });

  it("recognizes a post by any of its ids", async () => {
    const original = await content(`ig-${POST}`);
    await state.db.content.update({
      where: { id: original },
      data: { externalIds: { push: "17900000000000001" } },
    });
    expect(await content("ig-17900000000000001")).toBe(original);
    // A paid link to the same post is another content, or the two would mix.
    const paid = resolveOrigin({ medium: "paid", content: `ig-${POST}` })!;
    expect((await findOrCreateContent("funnel", paid)).id).not.toBe(original);
    expect(await content(`ig-${POST}`)).toBe(original);
  });

  it("deletes no sale with the Instagram account, the contact or the content", async () => {
    const contentId = await content(`ig-${POST}`);
    const origin = {
      firstSource: "INSTAGRAM",
      firstContentId: contentId,
      lastSource: "INSTAGRAM",
      lastContentId: contentId,
    } as const;
    const contact = await state.db.contact.create({
      data: { funnelId: "funnel", externalId: "person", ...origin },
    });
    await state.db.conversion.create({
      data: {
        funnelId: "funnel",
        contactId: contact.id,
        type: "PURCHASE",
        provider: "stripe",
        externalId: "in_1",
        amountCents: 4900,
        currency: "BRL",
        occurredAt: new Date(),
        ...origin,
      },
    });

    await state.db.contentMetric.create({ data: { contentId, date: new Date("2026-12-20"), views: 10 } });
    await state.db.visit.create({ data: { funnelId: "funnel", contentId, date: new Date("2026-12-20"), path: "/", source: "INSTAGRAM" } });
    const kept = () =>
      Promise.all([
        state.db.contact.findMany(), state.db.conversion.findMany(), state.db.contentMetric.findMany(),
        state.db.visit.findMany(), state.db.content.findMany({ orderBy: { id: "asc" } }),
      ]);
    const before = await kept();
    await state.db.instagramAccount.delete({ where: { id: "account" } });
    expect(await kept()).toEqual(before);
    await state.db.contact.delete({ where: { id: contact.id } });
    await state.db.content.delete({ where: { id: contentId } });

    expect(await state.db.funnel.findMany()).toMatchObject([{ instagramAccountId: null }]);
    expect(await state.db.conversion.findMany()).toMatchObject([
      { amountCents: 4900, contactId: null, lastSource: "INSTAGRAM", lastContentId: null },
    ]);
  });

  it("goes away with the workspace", async () => {
    await state.db.workspace.delete({ where: { id: "workspace" } });
    expect(await state.db.conversion.count()).toBe(0);
  });
});
