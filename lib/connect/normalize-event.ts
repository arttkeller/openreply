import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { toProfessionalId } from "@/lib/instagram/context";
import type { parseCommentEvents } from "@/lib/meta/webhook";

type InstagramPayload = Parameters<typeof parseCommentEvents>[0];
type EntryContent = Omit<InstagramPayload["entry"][number], "id" | "time">;

const TOLERANCE_MS = 5 * 60 * 1000;

const id = z.string().min(1);
const envelope = { occurredAt: z.string(), instagramAccountId: id };
const eventSchema = z.discriminatedUnion("type", [
  z.object({
    ...envelope,
    type: z.literal("instagram.comment"),
    data: z.object({
      commentId: id,
      text: z.string().nullish(),
      mediaId: id,
      originalMediaId: z.string().nullish(),
      fromId: id,
      fromUsername: z.string().nullish(),
    }),
  }),
  z.object({
    ...envelope,
    type: z.literal("instagram.message.received"),
    data: z.object({
      messageId: id,
      direction: z.enum(["in", "out"]),
      fromId: id,
      text: z.string().nullish(),
      storyReply: z
        .object({ storyId: z.string().nullish(), url: z.string().nullish() })
        .nullish(),
      storyMention: z.boolean().nullish(),
    }),
  }),
  z.object({
    ...envelope,
    type: z.literal("instagram.postback"),
    data: z.object({
      messageId: id,
      fromId: id,
      payload: z.string(),
      title: z.string().nullish(),
    }),
  }),
  z.object({
    ...envelope,
    type: z.literal("instagram.message.read"),
    data: z.object({ fromId: id }),
  }),
]);

type ConnectEvent = z.output<typeof eventSchema>;
type EventData<T extends ConnectEvent["type"]> = Extract<
  ConnectEvent,
  { type: T }
>["data"];

/** Connect signs "<timestamp>.<body>" again on every attempt, so a late
 * redelivery still carries a fresh timestamp. */
export function verifyConnectSignature({
  rawBody,
  signature,
  timestamp,
  secret,
}: {
  rawBody: string;
  signature: string | null;
  timestamp: string | null;
  secret: string;
}): boolean {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Date.now() - Number(timestamp) * 1000) > TOLERANCE_MS)
    return false;
  const received = /^sha256=([a-f0-9]{64})$/i.exec(signature ?? "")?.[1];
  if (!received) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest();
  return timingSafeEqual(Buffer.from(received, "hex"), expected);
}

function commentContent(
  data: EventData<"instagram.comment">,
  sender: { id: string }
): EntryContent {
  const media = {
    id: data.mediaId,
    ...(data.originalMediaId
      ? { original_media_id: data.originalMediaId }
      : {}),
  };
  const value = {
    id: data.commentId,
    text: data.text ?? "",
    from: { ...sender, username: data.fromUsername ?? undefined },
    media,
  };
  return { changes: [{ field: "comments", value }] };
}

function messageContent(
  data: EventData<"instagram.message.received">,
  sender: { id: string }
): EntryContent | null {
  if (data.direction === "out") return null;
  const story = data.storyReply && {
    id: data.storyReply.storyId ?? undefined,
    url: data.storyReply.url ?? undefined,
  };
  const message = {
    mid: data.messageId,
    text: data.text ?? "",
    ...(story ? { reply_to: { story } } : {}),
    ...(data.storyMention ? { attachments: [{ type: "story_mention" }] } : {}),
  };
  return { messaging: [{ sender, message }] };
}

function entryContent(
  event: ConnectEvent,
  sender: { id: string },
  time: number
): EntryContent | null {
  switch (event.type) {
    case "instagram.comment":
      return commentContent(event.data, sender);
    case "instagram.message.received":
      return messageContent(event.data, sender);
    case "instagram.postback": {
      const { messageId, payload, title } = event.data;
      const postback = { mid: messageId, payload, title: title ?? undefined };
      return { messaging: [{ sender, postback }] };
    }
    case "instagram.message.read":
      return { messaging: [{ sender, read: { watermark: time } }] };
  }
}

/** Converts an event to Meta's webhook format, which the queue and the ad lookup
 * already read. Null means there is nothing to process. */
export function normalizeConnectEvent({
  payload,
  instagramId,
}: {
  payload: unknown;
  instagramId: string;
}): InstagramPayload | null {
  const parsed = eventSchema.safeParse(payload);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join("."));
    // Other event types are not ours to read. A known type that does not fit
    // means Connect changed its format: say which fields, never their values.
    if (!fields.includes("type"))
      console.warn("[Connect Webhook] Unreadable event", { fields });
    return null;
  }
  const event = parsed.data;
  const time = Date.parse(event.occurredAt) || Date.now();
  const sender = {
    id: toProfessionalId(
      { accountId: event.instagramAccountId, instagramId },
      event.data.fromId
    ),
  };
  const content = entryContent(event, sender, time);
  return (
    content && {
      object: "instagram",
      entry: [{ id: instagramId, time, ...content }],
    }
  );
}
