import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    connectConnection: { findUnique: vi.fn() },
    instagramAccount: { findFirst: vi.fn() },
  },
}));
vi.mock("@/lib/db/client", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (value: string) => value }));
vi.mock("@/lib/auth", () => ({ getCurrentWorkspaceId: async () => "workspace" }));

import { NextRequest } from "next/server";
import { GET as readList } from "@/app/api/instagram/conversations/route";
import { GET as readThread } from "@/app/api/instagram/conversations/[id]/route";
import { MessageBubble } from "@/components/message-bubble";

const fetchMock = vi.fn();
const reply = (body: unknown) => fetchMock.mockResolvedValueOnce(Response.json(body));
const fieldsAsked = () =>
  new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("fields");
const template = {
  data: [
    {
      generic_template: {
        title: "Here is your link",
        cta: [
          { title: "Open", type: "web_url", url: "https://open.example/r/secret" },
          { type: "postback" },
        ],
      },
    },
  ],
};
const connected = (provider: "META" | "CONNECT") => {
  mockPrisma.instagramAccount.findFirst.mockResolvedValue({
    id: "account", provider, workspaceId: "workspace", username: "shop",
    instagramId: "ig", connectAccountId: "app-scoped", zernioAccountId: null,
    accessToken: "token",
  });
  mockPrisma.connectConnection.findUnique.mockResolvedValue({ apiKey: "key" });
};
const openThread = async () => {
  const response = await readThread(
    new NextRequest("https://open.example/api/instagram/conversations/c1?instagramAccountId=account"),
    { params: Promise.resolve({ id: "c1" }) }
  );
  return (await response.json()).data.messages;
};
const openList = async () => {
  const response = await readList(
    new NextRequest("https://open.example/api/instagram/conversations?instagramAccountId=account")
  );
  return (await response.json()).data.conversations;
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("inbox messages with buttons", () => {
  it("reads the text and the button names on the direct Meta path", async () => {
    connected("META");
    reply({
      messages: {
        data: [
          { id: "m3", message: "", from: { id: "ig" }, attachments: template },
          { id: "m2", message: "", from: { id: "person" }, attachments: { data: [{ image_data: {} }] } },
          { id: "m1", message: "hi", from: { id: "person" } },
        ],
      },
    });
    const messages = await openThread();
    expect(messages).toMatchObject([
      { id: "m1", text: "hi", buttons: [], fromMe: false },
      { id: "m2", text: "", buttons: [], fromMe: false },
      { id: "m3", text: "Here is your link", buttons: ["Open"], fromMe: true },
    ]);
    expect(JSON.stringify(messages)).not.toContain("secret");
    expect(fieldsAsked()).toBe("messages{id,created_time,from,to,message,attachments}");
  });

  it("previews the text of a button message on the direct Meta path", async () => {
    connected("META");
    reply({
      data: [
        { id: "c1", participants: { data: [{ id: "ig" }, { id: "person" }] },
          messages: { data: [{ message: "", from: { id: "ig" }, attachments: template }] } },
        { id: "c2" },
      ],
    });
    expect(await openList()).toMatchObject([
      { id: "c1", lastMessage: { text: "Here is your link", fromMe: true } },
      { id: "c2", lastMessage: null },
    ]);
  });

  it("reads the text and the button names through Connect", async () => {
    connected("CONNECT");
    reply({
      data: [{ id: "m1", text: "Here is your link", buttons: ["Open"], fromId: "app-scoped", createdAt: null }],
    });
    expect(await openThread()).toMatchObject([
      { text: "Here is your link", buttons: ["Open"], fromMe: true },
    ]);
  });

  it("still opens a conversation while Connect does not send the buttons", async () => {
    connected("CONNECT");
    reply({ data: [{ id: "m1", text: "", fromId: "person", createdAt: null }] });
    expect(await openThread()).toMatchObject([{ text: "", buttons: [] }]);
  });
});

describe("message bubble", () => {
  const bubble = (message: { text: string; buttons?: string[] }) =>
    renderToStaticMarkup(
      createElement(MessageBubble, { message: { ...message, fromMe: true }, time: "13:47" })
    );

  it("shows the text and the name of each button", () => {
    const html = bubble({ text: "Here is your link", buttons: ["Open", "Later"] });
    for (const text of ["Here is your link", "Open", "Later", "13:47"])
      expect(html).toContain(`>${text}<`);
    expect(html).not.toContain("(no text)");
  });

  it("never shows an empty bubble, even for a message cached before buttons existed", () => {
    expect(bubble({ text: "" })).toContain("(no text)");
  });
});
