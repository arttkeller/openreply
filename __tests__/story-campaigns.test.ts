import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { automation } = vi.hoisted(() => ({
  automation: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
}));
vi.mock("@/lib/db/client", () => {
  const prisma = {
    automation,
    workspace: { findUnique: async () => ({ id: "workspace" }) },
    instagramAccount: { findFirst: async () => ({ id: "account" }) },
    trackedLink: { findMany: async () => [] },
    $transaction: (action: (tx: unknown) => unknown) => action(prisma),
  };
  return { prisma };
});
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));
vi.mock("@/lib/workspace-access", () => ({
  canManageWorkspace: () => true,
  getCurrentWorkspaceContext: async () => ({ workspaceId: "workspace", role: "OWNER" }),
}));

import { PATCH, POST } from "@/app/api/automations/route";

const send = (handler: (request: NextRequest) => Promise<Response>, body: unknown) =>
  handler(
    new NextRequest("http://localhost/api/automations?id=campaign", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );
const create = (settings: Record<string, unknown>) =>
  send(POST, { name: "Story", dmMessage: "Hi", postId: null, ...settings });

beforeEach(() => {
  vi.resetAllMocks();
  automation.create.mockResolvedValue({ id: "campaign" });
  automation.findFirst.mockResolvedValue({ id: "campaign" });
  automation.update.mockResolvedValue({ id: "campaign" });
});

describe("campaigns that start from a story", () => {
  it.each([
    ["a word", { keywords: ["LINK"] }],
    ["any reply", { matchAnyWord: true }],
  ])("creates one for story replies with %s and no post", async (_name, words) => {
    expect((await create({ storyReplyEnabled: true, ...words })).status).toBe(201);
    expect(automation.create.mock.calls[0][0].data).toMatchObject({
      storyReplyEnabled: true,
      postId: null,
      matchAnyPost: false,
      pendingNextReel: false,
    });
  });

  it("still asks a story reply campaign for a word", async () => {
    expect((await create({ storyReplyEnabled: true })).status).toBe(400);
  });

  it("creates one for story mentions without a post or a word", async () => {
    expect((await create({ storyMentionEnabled: true })).status).toBe(201);
    expect(automation.create.mock.calls[0][0].data).toMatchObject({
      storyMentionEnabled: true,
      postId: null,
      keywords: [],
    });
  });

  it.each([
    ["a post", { postId: "post" }],
    ["the Direct", { dmTriggerEnabled: true }],
    ["story replies", { storyReplyEnabled: true }],
  ])("asks for a word when a mention campaign also listens to %s", async (_name, trigger) => {
    expect((await create({ storyMentionEnabled: true, ...trigger })).status).toBe(400);
  });

  it("keeps the trigger off, and the post required, when nobody turns it on", async () => {
    expect((await create({ keywords: ["LINK"] })).status).toBe(400);
    expect((await create({ keywords: ["LINK"], postId: "post" })).status).toBe(201);
    expect(automation.create.mock.calls[0][0].data).toMatchObject({
      postId: "post",
      storyReplyEnabled: false,
      storyMentionEnabled: false,
    });
  });

  it("saves the trigger on an edit, and leaves it alone when the edit does not name it", async () => {
    const triggers = { storyReplyEnabled: true, storyMentionEnabled: true };
    expect((await send(PATCH, triggers)).status).toBe(200);
    expect(automation.update.mock.calls[0][0].data).toEqual(triggers);
    await send(PATCH, { isActive: false });
    expect(automation.update.mock.calls[1][0].data).toEqual({ isActive: false });
  });
});
