import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectApiError, connectRequest } from "@/lib/connect/client";
import { isConfirmedSendRejection } from "@/lib/instagram/delivery-errors";
import {
  MetaApiError,
  PermissionError,
  RateLimitError,
  TokenExpiredError,
} from "@/lib/meta/client";

const fetchMock = vi.fn();
const request = { apiKey: "secret-key", path: "/accounts" };

function fail(status: number, code: string, message = "Refused") {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: { code, message, requestId: "r" } }), {
      status,
    })
  );
}

async function errorOf(promise: Promise<unknown>) {
  return promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: MetaApiError) => error
  );
}

describe("Connect client", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("calls the public API with the key and the idempotency key", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ messageId: "mid" }));
    await expect(
      connectRequest({
        ...request,
        path: "/messages",
        method: "POST",
        body: { text: "hi" },
        idempotencyKey: "key-12345",
      })
    ).resolves.toEqual({ messageId: "mid" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://connect.blackai.dev/api/v1/instagram/messages"
    );
    expect(init).toMatchObject({
      method: "POST",
      body: '{"text":"hi"}',
      cache: "no-store",
      headers: {
        Authorization: "Bearer secret-key",
        "Idempotency-Key": "key-12345",
      },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses CONNECT_API_URL when it is set", async () => {
    vi.stubEnv("CONNECT_API_URL", "https://connect-staging.blackai.dev/");
    fetchMock.mockResolvedValueOnce(Response.json({ data: [] }));
    await connectRequest(request);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://connect-staging.blackai.dev/api/v1/instagram/accounts"
    );
  });

  it.each([
    [422, "meta_190", TokenExpiredError, 190],
    [409, "instagram_reauth_required", TokenExpiredError, 190],
    [401, "invalid_api_key", TokenExpiredError, 190],
    [422, "meta_4", RateLimitError, 368],
    [422, "meta_17", RateLimitError, 368],
    [422, "meta_368", RateLimitError, 368],
    [429, "rate_limited", RateLimitError, 368],
    [422, "meta_100", PermissionError, 100],
    [422, "meta_200", PermissionError, 100],
    [409, "instagram_insights_not_granted", PermissionError, 100],
    [422, "meta_10", MetaApiError, 10],
    [422, "meta_551", MetaApiError, 551],
    [400, "invalid_text", ConnectApiError, 400],
    [403, "insufficient_scope", ConnectApiError, 403],
    [404, "instagram_account_not_found", ConnectApiError, 404],
    [409, "idempotency_conflict", ConnectApiError, 409],
  ])(
    "turns %i %s into a confirmed rejection of the right class",
    async (status, code, ErrorType, expectedCode) => {
      fail(status, code);
      const error = await errorOf(connectRequest(request));
      expect(error.constructor).toBe(ErrorType);
      expect(error.code).toBe(expectedCode);
      expect(isConfirmedSendRejection(error)).toBe(true);
    }
  );

  it.each([
    [202, "idempotency_pending", ConnectApiError, 202],
    [502, "meta_unavailable", ConnectApiError, 502],
    [500, "internal_error", ConnectApiError, 500],
    // Meta's "unknown error": the inbox loop reads this code, and a send may have gone out.
    [422, "meta_1", MetaApiError, 1],
    [422, "meta_2", MetaApiError, 2],
  ])(
    "never reads %i %s as a success or as a confirmed rejection",
    async (status, code, ErrorType, expectedCode) => {
      fail(status, code);
      const error = await errorOf(connectRequest(request));
      expect(error.constructor).toBe(ErrorType);
      expect(error.code).toBe(expectedCode);
      expect(isConfirmedSendRejection(error)).toBe(false);
    }
  );

  it.each([
    ["the network fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["the request times out", () => Promise.reject(new DOMException("timeout", "TimeoutError"))],
    ["a proxy answers in HTML", () => Promise.resolve(new Response("<h1>Bad Gateway</h1>", { status: 502 }))],
    ["a success has no JSON", () => Promise.resolve(new Response("ok"))],
  ])("reports Connect as unavailable when %s", async (_case, respond) => {
    fetchMock.mockImplementationOnce(respond);
    const error = await errorOf(connectRequest(request));
    expect(error).toBeInstanceOf(ConnectApiError);
    expect(error.code).toBe(502);
  });

  it("keeps the reason and the code in the message, never the key", async () => {
    fail(422, "meta_100", "Invalid button template");
    const error = await errorOf(connectRequest(request));
    expect(error.message).toContain("Invalid button template");
    expect(error.message).toContain("meta_100");
    expect(error.message).not.toContain("secret-key");
  });
});
