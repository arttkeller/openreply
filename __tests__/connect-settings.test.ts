import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, currentContext } = vi.hoisted(() => ({
  mockPrisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    connectConnection: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    instagramAccount: { count: vi.fn(), findMany: vi.fn() },
  },
  currentContext: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: (role: string) => role !== "MEMBER",
  getCurrentWorkspaceContext: currentContext,
}));

import { DELETE, GET, POST } from "@/app/api/connect/settings/route";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";

/** Connect as it behaves today: the accounts belong to the key that owns the
 * events destination, and POST /connect hands the destination to its caller. */
const connect = {
  owner: "old-key-123",
  status: "ACTIVE",
  keys: {} as Record<string, "ok" | "stranger" | "revoked" | "no-scope">,
  failAccountsFor: "",
  profileError: null as null | [number, string],
  down: false,
  logins: [] as { key: string; body: Record<string, unknown> }[],
  left: [] as string[],
};
const answer = (status: number, code: string) =>
  Response.json({ error: { code, message: "Refused" } }, { status });

const leave = (input: URL) => {
  connect.left.push(input.pathname.split("/").pop()!);
  return new Response(null, { status: 204 });
};
const accountsOf = (key: string) =>
  connect.owner === key
    ? [{ accountId: "app-scoped", professionalId: "ig", username: "shop", name: null, status: connect.status, tokenExpiresAt: null, grantedScopes: [] }]
    : [];

const profileOf = () =>
  connect.profileError ? answer(...connect.profileError) : Response.json({ username: "shop" });
const login = (key: string, init: RequestInit) => {
  connect.logins.push({ key, body: JSON.parse(String(init.body)) });
  if (connect.keys[key] === "ok") connect.owner = key;
  return Response.json({ authorizeUrl: "https://www.instagram.com/oauth/authorize?x=1" });
};

const fetchMock = vi.fn(async (input: URL, init: RequestInit) => {
  if (connect.down) throw new Error("network");
  const key = new Headers(init.headers).get("authorization")!.replace("Bearer ", "");
  const kind = connect.keys[key] ?? "revoked";
  if (kind === "revoked") return answer(401, "invalid_api_key");
  if (kind === "no-scope") return answer(403, "scope_missing");
  if (init.method === "DELETE") return leave(input);
  if (input.pathname.endsWith("/connect")) return login(key, init);
  if (connect.failAccountsFor === key) return answer(503, "unavailable");
  if (input.pathname.endsWith("/profile")) return profileOf();
  return Response.json({ data: accountsOf(key) });
});

const send = (handler: typeof POST, method: string, body?: unknown, origin = "https://open.example") =>
  handler(
    new Request("https://open.example/api/connect/settings", {
      method,
      headers: { "content-type": "application/json", origin },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  );
const paste = (apiKey: string) => send(POST, "POST", { apiKey });
const savedKey = () => decryptToken(mockPrisma.connectConnection.upsert.mock.calls[0][0].update.apiKey);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.stubEnv("NEXTAUTH_URL", "https://open.example");
  vi.stubGlobal("fetch", fetchMock);
  Object.assign(connect, {
    owner: "old-key-123", status: "ACTIVE", failAccountsFor: "", profileError: null, down: false, logins: [], left: [],
    keys: { "old-key-123": "ok", "new-key-123": "ok", "stranger-key": "stranger", "limited-key": "no-scope" },
  });
  fetchMock.mockClear();
  currentContext.mockResolvedValue({ workspaceId: "workspace", role: "ADMIN" });
  mockPrisma.$transaction.mockImplementation((action: (tx: unknown) => unknown) => action(mockPrisma));
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: encryptToken("old-key-123"), webhookSecret: encryptToken("events-secret") });
  mockPrisma.instagramAccount.findMany.mockResolvedValue([{ id: "local", username: "shop", connectAccountId: "app-scoped" }]);
  mockPrisma.instagramAccount.count.mockResolvedValue(1);
});

