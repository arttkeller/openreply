/** Skipped without TEST_DATABASE_URL (see tracked-link-order.db.test.ts). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, databaseUrl } from "./helpers/test-database";

const state = vi.hoisted(() => ({
  db: undefined as unknown as import("../app/generated/prisma/client").PrismaClient,
  user: null as { id: string; email: string } | null,
  send: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({
  get prisma() {
    return state.db;
  },
}));
vi.mock("next-auth", () => ({
  default: () => ({
    auth: async () => (state.user ? { user: state.user } : null),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/queue/client", () => ({ getDMQueue: () => ({ getJobCounts: async () => ({}) }) }));
vi.mock("@/lib/ops/worker-health", () => ({
  getWorkerHealth: async () => null,
  getWorkerAlerts: async () => [],
}));
vi.mock("@/lib/instagram/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instagram/provider")>()),
  createInstagramContext: async () => {
    throw new Error("No Instagram in this test");
  },
  sendDirectMessage: state.send,
}));

import { GET as readStats } from "@/app/api/dashboard/stats/route";
import { DELETE, GET as readTeam, PATCH, POST } from "@/app/api/workspace/members/route";
import { POST as acceptInvitation } from "@/app/api/workspace/invitations/accept/route";
import { getCurrentWorkspaceId } from "@/lib/auth";
import { createOAuthState } from "@/lib/meta/oauth";
import { openWorkspace, readOpenWorkspace } from "@/lib/workspace-actions";
import { getCurrentWorkspaceContext } from "@/lib/workspace-access";

const ROOT = path.join(__dirname, "..");
const API = path.join(ROOT, "app", "api");
const filesIn = (folder: string, name: RegExp) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .filter((file) => name.test(file) && !file.includes("generated"))
    .map((file) => `${folder}/${file.replaceAll("\\", "/")}`);

/** Machines call these, each with a key of its own. */
const FOR_MACHINES = /^(auth|cron|health|webhook|revenue\/(ingest|stripe|visits)|(connect|zernio)\/webhook)(\/|$)/;
/** The person's own invitations. */
const OWN = ["workspace/invitations/accept POST"];
const OPEN_TO_VIEWERS = ["dashboard/stats GET", "instagram/accounts GET", "instagram/overview GET"];

