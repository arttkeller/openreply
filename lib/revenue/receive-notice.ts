import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import type { Funnel } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";

const TOLERANCE_SECONDS = 5 * 60;

/** `t=<seconds>,v1=<hmac>`, the format of Stripe. While a secret is being
 * replaced Stripe sends one v1 for each. */
function isSigned(rawBody: string, header: string | null, secret: string) {
  const parts = (header ?? "").split(",").map((part) => part.trim().split("="));
  const time = parts.find(([name]) => name === "t")?.[1];
  if (!time || !(Math.abs(Date.now() / 1000 - Number(time)) <= TOLERANCE_SECONDS))
    return false;
  const expected = createHmac("sha256", secret).update(`${time}.${rawBody}`).digest();
  return parts.some(([name, value = ""]) => {
    const received = Buffer.from(value, "hex");
    return (
      name === "v1" &&
      received.length === expected.length &&
      timingSafeEqual(received, expected)
    );
  });
}

/** Null as soon as it passes the limit, without reading the rest. */
export async function readText(request: Request, maxBytes: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Node can iterate the body. The browser types do not know it.
  const body = (request.body ?? []) as unknown as AsyncIterable<Uint8Array>;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const refuse = (status: number, error: string) =>
  NextResponse.json({ error }, { status });

function explain(error: unknown) {
  if (error instanceof SyntaxError || error instanceof ZodError)
    return refuse(400, "Invalid notice");
  // Only the kind of failure: the message can quote the person's data.
  console.error(
    "[Revenue] Notice not recorded:",
    error instanceof Error ? error.name : "unknown"
  );
  return refuse(500, "Not recorded; send it again.");
}

type Source = {
  secret: "siteSecret" | "stripeWebhookSecret";
  receivedAt: "lastSiteEventAt" | "lastStripeEventAt";
  header: string;
  maxBytes: number;
  /** False leaves the date alone, so the settings do not look connected. */
  record: (funnel: Funnel, notice: unknown) => Promise<void | false>;
};

/** The route behind an address that a site or Stripe calls. */
export function receiveNotices({ secret, receivedAt, header, maxBytes, record }: Source) {
  async function receive(request: Request, id: string) {
    const funnel = await prisma.funnel.findUnique({ where: { id } });
    const stored = funnel?.[secret];
    if (!funnel || !stored) return refuse(404, "Unknown address");

    const rawBody = await readText(request, maxBytes);
    if (rawBody === null) return refuse(413, "Notice too large");
    if (!isSigned(rawBody, request.headers.get(header), decryptToken(stored)))
      return refuse(401, "Invalid signature");

    if ((await record(funnel, JSON.parse(rawBody))) !== false)
      await prisma.funnel.update({ where: { id }, data: { [receivedAt]: new Date() } });
    return NextResponse.json({ success: true });
  }
  return async (
    request: Request,
    { params }: { params: Promise<{ funnelId: string }> }
  ) => receive(request, (await params).funnelId).catch(explain);
}
