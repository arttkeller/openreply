/**
 * Robot clicks are stored but counted nowhere, tested against a real Postgres.
 * Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts).
 */
import { NextRequest } from "next/server";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  work: [] as unknown[],
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => ({ set: async () => "OK" }),
}));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: () => true,
  hasWorkspaceRole: () => true,
  getCurrentWorkspaceContext: async () => ({ workspaceId: "workspace", userId: "user", role: "OWNER" }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => state.work.push(task()),
}));

import { GET as campaigns } from "../app/api/automations/route";
import { GET as dashboard } from "../app/api/dashboard/stats/route";
import { GET as openLink } from "../app/r/[slug]/route";
import { getCampaignReportBySlug } from "../lib/reports/data";

const POST = "17900000000000001";
let sql: Client;
let drop: () => Promise<void>;

const get = (url: string, userAgent = "Instagram 360.0") =>
  new NextRequest(url, { headers: { "user-agent": userAgent } });

async function click(query: string, userAgent?: string) {
  await openLink(get(`https://openreply.test/r/slug${query}`, userAgent), {
    params: Promise.resolve({ slug: "slug" }),
  });
  await Promise.all(state.work);
}

describe.skipIf(!databaseUrl)("robot clicks on a real Postgres", () => {
  beforeAll(async () => {
    const database = await createTestDatabase("robot_clicks");
    ({ sql, drop } = database);
    state.db = database.db;
    await state.db.user.create({ data: { id: "user", email: "clicks@example.test" } });
    await state.db.workspace.create({
      data: { id: "workspace", name: "Clicks", ownerId: "user" },
    });
    await state.db.instagramAccount.create({
      data: { id: "account", workspaceId: "workspace", instagramId: "ig", username: "clicks", accessToken: "token" },
    });
    await state.db.automation.create({
      data: {
        id: "campaign",
        workspaceId: "workspace",
        instagramAccountId: "account",
        name: "Clicks",
        matchAnyPost: true,
        keywords: ["LINK"],
        dmMessage: "Here",
        reportShareSlug: "share",
        trackedLinks: {
          create: {
            workspaceId: "workspace",
            slug: "slug",
            destinationUrl: "https://example.com/offer",
          },
        },
      },
    });
  });

  afterAll(() => drop());

  it("stores the post, and counts the person but not the robots", async () => {
    const recipient = "AbCdEfGhIjKlMnOpQrSt_-";
    await click(`?r=${recipient}&p=${POST}`);
    await click("?r=robotRobotRobotRobot_-", "facebookexternalhit/1.1");
    await click("?r=secondSecondSecondSe_-", "Mozilla/5.0 (compatible; Googlebot/2.1)");

    const stored = await state.db.linkClick.findMany({ orderBy: { createdAt: "asc" } });
    expect(stored.map(({ isBot, mediaId }) => [isBot, mediaId])).toEqual([
      [false, POST],
      [true, null],
      [true, null],
    ]);

    const list = await (await campaigns(get("https://openreply.test/api/automations"))).json();
    expect(list.data[0].analytics.clicks).toBe(1);
    const stats = await (await dashboard(get("https://openreply.test/api/dashboard/stats"))).json();
    expect(JSON.stringify(stats)).toContain('"clicksThisMonth":1');
    expect((await getCampaignReportBySlug("share"))?.metrics.clicks).toBe(1);
  });

  it("still accepts rows written by the version before this migration", async () => {
    const link = await state.db.trackedLink.findUniqueOrThrow({ where: { slug: "slug" } });
    await sql.query(
      `INSERT INTO "LinkClick" ("id","workspaceId","automationId","instagramAccountId","trackedLinkId")
       VALUES ('old','workspace','campaign','account',$1)`,
      [link.id]
    );
    await sql.query(
      `INSERT INTO "DmLog" ("id","workspaceId","automationId","instagramAccountId","commenterId","commentText","commentId","updatedAt")
       VALUES ('old','workspace','campaign','account','person','LINK','comment',now())`
    );
    expect(await state.db.linkClick.findUnique({ where: { id: "old" } })).toMatchObject({
      isBot: false,
      mediaId: null,
    });
    expect(await state.db.dmLog.findUnique({ where: { id: "old" } })).toMatchObject({
      mediaId: null,
    });
  });
});
