import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, mockRedis } = vi.hoisted(() => ({
  mockPrisma: {
    trackedLink: {
      findUnique: vi.fn(),
    },
    linkClick: {
      create: vi.fn(),
    },
  },
  mockRedis: { get: vi.fn(), set: vi.fn() },
}));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));
vi.mock("@/lib/queue/client", () => ({
  getRedisConnection: () => mockRedis,
}));
// `after` needs a live Next.js request; here the work it schedules just runs.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => void task(),
}));

import { GET, HEAD } from "../app/r/[slug]/route";

const POST = "17900000000000001";
const TOKEN = "AbCdEfGhIjKlMnOpQrSt_-";
const link = {
  id: "link_123",
  workspaceId: "workspace_123",
  automationId: "automation_123",
  destinationUrl: "https://example.com/offer",
  automation: { instagramAccountId: "instagram_account_123" },
};

function open(query = "", headers: Record<string, string> = {}, handler = GET) {
  return handler(
    new Request(`https://manychat-alternative.com/r/abc123${query}`, {
      headers,
    }) as Parameters<typeof GET>[0],
    { params: Promise.resolve({ slug: "abc123" }) }
  );
}
const locationOf = async (response: Promise<Response>) =>
  (await response).headers.get("location");

beforeEach(() => {
  vi.resetAllMocks();
  mockPrisma.trackedLink.findUnique.mockResolvedValue(link);
  mockPrisma.linkClick.create.mockResolvedValue({});
  mockRedis.get.mockResolvedValue(null);
  mockRedis.set.mockResolvedValue("OK");
});

describe("tracked link redirect route", () => {
  it("logs a workspace-isolated click and redirects to the destination", async () => {
    const response = await open("", {
      "user-agent": "vitest",
      referer: "https://instagram.com/",
      "x-forwarded-for": "203.0.113.10",
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://example.com/offer");
    expect(mockPrisma.trackedLink.findUnique).toHaveBeenCalledWith({
      where: { slug: "abc123" },
      select: expect.any(Object),
    });
    expect(mockPrisma.linkClick.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "workspace_123",
        automationId: "automation_123",
        instagramAccountId: "instagram_account_123",
        trackedLinkId: "link_123",
        mediaId: null,
        isBot: false,
        userAgent: "vitest",
        referrer: "https://instagram.com/",
      }),
    });
  });

  it("stores a valid recipient token and ignores a malformed one", async () => {
    for (const [query, expected] of [
      [`?r=${TOKEN}`, TOKEN],
      ["?r=not-a-token", null],
      ["", null],
    ] as const) {
      expect(await locationOf(open(query))).toBe("https://example.com/offer");
      expect(mockPrisma.linkClick.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ recipientHash: expected }),
      });
    }
  });

  it("redirects unknown slugs to the homepage without logging a click", async () => {
    mockPrisma.trackedLink.findUnique.mockResolvedValue(null);

    const response = await open();

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://manychat-alternative.com/");
    expect(mockPrisma.linkClick.create).not.toHaveBeenCalled();
    expect(mockRedis.get).not.toHaveBeenCalled();
  });
});

describe("the post behind the click", () => {
  it.each([
    ["https://example.com", `https://example.com/?utm_content=ig-${POST}`],
    [
      "https://example.com/?utm_source=instagram&utm_medium=dm&utm_campaign=anuncios",
      `https://example.com/?utm_source=instagram&utm_medium=dm&utm_campaign=anuncios&utm_content=ig-${POST}`,
    ],
    ["https://example.com/?a=x%20y&flag#planos", `https://example.com/?a=x%20y&flag&utm_content=ig-${POST}#planos`],
    ["https://example.com/?utm_content=18h#mcp", "https://example.com/?utm_content=18h#mcp"],
    ["tel:+5511999999999", "tel:+5511999999999"],
  ])("sends %s to %s", async (destinationUrl, expected) => {
    mockPrisma.trackedLink.findUnique.mockResolvedValue({ ...link, destinationUrl });

    expect(await locationOf(open(`?r=${TOKEN}&p=${POST}`))).toBe(expected);
    expect(mockPrisma.linkClick.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ mediaId: POST, recipientHash: TOKEN }),
    });
  });

  it("never passes the recipient on, and ignores a post that is not one", async () => {
    expect(await locationOf(open(`?r=${TOKEN}&p=${POST}`))).not.toContain(TOKEN);
    for (const post of ["media_1", "1%26x=2", "1".repeat(26), ""])
      expect(await locationOf(open(`?p=${post}`))).toBe("https://example.com/offer");
  });
});

