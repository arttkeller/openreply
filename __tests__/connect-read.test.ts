import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, queueAdd } = vi.hoisted(() => ({
  mockPrisma: {
    $queryRaw: vi.fn(),
    automation: { findMany: vi.fn() },
    connectConnection: { findUnique: vi.fn() },
    dmLog: { findMany: vi.fn() },
    followerSnapshot: { count: vi.fn(), upsert: vi.fn() },
    instagramAccount: { findMany: vi.fn() },
    operationalEvent: { create: vi.fn() },
  },
  queueAdd: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (value: string) => value }));
vi.mock("@/lib/queue/client", () => ({ getDMQueue: () => ({ add: queueAdd }) }));

import { NextRequest } from "next/server";
import { GET as snapshotFollowers } from "@/app/api/cron/snapshot-followers/route";
import {
  PermissionError,
  getAllUserMedia,
  getConversationMessages,
  getConversations,
  getFollowerCountSeries,
  getMediaInsights,
  getRecentMediaComments,
  getUserFirstName,
  getUserFollowStatus,
  getUserInfo,
  getUserMedia,
} from "@/lib/instagram/provider";
import { reconcileComments } from "@/lib/polling/comment-reconciler";

const context = {
  provider: "CONNECT" as const,
  apiKey: "secret",
  accountId: "app-scoped",
  instagramId: "ig",
};
const account = {
  id: "connection",
  provider: "CONNECT",
  workspaceId: "workspace",
  username: "shop",
  instagramId: "ig",
  connectAccountId: "app-scoped",
  zernioAccountId: null,
  accessToken: "old-meta-token",
};

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
const refuse = (status: number, code: string) =>
  reply({ error: { code, message: "Refused" } }, status);
const urlOf = (call = 0) => new URL(String(fetchMock.mock.calls[call][0]));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Connect posts and profile", () => {
  const post = {
    id: "reel", mediaType: "VIDEO", productType: "REELS", caption: "Hello",
    thumbnailUrl: "https://cdn/x.jpg", permalink: "https://instagram.com/reel/a",
    timestamp: "2026-12-01T00:00:00+0000", likeCount: 7, commentsCount: 3,
  };

  it("maps a post to the fields the screens already use", async () => {
    reply({ data: [post, { ...post, id: "bare", caption: null, thumbnailUrl: null, likeCount: null }], nextCursor: null });
    const media = await getUserMedia({ context, limit: 10 });
    expect(media[0]).toEqual({
      id: "reel", media_type: "VIDEO", media_product_type: "REELS", caption: "Hello",
      thumbnail_url: "https://cdn/x.jpg", permalink: "https://instagram.com/reel/a",
      timestamp: "2026-12-01T00:00:00+0000", like_count: 7, comments_count: 3,
    });
    expect(media[1].caption).toBeUndefined();
    expect(media[1].like_count).toBeUndefined();
    expect(urlOf().pathname).toBe("/api/v1/instagram/media");
    expect(Object.fromEntries(urlOf().searchParams)).toEqual({ accountId: "app-scoped", limit: "10" });
  });

  it("follows the cursor up to the requested number of posts", async () => {
    const page = (from: number) => Array.from({ length: 50 }, (_, i) => ({ ...post, id: `p${from + i}` }));
    reply({ data: page(0), nextCursor: "a" });
    reply({ data: page(50), nextCursor: "b" });
    const media = await getAllUserMedia({ context, max: 70 });
    expect(media).toHaveLength(70);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(urlOf(1).searchParams.get("after")).toBe("a");
    expect(urlOf(1).searchParams.get("limit")).toBe("20");
  });

  it("stops at the last page, and at an empty page that still brings a cursor", async () => {
    reply({ data: [post], nextCursor: null });
    expect(await getAllUserMedia({ context })).toHaveLength(1);
    reply({ data: [], nextCursor: "again" });
    expect(await getAllUserMedia({ context })).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns the profile under the professional id", async () => {
    reply({ followersCount: 42, username: "shop", name: "Shop", profilePictureUrl: "https://cdn/me.jpg" });
    expect(await getUserInfo({ context })).toEqual({
      id: "ig", user_id: "ig", username: "shop", name: "Shop",
      profile_picture_url: "https://cdn/me.jpg", followers_count: 42,
    });
    reply({ followersCount: null, username: "shop", name: null, profilePictureUrl: null });
    expect((await getUserInfo({ context })).followers_count).toBeUndefined();
  });
});

