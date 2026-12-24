import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, mockPrisma, session, meta } = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const db = { accounts: [] as Row[], connection: null as Row | null, role: "OWNER" as string | null };
  const rules: Record<string, (value: unknown, limit: never) => boolean> = {
    in: (value, list: unknown[]) => list.includes(value),
    not: (value, other) => value !== other,
    lte: (value, limit: Date) => value instanceof Date && value <= limit,
    gt: (value, limit: Date) => value instanceof Date && value > limit,
  };
  const matches = (row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([field, value]) => {
      if (field === "OR") return (value as Row[]).some((option) => matches(row, option));
      if (!value || typeof value !== "object") return row[field] === value;
      return Object.entries(value).every(([rule, limit]) => rules[rule](row[field], limit as never));
    });
  const mockPrisma = {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    connectConnection: {
      findUnique: vi.fn(async () => db.connection),
      findUniqueOrThrow: vi.fn(async () => db.connection!),
      update: vi.fn(async ({ data }: { data: Row }) => Object.assign(db.connection!, data)),
    },
    instagramAccount: {
      findUnique: vi.fn(async ({ where }: { where: Row }) => db.accounts.find((row) => matches(row, where)) ?? null),
      findMany: vi.fn(async ({ where }: { where: Row }) => db.accounts.filter((row) => matches(row, where))),
      create: vi.fn(async ({ data }: { data: Row }) => db.accounts.push({ id: "created", ...data })),
      update: vi.fn(async ({ where, data }: { where: Row; data: Row }) =>
        Object.assign(db.accounts.find((row) => matches(row, where))!, data)),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const rows = db.accounts.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      }),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    operationalEvent: { create: vi.fn(async () => ({})) },
    workspace: { updateMany: vi.fn(async () => ({ count: 0 })) },
    workspaceMember: { findFirst: vi.fn(async () => (db.role ? { role: db.role } : null)) },
  };
  return {
    db, mockPrisma,
    session: { userId: "user" as string | null },
    meta: { refreshLongLivedToken: vi.fn(), getLongLivedToken: vi.fn(), getUserInfo: vi.fn(), subscribe: vi.fn() },
  };
});
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: (role: string) => role !== "MEMBER",
  getCurrentWorkspaceContext: async () =>
    session.userId ? { workspaceId: "workspace", role: db.role } : null,
}));
vi.mock("@/lib/meta/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meta/client")>()),
  refreshLongLivedToken: meta.refreshLongLivedToken,
  getLongLivedToken: meta.getLongLivedToken,
  getUserInfo: meta.getUserInfo,
  subscribeInstagramAccountToWebhooks: meta.subscribe,
}));
vi.mock("@/lib/meta/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meta/oauth")>()),
  exchangeCodeForToken: async () => ({ accessToken: "short", userId: "app-scoped" }),
}));

import { GET as callback } from "@/app/api/connect/callback/route";
import { GET as refreshTokens } from "@/app/api/cron/refresh-tokens/route";
import { GET as metaCallback } from "@/app/api/instagram/callback/route";
import { GET as connect } from "@/app/api/instagram/connect/route";
import { createInstagramContext, type ProviderAccount } from "@/lib/instagram/provider";
import { createOAuthState, decryptToken, encryptToken } from "@/lib/meta/oauth";

const BASE = "https://open.example";
const SECRET = "s".repeat(43);
const AUTHORIZE = "https://www.instagram.com/oauth/authorize?client_id=connect";
const expires = new Date("2027-01-02T00:00:00Z");
const remoteAccount = {
  accountId: "app-scoped", professionalId: "ig", username: "shop", name: "Shop", status: "ACTIVE",
  tokenExpiresAt: null, grantedScopes: ["instagram_business_manage_messages", "instagram_business_manage_comments"],
};

const fetchMock = vi.fn();
const remote = { accounts: [remoteAccount] as Record<string, unknown>[], login: {} as unknown, status: 200 };

const start = (query = "", headers = {}) =>
  connect(new NextRequest(`${BASE}/api/instagram/connect${query}`, { headers }));
const back = (params: Record<string, string> = {}, handler = callback) =>
  handler(new NextRequest(`${BASE}/api/connect/callback?${new URLSearchParams({
    state: createOAuthState("workspace"), instagram: "connected", account: "app-scoped", ...params,
  })}`));