describe("saving the first Connect key", () => {
  beforeEach(() => {
    mockPrisma.connectConnection.findUnique.mockResolvedValue(null);
    mockPrisma.instagramAccount.findMany.mockResolvedValue([]);
  });

  it("tests the key, stores it encrypted and leaves the events destination alone", async () => {
    const response = await paste("  new-key-123  ");
    expect(await response.json()).toEqual({ success: true });
    const { create } = mockPrisma.connectConnection.upsert.mock.calls[0][0];
    expect(create.apiKey).not.toContain("new-key");
    expect(decryptToken(create.apiKey)).toBe("new-key-123");
    expect(connect.logins).toEqual([]);
  });

  it.each([
    ["unknown-key", "invalid_key"],
    ["limited-key", "missing_scope"],
  ])("refuses %s with the reason %s and stores nothing", async (key, code) => {
    const response = await paste(key);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ success: false, code });
    expect(mockPrisma.connectConnection.upsert).not.toHaveBeenCalled();
  });

  it.each([["short", "abc"], ["with a bullet copied from the screen", "bai_\u2022\u2022\u2022\u2022\u2022\u2022"]])(
    "calls a key that is %s invalid without asking Connect", async (_name, key) => {
      const response = await paste(key);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "invalid_key" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it("tells a Connect outage from a bad key", async () => {
    connect.down = true;
    expect(await (await paste("new-key-123")).json()).toMatchObject({ code: "unavailable" });
  });
});

describe("replacing the Connect key", () => {
  it("moves the connected accounts to the new key and keeps the events secret", async () => {
    expect((await paste("new-key-123")).status).toBe(200);
    expect(connect.owner).toBe("new-key-123");
    expect(savedKey()).toBe("new-key-123");
    expect(mockPrisma.$queryRaw).toHaveBeenCalled();
    expect(connect.logins).toEqual([{
      key: "new-key-123",
      body: { callbackUrl: "https://open.example/api/connect/webhook/workspace", callbackName: "OpenReply" },
    }]);
    expect(mockPrisma.connectConnection.upsert.mock.calls[0][0].update).toEqual({ apiKey: expect.any(String) });
  });

  it("refuses a key that does not see the accounts", async () => {
    const response = await paste("stranger-key");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "accounts_not_visible" });
    expect(connect.owner).toBe("old-key-123");
    expect(mockPrisma.connectConnection.upsert).not.toHaveBeenCalled();
  });

  it("gives everything back to the old key when an account is missing from the new one", async () => {
    mockPrisma.instagramAccount.findMany.mockResolvedValue([{ connectAccountId: "app-scoped" }, { connectAccountId: "other" }]);
    expect(await (await paste("new-key-123")).json()).toMatchObject({ code: "accounts_not_visible" });
    expect(connect.logins.map(({ key }) => key)).toEqual(["new-key-123", "old-key-123"]);
    expect(connect.owner).toBe("old-key-123");
    expect(mockPrisma.connectConnection.upsert).not.toHaveBeenCalled();
  });

  it("gives everything back when the new key cannot be saved", async () => {
    mockPrisma.connectConnection.upsert.mockRejectedValue(new Error("database down"));
    expect((await paste("new-key-123")).status).toBe(502);
    expect(connect.owner).toBe("old-key-123");
  });

  it("still reports the first problem when the old key can no longer take them back", async () => {
    connect.keys["old-key-123"] = "revoked";
    mockPrisma.instagramAccount.findMany.mockResolvedValue([{ connectAccountId: "other" }]);
    expect(await (await paste("new-key-123")).json()).toMatchObject({ code: "accounts_not_visible" });
  });

  it("accepts the same key again, which repairs a destination left with another key", async () => {
    connect.owner = "new-key-123";
    expect((await paste("old-key-123")).status).toBe(200);
    expect(connect.owner).toBe("old-key-123");
  });
});

