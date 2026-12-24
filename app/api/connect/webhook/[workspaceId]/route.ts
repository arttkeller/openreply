import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";
import {
  normalizeConnectEvent,
  verifyConnectSignature,
} from "@/lib/connect/normalize-event";
import { processInstagramWebhook } from "@/lib/queue/process-webhook";

const envelopeSchema = z.object({ instagramAccountId: z.string().min(1) });
const ignored = () => NextResponse.json({ success: true, ignored: true });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ workspaceId: string }> }
) {
  const { workspaceId } = await params;
  const connection = await prisma.connectConnection.findUnique({
    where: { workspaceId },
    select: { webhookSecret: true },
  });
  if (!connection?.webhookSecret)
    return NextResponse.json({ error: "Unknown subscription" }, { status: 404 });

  const rawBody = await request.text();
  if (
    !verifyConnectSignature({
      rawBody,
      signature: request.headers.get("x-blackai-signature"),
      timestamp: request.headers.get("x-blackai-timestamp"),
      secret: decryptToken(connection.webhookSecret),
    })
  )
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const envelope = envelopeSchema.safeParse(payload);
  if (!envelope.success) return ignored();
  // An account still on another provider is dropped here, so a comment never
  // gets two answers while accounts move to Connect.
  const account = await prisma.instagramAccount.findFirst({
    where: {
      workspaceId,
      provider: "CONNECT",
      connectAccountId: envelope.data.instagramAccountId,
    },
    select: { instagramId: true },
  });
  if (!account) return ignored();
  const normalized = normalizeConnectEvent({
    payload,
    instagramId: account.instagramId,
  });
  if (!normalized) return ignored();

  try {
    await processInstagramWebhook({
      payload: normalized,
      provider: "CONNECT",
      workspaceId,
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    // Only the kind of failure: the message can quote the customer's words.
    console.error(
      "[Connect Webhook] Processing failed:",
      error instanceof Error ? error.name : "unknown"
    );
    return NextResponse.json(
      { error: "Webhook processing failed; retry delivery." },
      { status: 500 }
    );
  }
}