const goesTo = (response: Response) => response.headers.get("location")!.replace(BASE, "");

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-with-enough-length");
  vi.stubEnv("NEXTAUTH_URL", BASE);
  vi.stubEnv("INSTAGRAM_APP_ID", "own-app");
  vi.stubEnv("INSTAGRAM_APP_SECRET", "own-secret");
  vi.stubEnv("CRON_SECRET", "cron");
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockPrisma.$transaction.mockImplementation((action: (tx: unknown) => unknown) => action(mockPrisma));
  Object.assign(remote, { accounts: [remoteAccount], login: { authorizeUrl: AUTHORIZE, callbackSecret: SECRET }, status: 200 });
  fetchMock.mockImplementation(async (input: URL) =>
    remote.status === 200
      ? Response.json(input.pathname.endsWith("/connect") ? remote.login : { data: remote.accounts })
      : Response.json({ error: { code: "x", message: "Refused" } }, { status: remote.status }));
  vi.stubGlobal("fetch", fetchMock);
  session.userId = "user";
  db.role = "OWNER";
  db.connection = { workspaceId: "workspace", apiKey: encryptToken("connect-key"), webhookSecret: null };
  db.accounts = [{
    id: "local", workspaceId: "workspace", instagramId: "ig", username: "old-name", name: null, provider: "META",
    accessToken: encryptToken("meta-token"), tokenExpiresAt: expires, webhookSubscribed: true,
    zernioAccountId: null, connectAccountId: null,
  }];
});

describe("starting the login", () => {
  it("opens Connect and stores the events secret before leaving", async () => {
    const response = await start();
    expect(response.headers.get("location")).toBe(AUTHORIZE);
    expect(db.connection!.webhookSecret).not.toContain(SECRET);
    expect(decryptToken(String(db.connection!.webhookSecret))).toBe(SECRET);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://connect.blackai.dev/api/v1/instagram/connect");
    expect(init.headers.Authorization).toBe("Bearer connect-key");
    const { returnUrl, ...body } = JSON.parse(init.body);
    expect(body).toEqual({
      callbackUrl: `${BASE}/api/connect/webhook/workspace`, callbackName: "OpenReply",
      permissions: ["insights", "publish"], rotateCallbackSecret: true,
    });
    expect(returnUrl).toMatch(/^https:\/\/open\.example\/api\/connect\/callback\?state=[\w.-]+$/);
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
  });

  it("sends the person to the settings when there is no key", async () => {
    db.connection = null;
    expect(goesTo(await start())).toBe("/settings?instagram=connect_key");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ignores a click that comes from another site", async () => {
    for (const site of ["cross-site", "same-site"])
      expect(goesTo(await start("", { "sec-fetch-site": site }))).toBe("/settings");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await start("", { "sec-fetch-site": "same-origin" })).headers.get("location")).toBe(AUTHORIZE);
  });

  it.each([
    [401, "invalid_key"], [403, "missing_scope"], [429, "busy"],
    // Connect may have changed the events secret before failing.
    [503, "start_failed"],
  ])("explains a failure of Connect with HTTP %i", async (status, reason) => {
    remote.status = status;
    expect(goesTo(await start())).toBe(`/settings?instagram=connect_failed&reason=${reason}`);
    expect(db.connection!.webhookSecret).toBeNull();
  });

  it.each([
    ["an address outside Instagram", { authorizeUrl: "https://evil.example/oauth", callbackSecret: SECRET }],
    ["no events secret", { authorizeUrl: AUTHORIZE }],
  ])("does not leave with %s", async (_name, login) => {
    remote.login = login;
    expect(goesTo(await start())).toBe("/settings?instagram=connect_failed&reason=start_failed");
    expect(db.connection!.webhookSecret).toBeNull();
  });

  it("keeps the direct Meta login as a way back, for owners and admins only", async () => {
    expect((await start("?provider=meta")).headers.get("location")).toContain("client_id=own-app");
    expect(fetchMock).not.toHaveBeenCalled();
    db.role = "MEMBER";
    expect(goesTo(await start("?provider=meta"))).toBe("/settings?instagram=forbidden");
    expect(goesTo(await start())).toBe("/settings?instagram=forbidden");
  });
});

