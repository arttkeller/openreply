import { createHmac } from "node:crypto";
import type { Funnel, Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";
import { unitsOf } from "@/lib/revenue/format";
import { postPublic } from "@/lib/utils/post-public";

const content = { select: { title: true, permalink: true } };
const PARTS = { funnel: true, contact: true, firstContent: content, lastContent: content };
type Conversion = Prisma.ConversionGetPayload<{ include: typeof PARTS }>;
type Destination = Pick<Funnel, "outgoingUrl" | "outgoingSecret">;

const touch = (source: Conversion["firstSource"], from: Conversion["firstContent"]) => ({
  source: source.toLowerCase(),
  title: from?.title ?? null,
  link: from?.permalink ?? null,
});

/** What the other tool gets. The same id can come again: after a try whose
 * answer was lost, or when the amount of a refund changes. */
const noticeOf = (conversion: Conversion) => ({
  id: conversion.id,
  event: conversion.type.toLowerCase(),
  test: false,
  business: conversion.funnel.name,
  occurredAt: conversion.occurredAt.toISOString(),
  amount: conversion.amountCents / unitsOf(conversion.currency),
  currency: conversion.currency,
  contact: conversion.contact && {
    id: conversion.contact.externalId,
    name: conversion.contact.name,
    email: conversion.contact.email,
  },
  firstTouch: touch(conversion.firstSource, conversion.firstContent),
  lastTouch: touch(conversion.lastSource, conversion.lastContent),
});

/** Signed as the site and Stripe sign what they send here: see receive-notice.ts. */
async function send({ outgoingUrl, outgoingSecret }: Destination, notice: ReturnType<typeof noticeOf>) {
  if (!outgoingUrl || !outgoingSecret) return null;
  const body = JSON.stringify(notice);
  const time = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", decryptToken(outgoingSecret)).update(`${time}.${body}`).digest("hex");
  return postPublic(decryptToken(outgoingUrl), body, {
    "content-type": "application/json",
    "x-openreply-signature": `t=${time},v1=${signature}`,
  });
}

/** Read again at each try: the person can have been deleted since, the address
 * taken out, or the contact marked as a test. */
export async function sendConversion(id: string) {
  const conversion = await prisma.conversion.findUnique({ where: { id }, include: PARTS });
  if (!conversion || conversion.isTest) return;
  // Without the person, a signup says nothing.
  if (conversion.type === "LEAD" && !conversion.contact) return;
  const status = await send(conversion.funnel, noticeOf(conversion));
  if (status === null) return;
  if (status < 200 || status > 299) throw new Error(`The tool answered ${status}.`);
  await prisma.funnel.update({ where: { id: conversion.funnelId }, data: { lastSentAt: new Date() } });
}

/** With every field filled in, as the tools learn the format from it. */
export const sendSample = (funnel: Funnel) =>
  send(funnel, {
    id: "test",
    event: "purchase",
    test: true,
    business: funnel.name,
    occurredAt: new Date().toISOString(),
    amount: 49.9,
    currency: funnel.currency,
    contact: { id: "test", name: "Test person", email: "test@example.com" },
    firstTouch: { source: "instagram", title: "Test post", link: "https://www.instagram.com/" },
    lastTouch: { source: "meta_ads", title: "Test ad", link: null },
  });
