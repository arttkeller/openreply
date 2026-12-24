import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ prisma: {} }));

import { DeliveryUnconfirmedError } from "@/lib/instagram/delivery-errors";
import {
  MetaApiError,
  PermissionError,
  RateLimitError,
  TokenExpiredError,
  sendCommentReply,
  sendDirectMessage,
  sendDirectMessageWithButton,
  sendDirectMessageWithLinkButton,
  sendPrivateReply,
  sendPrivateReplyWithButton,
  sendPrivateReplyWithLinkButton,
} from "@/lib/instagram/provider";

const context = {
  provider: "CONNECT" as const,
  apiKey: "secret",
  accountId: "app-scoped",
  instagramId: "ig",
  operationId: "job:campaign",
};
const toPerson = { context, instagramAccountId: "ig", userId: "person" };
const toComment = {
  context,
  instagramAccountId: "ig",
  commentId: "comment",
  postId: "post",
};
const link = { title: "Open the link right now", url: "https://example.com" };

const fetchMock = vi.fn();
const ok = (body: unknown) => () => Promise.resolve(Response.json(body));
const refuse = (status: number, code: string, message = "Refused") => () =>
  Promise.resolve(Response.json({ error: { code, message } }, { status }));
const down = () => Promise.reject(new TypeError("fetch failed"));

function answers(...replies: (() => Promise<Response>)[]) {
  for (const reply of replies) fetchMock.mockImplementationOnce(reply);
}
const bodyOf = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);
const keyOf = (call = 0) =>
  fetchMock.mock.calls[call][1].headers["Idempotency-Key"];