describe("coming back from the login", () => {
  it("moves the same account to Connect and touches nothing else", async () => {
    const before = { ...db.accounts[0] };
    expect(goesTo(await back())).toBe("/dashboard?connected=true");
    expect(db.accounts).toEqual([{
      ...before, provider: "CONNECT", connectAccountId: "app-scoped", webhookSubscribed: true,
      username: "shop", name: "Shop",
    }]);
    expect(mockPrisma.instagramAccount.create).not.toHaveBeenCalled();
    expect(mockPrisma.instagramAccount.delete).not.toHaveBeenCalled();
    expect(mockPrisma.instagramAccount.deleteMany).not.toHaveBeenCalled();
  });

  it("adds an account that OpenReply did not have", async () => {
    db.accounts = [];
    await back();
    expect(db.accounts).toEqual([expect.objectContaining({
      workspaceId: "workspace", instagramId: "ig", connectAccountId: "app-scoped", provider: "CONNECT",
      username: "shop", accessToken: "", webhookSubscribed: true,
    })]);
  });

  it("keeps the current name when Connect does not have it", async () => {
    remote.accounts = [{ ...remoteAccount, username: null, name: null }];
    await back();
    expect(db.accounts[0]).toMatchObject({ provider: "CONNECT", username: "old-name" });
  });

  it.each([
    ["the person cancelled", { instagram: "cancelled" }, "/settings?instagram=denied"],
    ["Instagram refused", { instagram: "error", reason: "permissions" }, "/settings?instagram=connect_failed&reason=permissions"],
    ["the state is wrong", { state: "forged.state" }, "/settings?instagram=invalid"],
    ["the account is not in the list of the key", { account: "someone-else" }, "/settings?instagram=connect_failed&reason=account_missing"],
  ])("changes nothing when %s", async (_name, params, destination) => {
    const before = structuredClone(db.accounts);
    expect(goesTo(await back(params))).toBe(destination);
    expect(db.accounts).toEqual(before);
  });

  it("does not switch an account that did not allow comments", async () => {
    db.accounts[0].connectAccountId = "app-scoped";
    remote.accounts = [{ ...remoteAccount, grantedScopes: ["instagram_business_manage_messages"] }];
    expect(goesTo(await back())).toBe("/settings?instagram=connect_failed&reason=comments");
    expect(db.accounts[0]).toMatchObject({ provider: "META", webhookSubscribed: true });
  });

  it("shows that an account already on Connect lost the comments, until the next login", async () => {
    await back();
    remote.accounts = [{ ...remoteAccount, grantedScopes: ["instagram_business_manage_messages"] }];
    expect(goesTo(await back())).toBe("/settings?instagram=connect_failed&reason=comments");
    expect(db.accounts[0]).toMatchObject({ provider: "CONNECT", webhookSubscribed: false });
    remote.accounts = [remoteAccount];
    await back();
    expect(db.accounts[0].webhookSubscribed).toBe(true);
  });

  it.each([
    ["another workspace", { workspaceId: "other" }],
    ["Zernio", { provider: "ZERNIO" }],
  ])("refuses an account that belongs to %s", async (_name, change) => {
    Object.assign(db.accounts[0], change);
    const before = { ...db.accounts[0] };
    expect(goesTo(await back())).toBe("/settings?instagram=already_connected");
    expect(db.accounts).toEqual([before]);
  });

  it("requires a session that can manage the workspace of the state", async () => {
    session.userId = null;
    expect(goesTo(await back())).toBe("/login");
    session.userId = "user";
    for (const role of ["MEMBER", null]) {
      db.role = role;
      expect(goesTo(await back())).toBe("/settings?instagram=forbidden");
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPrisma.workspaceMember.findFirst).toHaveBeenCalledWith({
      where: { workspaceId: "workspace", userId: "user" },
    });
  });

  it("changes nothing when Connect is down", async () => {
    remote.status = 503;
    expect(goesTo(await back())).toBe("/settings?instagram=connect_failed&reason=unavailable");
    expect(db.accounts[0].provider).toBe("META");
  });
});

describe("the way back to the direct login", () => {
  const context = () => createInstagramContext(db.accounts[0] as unknown as ProviderAccount);
  const renew = () =>
    refreshTokens(new NextRequest(`${BASE}/api/cron/refresh-tokens`, { headers: { authorization: "Bearer cron" } }));

  it("keeps renewing the old access while on Connect, so switching back just works", async () => {
    db.accounts[0].tokenExpiresAt = new Date(Date.now() + 86_400_000);
    await back();
    expect(await context()).toMatchObject({ provider: "CONNECT", accountId: "app-scoped" });
    meta.refreshLongLivedToken.mockResolvedValue({ accessToken: "renewed-token", expiresIn: 5_184_000 });
    await renew();
    expect(meta.refreshLongLivedToken).toHaveBeenCalledWith("meta-token");
    expect(db.accounts[0].provider).toBe("CONNECT");
    db.accounts[0].provider = "META";
    expect(await context()).toEqual({ provider: "META", accessToken: "renewed-token" });
  });

  it("does not try to renew an account that only ever used Connect", async () => {
    db.accounts = [];
    await back();
    await renew();
    expect(meta.refreshLongLivedToken).not.toHaveBeenCalled();
  });

  it("gives up on an old access that already expired, but not for an account that depends on it", async () => {
    db.accounts[0].tokenExpiresAt = new Date(Date.now() - 86_400_000);
    await back();
    await renew();
    expect(meta.refreshLongLivedToken).not.toHaveBeenCalled();
    db.accounts[0].provider = "META";
    await renew();
    expect(meta.refreshLongLivedToken).toHaveBeenCalledTimes(1);
  });

  it("returns the account through the direct Meta login", async () => {
    await back();
    meta.getLongLivedToken.mockResolvedValue({ accessToken: "fresh-token", expiresIn: 5_184_000 });
    meta.getUserInfo.mockResolvedValue({ id: "own-scoped", user_id: "ig", username: "shop" });
    meta.subscribe.mockResolvedValue({ success: true });
    expect(goesTo(await back({ code: "code" }, metaCallback))).toBe("/dashboard?connected=true");
    expect(db.accounts).toHaveLength(1);
    expect(db.accounts[0].id).toBe("local");
    expect(await context()).toEqual({ provider: "META", accessToken: "fresh-token" });
  });
});