describe("the Connect card", () => {
  it("lists the accounts with their state, and never the key or the secret", async () => {
    connect.status = "REAUTH_REQUIRED";
    const text = await (await send(GET, "GET")).text();
    expect(JSON.parse(text).data).toEqual({
      configured: true, problem: null,
      accounts: [{ id: "local", username: "shop", status: "REAUTH_REQUIRED" }],
    });
    expect(text).not.toContain("old-key-123");
    expect(text).not.toContain("events-secret");
  });

  // After a password change the list still says ACTIVE until the access is about
  // to expire. Only the profile tells.
  it.each([
    ["Instagram refuses the access", [422, "meta_190"], "REAUTH_REQUIRED"],
    ["Connect already asks for a new login", [409, "instagram_reauth_required"], "REAUTH_REQUIRED"],
    ["the profile is only unavailable", [503, "unavailable"], "ACTIVE"],
    ["the profile answers", null, "ACTIVE"],
  ] as const)("asks to reconnect by what the profile says, when %s", async (_name, profileError, status) => {
    connect.profileError = profileError as typeof connect.profileError;
    expect((await (await send(GET, "GET")).json()).data).toEqual({
      configured: true, problem: null, accounts: [{ id: "local", username: "shop", status }],
    });
  });

  it("keeps showing the accounts when Connect is down or refuses the key", async () => {
    connect.down = true;
    const accounts = [{ id: "local", username: "shop", status: null }];
    expect((await (await send(GET, "GET")).json()).data).toEqual({ configured: true, problem: "unavailable", accounts });
    connect.down = false;
    connect.keys["old-key-123"] = "revoked";
    expect((await (await send(GET, "GET")).json()).data).toEqual({ configured: true, problem: "invalid_key", accounts });
  });

  it("asks for a key when there is none", async () => {
    mockPrisma.connectConnection.findUnique.mockResolvedValue(null);
    expect((await (await send(GET, "GET")).json()).data).toEqual({ configured: false, problem: null, accounts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to remove the key while an account uses it", async () => {
    const response = await send(DELETE, "DELETE");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "accounts_connected" });
    expect(mockPrisma.connectConnection.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.instagramAccount.count).toHaveBeenCalledWith({ where: { workspaceId: "workspace", provider: "CONNECT" } });
    mockPrisma.instagramAccount.count.mockResolvedValue(0);
    expect((await send(DELETE, "DELETE")).status).toBe(200);
    expect(mockPrisma.connectConnection.deleteMany).toHaveBeenCalledWith({ where: { workspaceId: "workspace" } });
  });

  it("stops the events of an account that went back to Meta before removing the key", async () => {
    mockPrisma.instagramAccount.count.mockResolvedValue(0);
    connect.down = true;
    expect(await (await send(DELETE, "DELETE")).json()).toMatchObject({ code: "unavailable" });
    expect(mockPrisma.connectConnection.deleteMany).not.toHaveBeenCalled();
    connect.down = false;
    expect((await send(DELETE, "DELETE")).status).toBe(200);
    expect(connect.left).toEqual(["app-scoped"]);
    expect(mockPrisma.instagramAccount.findMany).toHaveBeenLastCalledWith({
      where: { workspaceId: "workspace", connectAccountId: { not: null } }, select: { connectAccountId: true },
    });
  });
});

describe("who can manage the Connect key", () => {
  it.each([
    ["nobody signed in", null, 401],
    ["a member", { workspaceId: "workspace", role: "MEMBER" }, 403],
  ])("refuses %s", async (_name, context, status) => {
    currentContext.mockResolvedValue(context);
    for (const [handler, method] of [[GET, "GET"], [POST, "POST"], [DELETE, "DELETE"]] as const)
      expect((await send(handler, method, method === "POST" ? { apiKey: "new-key-123" } : undefined)).status).toBe(status);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a request from another site", async () => {
    expect((await send(POST, "POST", { apiKey: "new-key-123" }, "https://evil.example")).status).toBe(403);
  });

  it("accepts the public address when the server sees an internal one behind the proxy", async () => {
    const response = await DELETE(new Request("https://0.0.0.0:3000/api/connect/settings", {
      method: "DELETE", headers: { origin: "https://open.example" },
    }));
    expect(response.status).toBe(409);
  });
});
