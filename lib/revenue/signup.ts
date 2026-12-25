import { z } from "zod";
import type { Funnel } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { forgetVisitor } from "@/lib/revenue/arrivals";
import { findOrigins, isTestVisit } from "@/lib/revenue/content";

// Cut, not refused: a long link must not cost the signup.
const text = z
  .string()
  .transform((value) => value.trim().slice(0, 320) || null)
  .nullish();
const date = z.iso.datetime({ offset: true }).pipe(z.coerce.date());
const visit = z
  .object({
    source: text,
    medium: text,
    content: text,
    at: date.nullish().catch(null),
  })
  .nullish()
  .transform((value) => value ?? {});
// It ties the arrivals of public/visit.js to the person who accepted it.
const visitorId = z.uuid().nullish().catch(null);
const refusalSchema = z.object({ type: z.literal("refusal"), visitorId, externalId: text });
const signupSchema = z.object({
  type: z.literal("lead"),
  externalId: z.string().trim().min(1).max(200),
  name: text,
  email: text,
  occurredAt: date,
  first: visit,
  last: visit,
  visitorId,
});

/** The person refused being recognized. The account tells of the arrivals by another
 * browser too, or by this one before it lost its code. */
async function recordRefusal(funnelId: string, { visitorId, externalId }: z.infer<typeof refusalSchema>) {
  const contact = externalId
    ? await prisma.contact.findFirst({ where: { funnelId, externalId }, select: { visitorId: true } })
    : null;
  const codes = [visitorId, contact?.visitorId].filter((code) => typeof code === "string");
  await prisma.$transaction(codes.flatMap((code) => forgetVisitor(funnelId, code)));
}

/** What the server of a site tells. False for what is not a signup. */
export async function recordSiteNotice(funnel: Funnel, notice: unknown) {
  const refusal = refusalSchema.safeParse(notice);
  if (!refusal.success) return recordSignup(funnel, notice);
  await recordRefusal(funnel.id, refusal.data);
  return false;
}

/** One signup per account of the site, no matter how many times it is sent. */
export async function recordSignup(funnel: Funnel, notice: unknown) {
  const { externalId, name, email, occurredAt, first, last, visitorId } =
    signupSchema.parse(notice);
  if (funnel.excludedContacts.includes(externalId)) return;

  const funnelId = funnel.id;
  const origins = await findOrigins(funnelId, { first, last });
  const isTest = isTestVisit(first, last);
  const contact = await prisma.contact.upsert({
    where: { funnelId_externalId: { funnelId, externalId } },
    create: {
      funnelId,
      externalId,
      name,
      email,
      visitorId,
      isTest,
      ...origins,
      firstTouchAt: first.at ?? last.at,
      lastTouchAt: last.at ?? first.at,
    },
    // The purchase can arrive first. It already brought the origin.
    update: {
      externalId,
      name: name ?? undefined,
      email: email ?? undefined,
      visitorId: visitorId ?? undefined,
    },
  });
  await prisma.conversion.createMany({
    data: {
      funnelId,
      contactId: contact.id,
      type: "LEAD",
      provider: "site",
      externalId,
      isTest: contact.isTest,
      currency: funnel.currency,
      occurredAt,
      ...origins,
    },
    skipDuplicates: true,
  });
}
