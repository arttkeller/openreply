import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, queueAdd } = vi.hoisted(() => ({
  mockPrisma: {
    connectConnection: { findUnique: vi.fn() },
    dmLog: { findMany: vi.fn() },
    instagramAccount: { findFirst: vi.fn(), findMany: vi.fn() },
    webhookEvent: { create: vi.fn(), update: vi.fn() },
  },
  queueAdd: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/oauth", () => ({
  decryptToken: (value: string) => value.replace("encrypted:", ""),
}));
vi.mock("@/lib/queue/client", () => ({
  getDMQueue: () => ({ add: queueAdd }),
  MESSAGE_JOB_NAME: "process-message",
  POSTBACK_JOB_NAME: "process-postback",
}));

import { POST } from "@/app/api/connect/webhook/[workspaceId]/route";

const SECRET = "workspace-secret";
const account = {
  id: "connection",
  workspaceId: "workspace",
  instagramId: "ig",
  connectAccountId: "app-scoped",
};

const event = (type: string, data: Record<string, unknown>) => ({
  id: "event-1",
  version: 1,
  type,
  occurredAt: "2026-12-24T12:00:00.000Z",
  instagramAccountId: "app-scoped",
  data,
});
const comment = (data = {}) =>
  event("instagram.comment", {
    commentId: "comment-1", text: "LINK", mediaId: "post-1", originalMediaId: null,
    fromId: "person", fromUsername: "maria", createdAt: null, ...data,
  });
const message = (data = {}) =>
  event("instagram.message.received", {
    messageId: "mid-1", direction: "in", fromId: "person", type: "text", text: "LINK",
    createdAt: "2026-12-24T12:00:00.000Z", ...data,
  });

/** Signs like Connect: sha256=HMAC(secret, "<timestamp>.<body>"), in seconds. */
function deliver(
  payload: unknown,
  { secret = SECRET, ageSeconds = 0, headers = {}, raw }: {
    secret?: string; ageSeconds?: number; headers?: Record<string, string>; raw?: string;
  } = {}
) {
  const body = raw ?? JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000) - ageSeconds);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return POST(
    new Request("https://openreply.example/api/connect/webhook/workspace", {
      method: "POST",
      headers: {
        "x-blackai-timestamp": timestamp,
        "x-blackai-signature": `sha256=${signature}`,
        ...headers,
      },
      body,
    }),
    { params: Promise.resolve({ workspaceId: "workspace" }) }
  );
}

const stored = () => mockPrisma.webhookEvent.create.mock.calls.map(([call]) => call.data.payload);

beforeEach(() => {
  vi.resetAllMocks();
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ webhookSecret: `encrypted:${SECRET}` });
  mockPrisma.instagramAccount.findFirst.mockResolvedValue(account);
  mockPrisma.instagramAccount.findMany.mockResolvedValue([account]);
  mockPrisma.webhookEvent.create.mockResolvedValue({ id: "row" });
  mockPrisma.dmLog.findMany.mockResolvedValue([]);
});

describe("Connect webhook security", () => {
  it.each([
    ["a wrong secret", { secret: "other" }],
    ["an event older than 5 minutes", { ageSeconds: 301 }],
    ["an event from the future", { ageSeconds: -301 }],
    ["a missing signature", { headers: { "x-blackai-signature": "" } }],
    ["a signature that is not a hash", { headers: { "x-blackai-signature": "sha256=zz" } }],
    ["a timestamp that was not signed", { headers: { "x-blackai-timestamp": String(Math.floor(Date.now() / 1000) + 5) } }],
    ["a timestamp that is not a number", { headers: { "x-blackai-timestamp": "now" } }],
  ])("refuses %s before storing anything", async (_name, options) => {
    const response = await deliver(comment(), options);
    expect(response.status).toBe(401);
    expect(mockPrisma.instagramAccount.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.webhookEvent.create).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("accepts a delivery up to 5 minutes old", async () => {
    expect((await deliver(comment(), { ageSeconds: 290 })).status).toBe(200);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it.each([[null], [{ webhookSecret: null }]])(
    "answers 404 when the workspace never connected: %j",
    async (connection) => {
      mockPrisma.connectConnection.findUnique.mockResolvedValue(connection);
      expect((await deliver(comment())).status).toBe(404);
    }
  );

  it("refuses a signed body that is not JSON", async () => {
    expect((await deliver(null, { raw: "not json" })).status).toBe(400);
  });

  it("only looks for Connect accounts of that workspace", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue(null);
    const response = await deliver(comment());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ignored: true });
    expect(mockPrisma.instagramAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "workspace", provider: "CONNECT", connectAccountId: "app-scoped" },
      })
    );
    expect(mockPrisma.webhookEvent.create).not.toHaveBeenCalled();
  });
});