/** Runs a send to its end, skipping the waits between attempts. */
async function settle<T>(send: Promise<T>) {
  const result = send.then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error })
  );
  await vi.runAllTimersAsync();
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Connect sends", () => {
  it("tags a message only when asked, and does not reuse the key of the untagged one", async () => {
    answers(ok({ messageId: "one" }), ok({ messageId: "two" }));
    await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    await settle(sendDirectMessage({ ...toPerson, message: "hi", tag: "HUMAN_AGENT" }));
    expect(bodyOf(0)).not.toHaveProperty("tag");
    expect(bodyOf(1)).toEqual({ ...bodyOf(0), tag: "HUMAN_AGENT" });
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it.each([
    [
      "private reply",
      () => sendPrivateReply({ ...toComment, message: "hi" }),
      { recipient: { commentId: "comment" }, text: "hi" },
    ],
    [
      "private reply with a button",
      () => sendPrivateReplyWithButton({ ...toComment, text: "hi", buttonTitle: "Reveal", payload: "reveal:1" }),
      { recipient: { commentId: "comment" }, text: "hi", buttons: [{ type: "postback", title: "Reveal", payload: "reveal:1" }] },
    ],
    [
      "private reply with a link",
      () => sendPrivateReplyWithLinkButton({ ...toComment, text: "hi", buttons: [link] }),
      { recipient: { commentId: "comment" }, text: "hi", buttons: [{ type: "web_url", title: "Open the link right ", url: link.url }] },
    ],
    [
      "direct message",
      () => sendDirectMessage({ ...toPerson, message: "hi" }),
      { recipient: { id: "person" }, text: "hi" },
    ],
    [
      "direct message with a button",
      () => sendDirectMessageWithButton({ ...toPerson, text: "hi", buttonTitle: "Reveal", payload: "reveal:1" }),
      { recipient: { id: "person" }, text: "hi", buttons: [{ type: "postback", title: "Reveal", payload: "reveal:1" }] },
    ],
    [
      "direct message with a link",
      () => sendDirectMessageWithLinkButton({ ...toPerson, text: "hi", buttons: [link] }),
      { recipient: { id: "person" }, text: "hi", buttons: [{ type: "web_url", title: "Open the link right ", url: link.url }] },
    ],
  ])("sends a %s with the contract Connect expects", async (_name, send, body) => {
    answers(ok({ messageId: "mid" }));
    await expect(send()).resolves.toMatchObject({ message_id: "mid" });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/instagram\/messages$/);
    expect(bodyOf()).toEqual({ accountId: "app-scoped", ...body });
    expect(keyOf()).toMatch(/^[a-f0-9]{64}$/);
  });

  it("cuts the text at 640 characters only when there is a button", async () => {
    answers(ok({ messageId: "a" }), ok({ messageId: "b" }));
    const text = "x".repeat(900);
    await sendDirectMessageWithLinkButton({ ...toPerson, text, buttons: [link] });
    await sendDirectMessage({ ...toPerson, message: text });
    expect(bodyOf(0).text).toHaveLength(640);
    expect(bodyOf(1).text).toHaveLength(900);
  });

  it("keeps the key for the same job and changes it for another text or job", async () => {
    answers(...Array(4).fill(ok({ messageId: "mid" })));
    await sendDirectMessage({ ...toPerson, message: "hi" });
    await sendDirectMessage({ ...toPerson, message: "hi" });
    await sendDirectMessage({ ...toPerson, message: "other" });
    await sendDirectMessage({
      ...toPerson,
      context: { ...context, operationId: "job-2:campaign" },
      message: "hi",
    });
    expect(keyOf(1)).toBe(keyOf(0));
    expect(new Set([keyOf(0), keyOf(2), keyOf(3)]).size).toBe(3);
  });

  it.each([
    [422, "meta_190", TokenExpiredError],
    [422, "meta_368", RateLimitError],
    [429, "rate_limited", RateLimitError],
    [422, "meta_100", PermissionError],
    [422, "meta_10", MetaApiError],
    [404, "instagram_account_not_found", MetaApiError],
  ])("passes a confirmed rejection on, without a retry: %i %s", async (status, code, ErrorType) => {
    answers(refuse(status, code));
    const { error } = await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    expect(error).toBeInstanceOf(ErrorType);
    expect(error).not.toBeInstanceOf(DeliveryUnconfirmedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["202", refuse(202, "idempotency_pending")],
    ["Meta code 1", refuse(422, "meta_1")],
    ["Meta code 2", refuse(422, "meta_2")],
    ["an answer without a message id", ok({ messageId: "" })],
  ])("marks %s as unconfirmed and does not ask again", async (_name, reply) => {
    answers(reply);
    const { error } = await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    expect(error).toBeInstanceOf(DeliveryUnconfirmedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("repeats the same request with the same key while Connect is down", async () => {
    // No operation id, as in the inbox: the random key must still survive the retries.
    const inbox = { ...toPerson, context: { ...context, operationId: undefined } };
    answers(down, refuse(503, "unavailable"), ok({ messageId: "mid" }));
    const { value } = await settle(sendDirectMessage({ ...inbox, message: "hi" }));
    expect(value).toMatchObject({ message_id: "mid" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new Set([keyOf(0), keyOf(1), keyOf(2)]).size).toBe(1);
    expect(bodyOf(2)).toEqual(bodyOf(0));
  });

  it("gives up as unconfirmed after two repeats", async () => {
    answers(down, down, down);
    const { error } = await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    expect(error).toBeInstanceOf(DeliveryUnconfirmedError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("believes a refusal from Meta after an unclear attempt", async () => {
    answers(down, refuse(422, "meta_100", "Invalid button template"));
    const { error } = await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    expect(error).toBeInstanceOf(PermissionError);
  });

  it.each([
    [202, "idempotency_pending"],
    [401, "invalid_api_key"],
    [404, "instagram_account_not_found"],
    [409, "instagram_reauth_required"],
    [429, "rate_limited"],
  ])("does not take %i %s as proof after an unclear attempt", async (status, code) => {
    answers(down, refuse(status, code));
    const { error } = await settle(sendDirectMessage({ ...toPerson, message: "hi" }));
    expect(error).toBeInstanceOf(DeliveryUnconfirmedError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("Connect public replies", () => {
  const reply = { context, commentId: "comment/1", postId: "post", message: "Thanks" };

  it("answers the comment through Connect", async () => {
    answers(ok({ id: "reply" }));
    await expect(sendCommentReply(reply)).resolves.toEqual({ id: "reply" });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/comments\/comment%2F1\/replies$/);
    expect(bodyOf()).toEqual({ accountId: "app-scoped", message: "Thanks" });
    expect(keyOf()).toBeUndefined();
  });

  it.each([
    ["the connection drops", down],
    ["Connect answers 502", refuse(502, "meta_unavailable")],
    ["the answer has no id", ok({ id: "" })],
  ])("never repeats when %s, because it has no key", async (_name, respond) => {
    answers(respond);
    const { error } = await settle(sendCommentReply(reply));
    expect(error).toBeInstanceOf(DeliveryUnconfirmedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