describe("when the database fails", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("still redirects when the click cannot be stored", async () => {
    mockPrisma.linkClick.create.mockRejectedValue(new Error("database down"));

    expect(await locationOf(open(`?p=${POST}`))).toBe(
      `https://example.com/offer?utm_content=ig-${POST}`
    );
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledTimes(1));
  });

  it("remembers the destination of each link it reads", async () => {
    await open(`?p=${POST}`);

    expect(mockRedis.set).toHaveBeenCalledWith(
      "link_destination:abc123",
      "https://example.com/offer",
      "EX",
      expect.any(Number)
    );
  });

  it("redirects to the remembered destination when the link cannot be read", async () => {
    mockPrisma.trackedLink.findUnique.mockRejectedValue(new Error("database down"));
    mockRedis.get.mockResolvedValue("https://example.com/offer");

    expect(await locationOf(open(`?p=${POST}`))).toBe(
      `https://example.com/offer?utm_content=ig-${POST}`
    );
    expect(mockRedis.get).toHaveBeenCalledWith("link_destination:abc123");
    expect(mockPrisma.linkClick.create).not.toHaveBeenCalled();
  });

  it("does not wait for a database or a Redis that never answers", async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise(() => {});
      mockPrisma.trackedLink.findUnique.mockReturnValue(never);
      mockRedis.get.mockResolvedValue("https://example.com/offer");
      const remembered = open();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await locationOf(remembered)).toBe("https://example.com/offer");

      mockRedis.get.mockReturnValue(never);
      const lost = expect(open()).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(14_000);
      await lost;
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a slow database when no destination is remembered", async () => {
    vi.useFakeTimers();
    try {
      mockPrisma.trackedLink.findUnique.mockReturnValue(
        new Promise((resolve) => setTimeout(() => resolve(link), 3_000))
      );
      const slow = open(`?p=${POST}`);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await locationOf(slow)).toBe(
        `https://example.com/offer?utm_content=ig-${POST}`
      );
      expect(mockPrisma.trackedLink.findUnique).toHaveBeenCalledTimes(1);
      expect(mockPrisma.linkClick.create).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("redirects as usual when only Redis is down", async () => {
    mockRedis.set.mockRejectedValue(new Error("redis down"));

    expect(await locationOf(open())).toBe("https://example.com/offer");
    expect(mockPrisma.linkClick.create).toHaveBeenCalledTimes(1);
  });
});

describe("what is not a click", () => {
  it("answers HEAD with the same redirect and stores nothing", async () => {
    const response = await open(`?p=${POST}`, {}, HEAD);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `https://example.com/offer?utm_content=ig-${POST}`
    );
    expect(mockPrisma.linkClick.create).not.toHaveBeenCalled();
  });

  it.each([
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "meta-externalagent/1.1",
    "Facebot",
    "WhatsApp/2.24.20.89 A",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "TelegramBot (like TwitterBot)",
    "Mozilla/5.0 (compatible; Bytespider)",
  ])("marks %s as a robot, and still redirects it", async (userAgent) => {
    expect(await locationOf(open("", { "user-agent": userAgent }))).toBe(
      "https://example.com/offer"
    );
    expect(mockPrisma.linkClick.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isBot: true }),
    });
  });

  it.each([
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 360.0.0.30.110 (iPhone15,2; iOS 18_1; pt_BR)",
    "Mozilla/5.0 (Linux; Android 13; CUBOT X70 Build/TP1A) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 Instagram 360.0",
  ])("counts a person on %s", async (userAgent) => {
    await open("", { "user-agent": userAgent });
    expect(mockPrisma.linkClick.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isBot: false }),
    });
  });
});
