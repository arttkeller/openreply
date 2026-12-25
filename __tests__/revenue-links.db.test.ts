/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@/lib/queue/client", () => ({ getRedisConnection: () => ({ eval: async () => 1 }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createLink } from "@/lib/revenue/link-actions";
import { brasiliaDay } from "@/lib/revenue/period";
import { reportContents } from "@/lib/revenue/report";
import { recordSignup } from "@/lib/revenue/signup";
import { recordVisit } from "@/lib/revenue/visits";

const SITE = "https://shop.example";
const FIELDS = { funnelId: "shop", name: "Bio", place: "bio", page: `${SITE}/` };

describe.skipIf(!databaseUrl)("links on a real Postgres", () => {
  let drop: () => Promise<void>;
  const links = () => state.db.content.findMany({ orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    const database = await createTestDatabase("links");
    state.db = database.db;
    drop = database.drop;
    await state.db.user.create({ data: { id: "user" } });
    for (const id of ["workspace", "other"])
      await state.db.workspace.create({ data: { id, name: id, ownerId: "user" } });
    await state.db.funnel.create({
      data: { id: "shop", workspaceId: "workspace", name: "Shop", siteUrl: SITE, siteSecret: "x" },
    });
  });
  afterAll(() => drop?.());
  beforeEach(async () => {
    state.context = { workspaceId: "workspace", role: "OWNER" };
    await state.db.content.deleteMany();
  });

  it("makes each link a content of its own, that gets its arrivals and signups", async () => {
    await createLink(FIELDS);
    await createLink({ ...FIELDS, place: "story", name: "Natal" });
    const [bio, story] = await links();
    expect(bio).toMatchObject({ title: "Bio", source: "INSTAGRAM", channel: "bio" });
    expect(story).toMatchObject({ title: "Natal", source: "INSTAGRAM", channel: "story" });

    const { searchParams } = new URL(bio.linkUrl!);
    const [source, medium, content] = ["source", "medium", "content"].map((name) => searchParams.get(`utm_${name}`));
    await recordVisit({ funnelId: "shop", site: SITE, ip: "203.0.113.1" }, JSON.stringify({ path: "/", source, medium, content }));
    await recordSignup(await state.db.funnel.findUniqueOrThrow({ where: { id: "shop" } }), {
      type: "lead", externalId: "person", occurredAt: new Date().toISOString(), last: { source, medium, content },
    });

    const today = brasiliaDay(Date.now());
    const rows = await reportContents({ funnelId: "shop", currency: "BRL", accountId: null, from: today, to: today, touch: "last" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ content: { id: bio.id, title: "Bio" }, clicks: 1, leads: 1, directs: null });
    expect(await state.db.content.count()).toBe(2);
  });

  it("refuses a member, another workspace and an address that is not on the site", async () => {
    state.context = { workspaceId: "workspace", role: "MEMBER" };
    await expect(createLink(FIELDS)).rejects.toThrow();
    state.context = { workspaceId: "other", role: "OWNER" };
    await expect(createLink(FIELDS)).rejects.toThrow();
    state.context = { workspaceId: "workspace", role: "ADMIN" };
    await expect(createLink({ ...FIELDS, page: "https://other.example/" })).rejects.toThrow();
    await expect(createLink({ ...FIELDS, name: "  " })).rejects.toThrow();
    await expect(createLink({ ...FIELDS, place: "teste" })).rejects.toThrow();
    expect(await links()).toEqual([]);
  });
});