const signIn = (id: string) => {
  state.user = { id, email: `${id}@example.com` };
};
const send = async (handler: (request: NextRequest) => Promise<Response>, method: string, body?: unknown) => {
  const response = await handler(
    new NextRequest("http://localhost/api", { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  );
  return { status: response.status, body: await response.json() };
};
const member = (userId: string, workspaceId = "agency") =>
  state.db.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
const roles = async () =>
  Object.fromEntries(
    (await state.db.workspaceMember.findMany({ where: { workspaceId: "agency" } })).map((row) => [row.userId, row.role])
  );

describe.skipIf(!databaseUrl)("who may do what in a workspace, on a real Postgres", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
    vi.stubEnv("NEXTAUTH_SECRET", "only-for-this-test-0123");
    vi.stubEnv("NEXTAUTH_URL", "http://localhost");
    vi.stubEnv("CRON_SECRET", "cron");
    const database = await createTestDatabase("workspace_access");
    ({ drop } = database);
    state.db = database.db;
  });
  afterAll(() => drop());

  beforeEach(async () => {
    state.send.mockReset();
    vi.stubEnv("ALLOWED_EMAILS", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await state.db.workspace.deleteMany();
    await state.db.user.deleteMany();
    await state.db.user.createMany({
      data: ["owner", "admin", "member", "viewer"].map((id) => ({ id, email: `${id}@example.com` })),
    });
    await state.db.workspace.create({
      data: {
        id: "agency",
        name: "Agency",
        ownerId: "owner",
        members: {
          create: (["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const).map((role) => ({
            id: `m-${role.toLowerCase()}`,
            userId: role.toLowerCase(),
            role,
          })),
        },
        instagramAccounts: {
          create: { id: "account", instagramId: "ig", username: "shop", accessToken: "" },
        },
      },
    });
  });

  /** Calls every route that has a person behind it, and returns the ones that refused. */
  async function refusals() {
    const asked: string[] = [];
    const refused: string[] = [];
    const query = new URLSearchParams({ state: createOAuthState("agency"), code: "code" });
    for (const file of filesIn("app/api", /route\.ts$/)) {
      const route = file.replace("app/api/", "").replace("/route.ts", "");
      if (FOR_MACHINES.test(route)) continue;
      const handlers = await import(path.join(API, route, "route.ts"));
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((name) => name in handlers)) {
        const name = `${route} ${method}`;
        if (OWN.includes(name)) continue;
        asked.push(name);
        const response: Response = await handlers[method](
          new NextRequest(`http://localhost/api/${route}?${query}`, {
            method,
            ...(method === "GET"
              ? {}
              : {
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ instagramAccountId: "account", recipientId: "person", text: "hi" }),
                }),
          }),
          { params: Promise.resolve({ id: "conversation" }) }
        );
        const isForbidden = response.headers.get("location")?.includes("instagram=forbidden");
        if ([401, 403].includes(response.status) || isForbidden) refused.push(name);
      }
    }
    return { asked, refused };
  }

  it("closes every route to who only reads, but the ones that show sums", async () => {
    signIn("viewer");
    const { asked, refused } = await refusals();
    expect(asked).toContain("instagram/conversations POST");
    expect(asked.filter((name) => !refused.includes(name)).sort()).toEqual(OPEN_TO_VIEWERS);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("refuses nothing to the owner, so the test above reaches the routes", async () => {
    signIn("owner");
    expect((await refusals()).refused).toEqual([]);
  });

  it("closes every server action of the workspace to who only reads", async () => {
    signIn("viewer");
    const files = filesIn("lib", /\.ts$/).filter((file) =>
      readFileSync(path.join(ROOT, file), "utf8").startsWith('"use server"')
    );
    // The language and the open workspace are the person's own choices.
    const shared = files.filter((file) => !["lib/i18n/actions.ts", "lib/workspace-actions.ts"].includes(file));
    expect(shared).toContain("lib/revenue/contact-actions.ts");
    for (const file of shared)
      for (const [name, action] of Object.entries(await import(path.join(ROOT, file))))
        await expect((action as (...values: unknown[]) => Promise<unknown>)("id", true), `${file} ${name}`).rejects.toThrow(
          "Only"
        );
  });

  it("shows the sums of the dashboard without the people to who only reads", async () => {
    await state.db.automation.create({
      data: { id: "campaign", workspaceId: "agency", instagramAccountId: "account", name: "Launch", dmMessage: "Hi" },
    });
    await state.db.dmLog.create({
      data: {
        workspaceId: "agency",
        instagramAccountId: "account",
        automationId: "campaign",
        commentId: "comment",
        commenterId: "person-id",
        commenterName: "maria.silva",
        commentText: "my phone is 555",
        status: "SENT",
      },
    });

    signIn("member");
    const full = await send(readStats, "GET");
    expect(JSON.stringify(full.body)).toContain("maria.silva");

    signIn("viewer");
    const { status, body } = await send(readStats, "GET");
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ totalDMs: 1, contactsCount: 1, recentLogs: null });
    expect(JSON.stringify(body)).not.toMatch(/maria\.silva|person-id|555/);
  });

  describe("with more than one workspace", () => {
    beforeEach(async () => {
      await state.db.workspace.create({
        data: { id: "own", name: "Own", ownerId: "viewer", members: { create: { userId: "viewer", role: "OWNER" } } },
      });
      signIn("viewer");
    });
    const opened = async () => (await getCurrentWorkspaceContext())?.workspaceId;

    it("opens the oldest one until the person chooses, and then the chosen one everywhere", async () => {
      expect(await opened()).toBe("agency");
      expect(await getCurrentWorkspaceId()).toBeNull();
      await openWorkspace("own");
      expect(await opened()).toBe("own");
      expect(await readOpenWorkspace()).toBe("own");
      expect(await getCurrentWorkspaceId()).toBe("own");
      await openWorkspace("agency");
      expect(await opened()).toBe("agency");
    });

    it("does not open a workspace of someone else", async () => {
      await state.db.workspace.create({ data: { id: "other", name: "Other", ownerId: "admin" } });
      await expect(openWorkspace("other")).rejects.toThrow();
      expect(await opened()).toBe("agency");
      state.user = null;
      await expect(openWorkspace("own")).rejects.toThrow();
      expect(await readOpenWorkspace()).toBeNull();
    });

    it("goes back to the one that is left when the person leaves the open one", async () => {
      await openWorkspace("agency");
      signIn("owner");
      expect((await send(DELETE, "DELETE", { memberId: "m-viewer" })).status).toBe(200);
      signIn("viewer");
      expect(await opened()).toBe("own");
    });

    it("does not change the open one when someone else adds the person to another", async () => {
      await openWorkspace("own");
      await state.db.workspaceMember.deleteMany({ where: { userId: "viewer", workspaceId: "agency" } });
      signIn("owner");
      await send(POST, "POST", { workspaceId: "agency", email: "viewer@example.com", role: "ADMIN" });
      signIn("viewer");
      expect(await opened()).toBe("own");
      expect((await member("viewer"))?.role).toBe("ADMIN");
    });
  });

  describe("the team", () => {
    it("invites someone to read only", async () => {
      signIn("admin");
      const { status, body } = await send(POST, "POST", { workspaceId: "agency", email: "Client@Example.com", role: "VIEWER" });
      expect(status).toBe(200);
      expect(body.data.invitations).toMatchObject([{ email: "client@example.com", role: "VIEWER" }]);

      const { token } = await state.db.workspaceInvitation.findFirstOrThrow();
      await state.db.user.create({ data: { id: "client", email: "client@example.com" } });
      await state.db.workspace.create({
        data: { id: "c", name: "C", ownerId: "client", members: { create: { userId: "client" } } },
      });
      signIn("client");
      expect((await send(acceptInvitation, "POST", { token })).status).toBe(200);
      expect(await getCurrentWorkspaceContext()).toMatchObject({ workspaceId: "agency", role: "VIEWER" });
    });

    it("says so when the server does not let the invited address sign in", async () => {
      vi.stubEnv("ALLOWED_EMAILS", "owner@example.com");
      signIn("owner");
      const { status, body } = await send(POST, "POST", { workspaceId: "agency", email: "client@example.com", role: "VIEWER" });
      expect(status).toBe(400);
      expect(body.code).toBe("email_not_allowed");
      expect(await state.db.workspaceInvitation.count()).toBe(0);
    });

    it("does not invite to the workspace that another tab opened", async () => {
      await state.db.workspace.create({
        data: { id: "second", name: "Second", ownerId: "owner", members: { create: { userId: "owner" } } },
      });
      signIn("owner");
      const { workspaceId } = (await send(readTeam, "GET")).body.data;
      await openWorkspace("second");
      expect((await send(POST, "POST", { workspaceId, email: "member@example.com", role: "VIEWER" })).status).toBe(409);
      expect(await state.db.workspaceMember.count({ where: { workspaceId: "second" } })).toBe(1);
    });

    it("hides the team from who only reads", async () => {
      signIn("viewer");
      expect((await send(readTeam, "GET")).status).toBe(403);
    });

    it("never takes the workspace from the owner with an invitation, a role or a removal", async () => {
      signIn("admin");
      await send(POST, "POST", { workspaceId: "agency", email: "owner@example.com", role: "VIEWER" });
      expect((await send(PATCH, "PATCH", { memberId: "m-owner", role: "MEMBER" })).status).toBe(400);
      expect((await send(DELETE, "DELETE", { memberId: "m-owner" })).status).toBe(400);
      await state.db.workspaceInvitation.create({
        data: {
          workspaceId: "agency",
          email: "owner@example.com",
          token: "old",
          invitedByUserId: "admin",
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      signIn("owner");
      await send(acceptInvitation, "POST", { token: "old" });
      expect(await roles()).toEqual({ owner: "OWNER", admin: "ADMIN", member: "MEMBER", viewer: "VIEWER" });
    });

    const ownerId = async () => (await state.db.workspace.findUniqueOrThrow({ where: { id: "agency" } })).ownerId;

    it("gives the workspace to another member, and keeps the old owner as an admin", async () => {
      signIn("owner");
      const { status, body } = await send(PATCH, "PATCH", { memberId: "m-member", role: "OWNER" });
      expect(status).toBe(200);
      expect(body.data.currentUserRole).toBe("ADMIN");
      expect(await ownerId()).toBe("member");
      expect(await roles()).toEqual({ owner: "ADMIN", admin: "ADMIN", member: "OWNER", viewer: "VIEWER" });

      expect((await send(PATCH, "PATCH", { memberId: "m-owner", role: "OWNER" })).status).toBe(403);
      // The campaigns and the sales are gone with the account of the owner, so it is the new one that counts.
      await state.db.user.delete({ where: { id: "owner" } });
      expect(await state.db.instagramAccount.count()).toBe(1);
    });

    it("gives the workspace only to someone who is in it, and only once", async () => {
      signIn("admin");
      expect((await send(PATCH, "PATCH", { memberId: "m-admin", role: "OWNER" })).status).toBe(403);

      signIn("owner");
      await state.db.workspace.create({
        data: { id: "other", name: "Other", ownerId: "admin", members: { create: { id: "m-far", userId: "admin" } } },
      });
      for (const memberId of ["m-far", "m-owner", "nobody"])
        expect((await send(PATCH, "PATCH", { memberId, role: "OWNER" })).status).toBe(400);
      expect(await ownerId()).toBe("owner");

      const both = await Promise.allSettled(
        ["m-admin", "m-member"].map((memberId) => send(PATCH, "PATCH", { memberId, role: "OWNER" }))
      );
      expect(both.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      expect(Object.values(await roles()).filter((role) => role === "OWNER")).toHaveLength(1);
      expect((await member(await ownerId()))?.role).toBe("OWNER");
    });
  });
});
