import * as meta from "@/lib/meta/client";
import { connectRequest } from "@/lib/connect/client";
import { zernioRequest } from "@/lib/zernio/client";
import {
  toProfessionalId,
  type ConnectContext,
  type InstagramContext,
} from "./context";

type ConnectMessage = {
  text: string;
  buttons?: string[];
  fromId: string | null;
  createdAt: string | null;
};

function fromConnectMessage(
  context: ConnectContext,
  id: string,
  message: ConnectMessage
): meta.InstagramMessage {
  return {
    id,
    message: message.text,
    buttons: message.buttons,
    created_time: message.createdAt ?? undefined,
    from: message.fromId
      ? { id: toProfessionalId(context, message.fromId) }
      : undefined,
  };
}

async function readConnectConversations(
  context: ConnectContext,
  { limit, after, details }: meta.ConversationPageRequest
): Promise<meta.ConversationPage> {
  const query = new URLSearchParams({
    accountId: context.accountId,
    limit: String(limit),
    ...(after ? { after } : {}),
    ...(details ? {} : { details: "false" }),
  });
  const { data, nextCursor } = await connectRequest<{
    data: {
      id: string;
      updatedTime: string | null;
      participants: { id: string; username: string | null }[];
      lastMessage: ConnectMessage | null;
    }[];
    nextCursor: string | null;
  }>({ apiKey: context.apiKey, path: `/conversations?${query}` });
  return {
    data: data.map((c) => ({
      id: c.id,
      updated_time: c.updatedTime ?? undefined,
      participants: {
        data: c.participants.map((p) => ({
          id: toProfessionalId(context, p.id),
          username: p.username ?? undefined,
        })),
      },
      // Connect sends the preview without the message id.
      ...(c.lastMessage
        ? {
            messages: { data: [fromConnectMessage(context, c.id, c.lastMessage)] },
          }
        : {}),
    })),
    ...(nextCursor
      ? { paging: { next: nextCursor, cursors: { after: nextCursor } } }
      : {}),
  };
}

export async function getConversations({
  context,
  igUserId,
}: {
  context: InstagramContext;
  igUserId: string;
}): Promise<meta.InstagramConversation[]> {
  if (context.provider === "META")
    return meta.getConversations(context.accessToken, igUserId);
  if (context.provider === "CONNECT")
    return meta.collectConversations((page) =>
      readConnectConversations(context, page)
    );
  const result = await zernioRequest<{
    data: {
      id: string;
      participantId?: string;
      participantUsername?: string;
      updatedTime: string;
      lastMessage: string;
    }[];
  }>({
    apiKey: context.apiKey,
    path: `/inbox/conversations?accountId=${encodeURIComponent(context.accountId)}&limit=50`,
  });
  // The list has no sender for lastMessage. Leave the optional preview absent
  // rather than attribute it to the wrong person or fetch every full thread.
  return result.data.map((c) => ({
    id: c.id,
    updated_time: c.updatedTime,
    participants: {
      data: c.participantId
        ? [
            { id: c.participantId, username: c.participantUsername },
            { id: igUserId },
          ]
        : [],
    },
  }));
}

export async function getConversationMessages({
  context,
  conversationId,
}: {
  context: InstagramContext;
  conversationId: string;
}): Promise<meta.InstagramMessage[]> {
  if (context.provider === "META")
    return meta.getConversationMessages(context.accessToken, conversationId);
  if (context.provider === "CONNECT") {
    const { data } = await connectRequest<{
      data: (ConnectMessage & { id: string })[];
    }>({
      apiKey: context.apiKey,
      path: `/conversations/${encodeURIComponent(conversationId)}/messages?accountId=${encodeURIComponent(context.accountId)}`,
    });
    return data.map((m) => fromConnectMessage(context, m.id, m));
  }
  const result = await zernioRequest<{
    messages: {
      id: string;
      message: string;
      senderId?: string;
      direction: string;
      createdAt?: string;
    }[];
  }>({
    apiKey: context.apiKey,
    path: `/inbox/conversations/${encodeURIComponent(conversationId)}/messages?accountId=${encodeURIComponent(context.accountId)}&limit=20&sortOrder=desc`,
  });
  return result.messages.map((m) => ({
    id: m.id,
    message: m.message,
    created_time: m.createdAt,
    from:
      m.direction === "outgoing"
        ? { id: context.instagramId }
        : m.senderId
          ? { id: m.senderId }
          : undefined,
  }));
}
