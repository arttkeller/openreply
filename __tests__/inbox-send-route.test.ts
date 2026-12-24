import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { send, connection } = vi.hoisted(() => ({
  send: vi.fn(),
  connection: { provider: "CONNECT" },
}));
vi.mock("@/lib/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));
vi.mock("@/lib/instagram-accounts", () => ({
  getWorkspaceInstagramAccount: async () => ({ id: "account", instagramId: "ig" }),
}));
vi.mock("@/lib/instagram/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/instagram/provider")>()),
  createInstagramContext: async () => ({ ...connection }),
  sendDirectMessage: send,
}));

import { POST } from "@/app/api/instagram/conversations/route";
import { DeliveryUnconfirmedError } from "@/lib/instagram/delivery-errors";
import { MetaApiError, TokenExpiredError } from "@/lib/meta/client";

const windowClosed = () =>
  new MetaApiError(10, undefined, undefined, "Connect: outside of allowed window (meta_10)");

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
    connection.provider = "CONNECT";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("marks an unconfirmed delivery, so the person checks Instagram before sending again", async () => {
    send.mockRejectedValue(new DeliveryUnconfirmedError(new Error("Connect: pending")));
    const { status, body } = await reply();
    expect(status).toBe(502);
    expect(body).toMatchObject({ success: false, unconfirmed: true });
    expect(body.error).toContain("unconfirmed");
  });

  it("sends a reply written by a person up to 7 days later, once Meta says the 24 hours are over", async () => {
    send.mockRejectedValueOnce(windowClosed()).mockResolvedValueOnce({ message_id: "sent" });
    expect(await reply()).toEqual({
      status: 200,
      body: { success: true, data: { message_id: "sent" } },
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].tag).toBeUndefined();
    expect(send.mock.calls[1][0]).toEqual({ ...send.mock.calls[0][0], tag: "HUMAN_AGENT" });
  });

  it("tries only once more, and shows what Meta said after the 7 days", async () => {
    send.mockRejectedValue(windowClosed());
    const { status, body } = await reply();
    expect(status).toBe(502);
    expect(body.error).toContain("outside of allowed window");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["another refusal by Meta", new MetaApiError(551, undefined, undefined, "Not available")],
    ["an account that lost access", new TokenExpiredError("Expired")],
    ["a send that may have gone out", new DeliveryUnconfirmedError(new Error("pending"))],
    ["a network failure", new Error("network")],
  ])("does not try again after %s", async (_name, error) => {
    send.mockRejectedValue(error);
    expect((await reply()).status).toBe(502);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not try again outside Connect, whose app is the one allowed to", async () => {
    connection.provider = "META";
    send.mockRejectedValue(windowClosed());
    expect((await reply()).status).toBe(502);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps the generic message for an unknown failure", async () => {
    send.mockRejectedValue(new Error("internal detail"));
    const { body } = await reply();
    expect(body).toEqual({ success: false, error: "Failed to send message" });
  });
});