describe("Connect webhook events", () => {
  it("queues a comment under the professional id", async () => {
    expect((await deliver(comment())).status).toBe(200);
    expect(queueAdd).toHaveBeenCalledWith(
      "process-comment",
      expect.objectContaining({
        instagramAccountId: "ig", accountConnectionId: "connection", commentId: "comment-1",
        commentText: "LINK", commenterId: "person", commenterName: "maria", mediaId: "post-1",
        originalMediaId: undefined,
      }),
      { jobId: "comment_ig_comment-1" }
    );
    expect(mockPrisma.instagramAccount.findMany.mock.calls[0][0].where).toMatchObject({
      provider: "CONNECT", workspaceId: "workspace",
    });
  });

  it("keeps the original post of a comment left on an ad, also in the stored event", async () => {
    await deliver(comment({ mediaId: "ad-1", originalMediaId: "post-1" }));
    expect(queueAdd.mock.calls[0][1]).toMatchObject({ mediaId: "ad-1", originalMediaId: "post-1" });
    // The sweep reads the ads of a post from these two fields of the stored payload.
    expect(stored()[0].entry[0].changes[0]).toMatchObject({
      field: "comments", value: { media: { id: "ad-1", original_media_id: "post-1" } },
    });
  });

  it("gives the same job id to the same event delivered twice", async () => {
    await deliver(comment());
    await deliver(comment());
    await deliver(message());
    await deliver(message());
    const ids = queueAdd.mock.calls.map(([, , options]) => options.jobId);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).toBe(ids[3]);
    expect(new Set(ids).size).toBe(2);
  });

  it.each([
    ["a message sent by the account", message({ direction: "out" })],
    ["a comment by the account, under its Connect id", comment({ fromId: "app-scoped" })],
    ["a comment by the account, under its professional id", comment({ fromId: "ig" })],
    ["a message from the account to itself", message({ fromId: "app-scoped" })],
    ["a photo without text", message({ type: "image", text: "" })],
  ])("queues nothing for %s", async (_name, payload) => {
    expect((await deliver(payload)).status).toBe(200);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("queues a direct message and a button tap for their own handlers", async () => {
    await deliver(message());
    expect(queueAdd).toHaveBeenLastCalledWith(
      "process-message",
      expect.objectContaining({ messageId: "mid-1", messageText: "LINK", senderId: "person" }),
      expect.anything()
    );
    await deliver(event("instagram.postback", {
      messageId: "mid-2", fromId: "person", payload: "reveal:campaign:open", title: "Open", createdAt: "2026-12-24T12:00:00.000Z",
    }));
    expect(queueAdd).toHaveBeenLastCalledWith(
      "process-postback",
      expect.objectContaining({ userId: "person", payload: "reveal:campaign:open", mid: "mid-2" }),
      expect.anything()
    );
    expect(queueAdd).toHaveBeenCalledTimes(2);
  });

  it("schedules the next message after a read receipt", async () => {
    mockPrisma.dmLog.findMany.mockResolvedValue([{ automation: { id: "campaign" } }]);
    await deliver(event("instagram.message.read", { fromId: "person", messageId: "mid-1" }));
    expect(queueAdd).toHaveBeenCalledWith(
      "process-postback",
      expect.objectContaining({ userId: "person", payload: "reveal:campaign", fallback: true }),
      expect.objectContaining({ delay: expect.any(Number) })
    );
  });

  it("sends the post of the latest comment with the message after a read receipt", async () => {
    // Oldest first: a keyword sent in the Direct has no post and must not hide it.
    mockPrisma.dmLog.findMany.mockResolvedValue([
      { mediaId: "17900000000000001", automation: { id: "campaign" } },
      { mediaId: "17900000000000003", automation: { id: "other" } },
      { mediaId: "17900000000000002", automation: { id: "campaign" } },
      { mediaId: null, automation: { id: "campaign" } },
    ]);
    await deliver(event("instagram.message.read", { fromId: "person", messageId: "mid-1" }));
    expect(mockPrisma.dmLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: "asc" } })
    );
    expect(queueAdd.mock.calls.map(([, data]) => data.payload)).toEqual([
      "reveal:campaign::17900000000000002",
      "reveal:other::17900000000000003",
    ]);
  });

  it("stores the story a message answers or mentions, in Meta's format", async () => {
    await deliver(message({ storyReply: { storyId: "story-1", url: "https://cdn/story" } }));
    await deliver(message({ type: "story_mention", text: "", storyMention: true }));
    const [answer, mention] = stored().map((payload) => payload.entry[0].messaging[0].message);
    expect(answer.reply_to).toEqual({ story: { id: "story-1", url: "https://cdn/story" } });
    expect(mention.attachments).toEqual([{ type: "story_mention" }]);
  });

  it("tells the worker that a message answers or mentions a story", async () => {
    await deliver(message({ storyReply: { storyId: "story-1", url: null } }));
    expect(queueAdd.mock.calls[0][1]).toMatchObject({ messageText: "LINK", story: "REPLY" });
    await deliver(message({ messageId: "mid-2" }));
    expect(queueAdd.mock.calls[1][1].story).toBeUndefined();
    await deliver(message({ messageId: "mid-3", type: "story_mention", text: null, storyMention: true }));
    expect(queueAdd.mock.calls[2][1]).toMatchObject({ messageText: "", story: "MENTION" });
  });

  it("asks Connect to deliver again when the event cannot be stored or queued", async () => {
    mockPrisma.webhookEvent.create.mockRejectedValueOnce(new Error("database down"));
    expect((await deliver(comment())).status).toBe(500);
    queueAdd.mockRejectedValueOnce(new Error("redis down"));
    expect((await deliver(comment())).status).toBe(500);
  });

  it("ignores a type it does not know, and warns about a known one it cannot read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await deliver(event("instagram.reaction", {}))).status).toBe(200);
    expect(warn).not.toHaveBeenCalled();
    const response = await deliver(event("instagram.comment", { text: "private words" }));
    expect(await response.json()).toMatchObject({ ignored: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private words");
    expect(mockPrisma.webhookEvent.create).not.toHaveBeenCalled();
  });
});
