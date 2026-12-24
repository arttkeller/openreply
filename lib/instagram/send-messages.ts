import { createHash, randomUUID } from "node:crypto";
import * as meta from "@/lib/meta/client";
import { connectCall, type ConnectOutcome } from "@/lib/connect/client";
import {
  zernioRequest,
  ZernioApiError,
  ZernioDeliveryUnconfirmedError,
} from "@/lib/zernio/client";
import type {
  ConnectContext,
  InstagramContext,
  ZernioContext,
} from "./context";
import { DeliveryUnconfirmedError } from "./delivery-errors";

type Button =
  | { type: "url"; title: string; url: string }
  | { type: "postback"; title: string; payload: string };

/** Lets a person answer up to 7 days after the last message, instead of 24
 * hours. Meta forbids it on automatic messages, so only the inbox may use it. */
type PersonTag = "HUMAN_AGENT";

type OutgoingMessage = {
  recipientId?: string;
  commentId?: string;
  postId?: string;
  text: string;
  buttons?: Button[];
  tag?: PersonTag;
};

function idempotencyKeyFor(
  context: ZernioContext | ConnectContext,
  path: string,
  body: unknown
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        operationId: context.operationId ?? randomUUID(),
        path,
        body,
      })
    )
    .digest("hex");
}

function sendMessage({
  context,
  ...message
}: OutgoingMessage & { context: ZernioContext | ConnectContext }) {
  return context.provider === "CONNECT"
    ? sendConnectMessage({ context, ...message })
    : sendZernioMessage({ context, ...message });
}

// The last wait outlives a restart of Connect, which every deploy of it causes.
const CONNECT_RETRY_DELAYS_MS = [1_000, 10_000];

// A refusal proves that the message is not out. Meta's codes 1 and 2 are unknown
// errors, so they prove nothing. After an unclear attempt, only Meta's own
// refusal (422) says something about that attempt.
function isRefusal(
  { status, error }: Extract<ConnectOutcome<unknown>, { ok: false }>,
  unclear: boolean
): boolean {
  if ([1, 2].includes(error.code)) return false;
  if (status === 422) return true;
  return !unclear && status >= 400 && status < 500;
}

// `retryDelays` needs an idempotency key: Connect stores the key before it calls
// Meta and never sends the same one twice.
async function sendThroughConnect({
  request,
  idField,
  retryDelays = [],
  unclear = false,
}: {
  request: Parameters<typeof connectCall>[0];
  idField: "messageId" | "id";
  retryDelays?: number[];
  unclear?: boolean;
}): Promise<string> {
  const outcome = await connectCall<{ messageId?: string; id?: string }>(
    request
  );
  const id = outcome.ok ? outcome.data[idField] : undefined;
  if (id) return id;
  if (!outcome.ok && isRefusal(outcome, unclear)) throw outcome.error;
  const [delay, ...remaining] = retryDelays;
  if (outcome.status < 500 || delay === undefined)
    throw new DeliveryUnconfirmedError(
      outcome.ok ? new Error("Connect returned no id") : outcome.error
    );
  await new Promise((resolve) => setTimeout(resolve, delay));
  return sendThroughConnect({
    request,
    idField,
    retryDelays: remaining,
    unclear: true,
  });
}

async function sendConnectMessage({
  context,
  recipientId,
  commentId,
  text,
  buttons,
  tag,
}: OutgoingMessage & { context: ConnectContext }) {
  const path = "/messages";
  const body = {
    accountId: context.accountId,
    recipient: commentId ? { commentId } : { id: recipientId },
    text: buttons ? text.slice(0, 640) : text,
    ...(buttons
      ? {
          buttons: buttons.map((button) =>
            button.type === "url" ? { ...button, type: "web_url" } : button
          ),
        }
      : {}),
    ...(tag ? { tag } : {}),
  };
  const messageId = await sendThroughConnect({
    request: {
      apiKey: context.apiKey,
      path,
      method: "POST",
      body,
      idempotencyKey: idempotencyKeyFor(context, path, body),
    },
    idField: "messageId",
    retryDelays: CONNECT_RETRY_DELAYS_MS,
  });
  return {
    message_id: messageId,
    ...(recipientId ? { recipient_id: recipientId } : {}),
  };
}

async function sendZernioMessage({
  context,
  recipientId,
  commentId,
  postId,
  text,
  buttons,
}: OutgoingMessage & { context: ZernioContext }) {
  const path = commentId
    ? `/inbox/comments/${encodeURIComponent(postId ?? commentId)}/${encodeURIComponent(commentId)}/private-reply`
    : `/inbox/conversations/${encodeURIComponent(recipientId!)}/messages`;
  const body = {
    accountId: context.accountId,
    message: buttons ? text.slice(0, 640) : text,
    ...(buttons ? { buttons } : {}),
  };
  const idempotencyKey = idempotencyKeyFor(context, path, body);
  const result = await zernioRequest<{
    messageId?: string;
    data?: { messageId: string };
  }>({
    apiKey: context.apiKey,
    path,
    method: "POST",
    body,
    ...(commentId ? {} : { idempotencyKey }),
  }).catch((error: unknown) => {
    // A send may have succeeded upstream before a network/5xx failure. The
    // service releases idempotency claims on non-2xx, so do not auto-resend.
    if (error instanceof ZernioApiError && error.code >= 500)
      throw new ZernioDeliveryUnconfirmedError();
    throw error;
  });
  const messageId = result?.messageId ?? result?.data?.messageId;
  if (!messageId) throw new ZernioDeliveryUnconfirmedError();
  return {
    message_id: messageId,
    ...(recipientId ? { recipient_id: recipientId } : {}),
  };
}

