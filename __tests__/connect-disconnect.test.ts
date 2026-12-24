import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const { mockPrisma, role } = vi.hoisted(() => ({
  mockPrisma: {
    connectConnection: { findUnique: vi.fn() },
    instagramAccount: { findMany: vi.fn(), deleteMany: vi.fn() },
  },
  role: { current: "OWNER" },
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (value: string) => value.replace("encrypted:", "") }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: (value: string) => value !== "MEMBER",
  getCurrentWorkspaceContext: async () => ({ workspaceId: "workspace", role: role.current }),
}));

import { POST } from "@/app/api/instagram/disconnect/route";

const fetchMock = vi.fn();
const disconnect = (body: unknown = { instagramAccountId: "local" }, origin = "https://open.example") =>
  POST(new NextRequest("http://0.0.0.0:3000/api/instagram/disconnect", {
    method: "POST", headers: { origin }, body: JSON.stringify(body),
  }));
const refuse = (status: number) =>
  fetchMock.mockResolvedValue(Response.json({ error: { code: "x", message: "Refused" } }, { status }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXTAUTH_URL", "https://open.example");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  role.current = "OWNER";
  fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: "encrypted:connect-key" });
  mockPrisma.instagramAccount.findMany.mockResolvedValue([{ connectAccountId: "app-scoped" }]);
});

it("tells Connect first, and only then deletes the account here", async () => {
  expect(await (await disconnect()).json()).toEqual({ success: true });
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe("https://connect.blackai.dev/api/v1/instagram/accounts/app-scoped");
  expect(init).toMatchObject({ method: "DELETE", headers: { Authorization: "Bearer connect-key" } });
  expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(mockPrisma.instagramAccount.deleteMany.mock.invocationCallOrder[0]);
  expect(mockPrisma.instagramAccount.findMany.mock.calls[0][0].where).toEqual({
    workspaceId: "workspace", id: "local", connectAccountId: { not: null },
  });
  expect(mockPrisma.instagramAccount.deleteMany).toHaveBeenCalledWith({ where: { workspaceId: "workspace", id: "local" } });
});

it("covers every account when none is named", async () => {
  mockPrisma.instagramAccount.findMany.mockResolvedValue([{ connectAccountId: "a" }, { connectAccountId: "b" }]);
  await disconnect({});
  expect(fetchMock.mock.calls.map(([url]) => String(url).split("/").pop())).toEqual(["a", "b"]);
  expect(mockPrisma.instagramAccount.deleteMany).toHaveBeenCalledWith({ where: { workspaceId: "workspace" } });
});

it.each([
  ["is down", () => refuse(503), "unavailable"],
  ["cannot be reached", () => fetchMock.mockRejectedValue(new Error("network")), "unavailable"],
  ["asks to slow down", () => refuse(429), "busy"],
])("deletes nothing when Connect %s, because trying again works", async (_name, fail, code) => {
  fail();
  const response = await disconnect();
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ success: false, code });
  expect(mockPrisma.instagramAccount.deleteMany).not.toHaveBeenCalled();
});

it.each([401, 403, 404])("still deletes when Connect refuses with HTTP %i, because trying again would not help", async (status) => {
  refuse(status);
  expect((await disconnect()).status).toBe(200);
  expect(mockPrisma.instagramAccount.deleteMany).toHaveBeenCalledTimes(1);
});

it("does not call Connect for an account that never used it, or without a key", async () => {
  mockPrisma.instagramAccount.findMany.mockResolvedValue([]);
  await disconnect();
  mockPrisma.instagramAccount.findMany.mockResolvedValue([{ connectAccountId: "app-scoped" }]);
  mockPrisma.connectConnection.findUnique.mockResolvedValue(null);
  await disconnect();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(mockPrisma.instagramAccount.deleteMany).toHaveBeenCalledTimes(2);
});

it("refuses a member", async () => {
  role.current = "MEMBER";
  expect((await disconnect()).status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(mockPrisma.instagramAccount.deleteMany).not.toHaveBeenCalled();
});

it("refuses a request from another site, even one on the same domain", async () => {
  expect((await disconnect({}, "https://blog.open.example")).status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(mockPrisma.instagramAccount.deleteMany).not.toHaveBeenCalled();
});
