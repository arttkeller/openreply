import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));
vi.mock("@/lib/instagram-accounts", () => ({
  getWorkspaceInstagramAccount: async () => ({ id: "account", instagramId: "ig" }),
}));
vi.mock("@/lib/instagram/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instagram/provider")>()),
  createInstagramContext: async () => ({ provider: "META", accessToken: "token" }),
  sendDirectMessage: send,
}));

import { POST } from "@/app/api/instagram/conversations/route";
import { DeliveryUnconfirmedError } from "@/lib/instagram/delivery-errors";

async function reply() {
  const response = await POST(
    new NextRequest("http://localhost/api/instagram/conversations", {
      method: "POST",
      body: JSON.stringify({ recipientId: "person", text: "hi" }),
    })
  );
  return { status: response.status, body: await response.json() };
}

describe("inbox replies", () => {
  beforeEach(() => {
    send.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("marks an unconfirmed delivery, so the person checks Instagram before sending again", async () => {
    send.mockRejectedValue(new DeliveryUnconfirmedError(new Error("Connect: pending")));
    const { status, body } = await reply();
    expect(status).toBe(502);
    expect(body).toMatchObject({ success: false, unconfirmed: true });
    expect(body.error).toContain("unconfirmed");
  });

  it("keeps the generic message for an unknown failure", async () => {
    send.mockRejectedValue(new Error("internal detail"));
    const { body } = await reply();
    expect(body).toEqual({ success: false, error: "Failed to send message" });
  });
});