function linkButtons(buttons: meta.LinkButton[]): Button[] {
  return buttons
    .slice(0, 3)
    .map(({ title, url }) => ({ type: "url", title: title.slice(0, 20), url }));
}

export async function sendPrivateReply({
  context,
  instagramAccountId,
  commentId,
  message,
  postId,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  commentId: string;
  message: string;
  postId?: string;
}) {
  if (context.provider === "META")
    return meta.sendPrivateReply(
      context.accessToken,
      instagramAccountId,
      commentId,
      message
    );
  return sendMessage({ context, commentId, postId, text: message });
}

export async function sendPrivateReplyWithButton({
  context,
  instagramAccountId,
  commentId,
  text,
  buttonTitle,
  payload,
  postId,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  commentId: string;
  text: string;
  buttonTitle: string;
  payload: string;
  postId?: string;
}) {
  if (context.provider === "META")
    return meta.sendPrivateReplyWithButton(
      context.accessToken,
      instagramAccountId,
      commentId,
      text,
      buttonTitle,
      payload
    );
  return sendMessage({
    context,
    commentId,
    postId,
    text: text,
    buttons: [{ type: "postback", title: buttonTitle.slice(0, 20), payload }],
  });
}

export async function sendDirectMessageWithButton({
  context,
  instagramAccountId,
  userId,
  text,
  buttonTitle,
  payload,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  userId: string;
  text: string;
  buttonTitle: string;
  payload: string;
}) {
  if (context.provider === "META")
    return meta.sendDirectMessageWithButton(
      context.accessToken,
      instagramAccountId,
      userId,
      text,
      buttonTitle,
      payload
    );
  return sendMessage({
    context,
    recipientId: userId,
    text: text,
    buttons: [{ type: "postback", title: buttonTitle.slice(0, 20), payload }],
  });
}

export async function sendPrivateReplyWithLinkButton({
  context,
  instagramAccountId,
  commentId,
  text,
  buttons,
  postId,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  commentId: string;
  text: string;
  buttons: meta.LinkButton[];
  postId?: string;
}) {
  if (context.provider === "META")
    return meta.sendPrivateReplyWithLinkButton(
      context.accessToken,
      instagramAccountId,
      commentId,
      text,
      buttons
    );
  return sendMessage({
    context,
    commentId,
    postId,
    text: text,
    buttons: linkButtons(buttons),
  });
}

export async function sendDirectMessage({
  context,
  instagramAccountId,
  userId,
  message,
  tag,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  userId: string;
  message: string;
  /** Only Connect sends it: the permission belongs to its Meta app. */
  tag?: PersonTag;
}) {
  if (context.provider === "META")
    return meta.sendDirectMessage(
      context.accessToken,
      instagramAccountId,
      userId,
      message
    );
  return sendMessage({ context, recipientId: userId, text: message, tag });
}

export async function sendDirectMessageWithLinkButton({
  context,
  instagramAccountId,
  userId,
  text,
  buttons,
}: {
  context: InstagramContext;
  instagramAccountId: string;
  userId: string;
  text: string;
  buttons: meta.LinkButton[];
}) {
  if (context.provider === "META")
    return meta.sendDirectMessageWithLinkButton(
      context.accessToken,
      instagramAccountId,
      userId,
      text,
      buttons
    );
  return sendMessage({
    context,
    recipientId: userId,
    text: text,
    buttons: linkButtons(buttons),
  });
}

export async function sendCommentReply({
  context,
  commentId,
  message,
  postId,
}: {
  context: InstagramContext;
  commentId: string;
  message: string;
  postId?: string;
}) {
  if (context.provider === "META")
    return meta.sendCommentReply(context.accessToken, commentId, message);
  if (context.provider === "CONNECT")
    return {
      id: await sendThroughConnect({
        request: {
          apiKey: context.apiKey,
          path: `/comments/${encodeURIComponent(commentId)}/replies`,
          method: "POST",
          body: { accountId: context.accountId, message },
        },
        idField: "id",
      }),
    };
  const result = await zernioRequest<{ data: { commentId: string } }>({
    apiKey: context.apiKey,
    path: `/inbox/comments/${encodeURIComponent(postId ?? commentId)}`,
    method: "POST",
    body: { accountId: context.accountId, commentId, message },
  }).catch((error: unknown) => {
    if (error instanceof ZernioApiError && error.code >= 500) throw new ZernioDeliveryUnconfirmedError();
    throw error;
  });
  if (!result?.data?.commentId) throw new ZernioDeliveryUnconfirmedError();
  return { id: result.data.commentId };
}