describe("Connect people", () => {
  it("reads the follow status and the first name", async () => {
    reply({ name: "Maria Silva", username: "maria", followsBusiness: true });
    expect(await getUserFollowStatus({ context, recipientId: "person" })).toBe(true);
    reply({ name: "Maria Silva", username: "maria", followsBusiness: null });
    expect(await getUserFirstName({ context, recipientId: "person" })).toBe("Maria");
    expect(urlOf().pathname).toBe("/api/v1/instagram/users/person");
  });

  it("answers unknown instead of failing the send", async () => {
    reply({ name: null, username: null, followsBusiness: null });
    expect(await getUserFollowStatus({ context, recipientId: "person" })).toBeNull();
    refuse(502, "meta_unavailable");
    expect(await getUserFollowStatus({ context, recipientId: "person" })).toBeNull();
    refuse(502, "meta_unavailable");
    expect(await getUserFirstName({ context, recipientId: "person" })).toBeNull();
  });
});

describe("Connect metrics", () => {
  const metrics = { reach: 9, saved: 0, shares: null, likes: 4, comments: 1, views: 30, profileVisits: 2, follows: 1 };

  it("asks for the Reels set only when views are wanted, and leaves missing metrics out", async () => {
    reply(metrics);
    expect(await getMediaInsights({ context, media: { id: "m", media_type: "VIDEO" }, metrics: ["views", "reach", "saved", "shares"] }))
      .toEqual({ views: 30, reach: 9, saved: 0 });
    expect(urlOf().searchParams.get("kind")).toBe("reels");
    reply(metrics);
    expect(await getMediaInsights({ context, media: { id: "m", media_type: "IMAGE" }, metrics: ["views", "reach"] })).toEqual({ views: 30, reach: 9 });
    expect(urlOf(1).searchParams.has("kind")).toBe(false);
  });

  it("reports a missing permission as such, so the results screen can say it", async () => {
    refuse(409, "instagram_insights_not_granted");
    await expect(getMediaInsights({ context, media: { id: "m", media_type: "IMAGE" }, metrics: ["reach"] })).rejects.toBeInstanceOf(PermissionError);
  });

  it("has no daily follower series", async () => {
    expect(await getFollowerCountSeries({ context, igUserId: "ig" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Connect inbox", () => {
  const row = (id: string) => ({
    id, updatedTime: "2026-12-01T00:00:00+0000",
    participants: [{ id: "app-scoped", username: "shop" }, { id: "person", username: "maria" }],
    lastMessage: { text: "hi", fromId: "app-scoped", createdAt: "2026-12-01T00:00:00+0000" },
  });

  it("shows the account under one id, so its own messages are recognized", async () => {
    reply({ data: [row("a")], nextCursor: null });
    const [conversation] = await getConversations({ context, igUserId: "ig" });
    expect(conversation).toMatchObject({
      id: "a", updated_time: "2026-12-01T00:00:00+0000",
      participants: { data: [{ id: "ig", username: "shop" }, { id: "person", username: "maria" }] },
      messages: { data: [{ message: "hi", from: { id: "ig" }, created_time: "2026-12-01T00:00:00+0000" }] },
    });
    expect(Object.fromEntries(urlOf().searchParams)).toEqual({ accountId: "app-scoped", limit: "50" });
  });

  it("isolates a broken conversation with the same loop used for Meta", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockImplementation(async (input: URL) => {
      const start = Number(input.searchParams.get("after") ?? 0);
      const end = Math.min(4, start + Number(input.searchParams.get("limit")));
      const details = input.searchParams.get("details") !== "false";
      if (details && start <= 1 && end > 1)
        return Response.json({ error: { code: "meta_1", message: "Unknown" } }, { status: 422 });
      const data = Array.from({ length: end - start }, (_, i) =>
        details ? row(`c${start + i}`) : { ...row(`c${start + i}`), participants: [], lastMessage: null });
      return Response.json({ data, nextCursor: end < 4 ? String(end) : null });
    });
    const conversations = await getConversations({ context, igUserId: "ig" });
    expect(conversations.map((c) => c.id)).toEqual(["c0", "c1", "c2", "c3"]);
    expect(conversations.map((c) => Boolean(c.detailsUnavailable))).toEqual([false, true, false, false]);
  });

  it("reads the messages of a conversation", async () => {
    reply({ data: [
      { id: "m2", text: "hello", fromId: "app-scoped", createdAt: "2026-12-02T00:00:00+0000" },
      { id: "m1", text: "hi", fromId: null, createdAt: null },
    ] });
    expect(await getConversationMessages({ context, conversationId: "a/b" })).toEqual([
      { id: "m2", message: "hello", from: { id: "ig" }, created_time: "2026-12-02T00:00:00+0000" },
      { id: "m1", message: "hi", from: undefined, created_time: undefined },
    ]);
    expect(urlOf().pathname).toBe("/api/v1/instagram/conversations/a%2Fb/messages");
  });
});

describe("Connect comments", () => {
  const now = new Date().toISOString();
  const comment = (id: string, extra = {}) => ({
    id, text: "LINK", timestamp: now, fromId: `person-${id}`, fromUsername: "maria", repliedByAccount: false, ...extra,
  });

  it("turns 'already replied' into a reply from the account", async () => {
    reply({ data: [comment("a", { repliedByAccount: true }), comment("b", { fromId: "app-scoped" }), comment("c", { fromId: null })] });
    const sinceMs = Date.now() - 1000;
    const comments = await getRecentMediaComments({ context, mediaId: "post", sinceMs });
    expect(comments[0].replies?.data?.[0].from?.id).toBe("ig");
    expect(comments[1]).toMatchObject({ from: { id: "ig" } });
    expect(comments[1].replies).toBeUndefined();
    expect(comments[2].from).toBeUndefined();
    expect(urlOf().pathname).toBe("/api/v1/instagram/media/post/comments");
    expect(urlOf().searchParams.get("since")).toBe(new Date(sinceMs).toISOString());
  });

  it("sweeps a Connect account and leaves answered and own comments alone", async () => {
    mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: "secret" });
    mockPrisma.$queryRaw.mockResolvedValue([]);
    mockPrisma.dmLog.findMany.mockResolvedValue([]);
    mockPrisma.operationalEvent.create.mockResolvedValue({});
    mockPrisma.automation.findMany.mockResolvedValue([{
      id: "campaign", name: "Campaign", workspaceId: "workspace", postId: "post",
      matchAnyWord: true, keywords: [], instagramAccount: account,
    }]);
    reply({ data: [comment("new"), comment("answered", { repliedByAccount: true }), comment("own", { fromId: "app-scoped" })] });
    await reconcileComments();
    expect(mockPrisma.automation.findMany.mock.calls[0][0].select.instagramAccount.select.connectAccountId).toBe(true);
    expect(queueAdd.mock.calls.map(([, job]) => job.commentId)).toEqual(["new"]);
  });
});

it.each([
  ["lost access, so the diagnostics show it", 422, "meta_190", "TOKEN_REFRESH", "ERROR"],
  ["an outage, which is not a lost access", 503, "unavailable", "SYSTEM", "WARNING"],
])("the daily run records %s", async (_name, status, code, source, level) => {
  vi.stubEnv("CRON_SECRET", "cron");
  mockPrisma.instagramAccount.findMany.mockResolvedValue([account]);
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: "secret" });
  mockPrisma.operationalEvent.create.mockResolvedValue({});
  refuse(status, code);
  await snapshotFollowers(
    new NextRequest("http://localhost/api/cron/snapshot-followers", { headers: { authorization: "Bearer cron" } })
  );
  expect(mockPrisma.operationalEvent.create).toHaveBeenCalledTimes(1);
  const { data } = mockPrisma.operationalEvent.create.mock.calls[0][0];
  expect(data).toMatchObject({ source, level, workspaceId: "workspace", payload: { username: "shop" } });
  // Connect also answers this way when the saved key was revoked.
  if (level === "ERROR") expect(data.message).toMatch(/@shop.*reconnect it.*Connect key/);
});

it("records the daily follower total of a Connect account", async () => {
  vi.stubEnv("CRON_SECRET", "cron");
  mockPrisma.instagramAccount.findMany.mockResolvedValue([account]);
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: "secret" });
  mockPrisma.followerSnapshot.count.mockResolvedValue(1);
  reply({ followersCount: 42, username: "shop", name: null, profilePictureUrl: null });
  const response = await snapshotFollowers(
    new NextRequest("http://localhost/api/cron/snapshot-followers", { headers: { authorization: "Bearer cron" } })
  );
  const query = mockPrisma.instagramAccount.findMany.mock.calls[0][0];
  expect(query.where.OR).toContainEqual({ provider: "CONNECT", connectAccountId: { not: null } });
  expect(query.select.connectAccountId).toBe(true);
  expect(await response.json()).toMatchObject({ data: { recorded: 1, failures: [] } });
  expect(mockPrisma.followerSnapshot.upsert.mock.calls[0][0].create.followersCount).toBe(42);
});
