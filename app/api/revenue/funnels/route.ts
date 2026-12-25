import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { encryptToken } from "@/lib/meta/oauth";
import {
  ConnectionError,
  readBody,
  withConnectionManagement,
} from "@/lib/zernio/route-handler";

const funnelSchema = z.object({
  name: z.string().trim().min(1).max(80),
  siteUrl: z
    .url({ protocol: /^https$/ })
    .max(200)
    .transform((url) => new URL(url).origin),
  instagramAccountId: z.string().nullable(),
  currency: z.string().trim().regex(/^[a-z]{3}$/i).toUpperCase(),
  stripeProductIds: z.array(z.string().regex(/^prod_\w{1,60}$/)).min(1).max(50),
});
const changeSchema = funnelSchema.partial().extend({
  id: z.string(),
  stripeWebhookSecret: z
    .string()
    .trim()
    .max(200)
    .startsWith("whsec_", "The signing secret starts with whsec_.")
    .optional(),
  newSiteSecret: z.literal(true).optional(),
});

const withFunnelManagement = (
  handler: Parameters<typeof withConnectionManagement>[1]
) =>
  withConnectionManagement(
    { name: "revenue", explain: ({ message }) => ({ error: message }) },
    handler
  );

const newSecret = () => randomBytes(32).toString("hex");

async function checkAccount(workspaceId: string, id: string | null | undefined) {
  if (id && !(await prisma.instagramAccount.count({ where: { id, workspaceId } })))
    throw new ConnectionError("This Instagram account is not in the workspace.");
}

export const GET = withFunnelManagement(async ({ workspaceId }) => {
  const funnels = await prisma.funnel.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      siteUrl: true,
      instagramAccountId: true,
      currency: true,
      stripeProductIds: true,
      stripeWebhookSecret: true,
      lastSiteEventAt: true,
      lastStripeEventAt: true,
    },
  });
  // Inside the query above, Prisma would read every arrival to keep one.
  const lastVisits = await Promise.all(
    funnels.map(({ id }) =>
      prisma.visit.findFirst({ where: { funnelId: id }, orderBy: { date: "desc" }, select: { date: true } })
    )
  );
  return NextResponse.json({
    success: true,
    data: funnels.map(({ stripeWebhookSecret, ...funnel }, index) => ({
      ...funnel,
      lastVisitOn: lastVisits[index]?.date.toISOString().slice(0, 10) ?? null,
      hasStripeSecret: Boolean(stripeWebhookSecret),
    })),
  });
});

/** Answers with the secret of the site: the only time it leaves the server. */
export const POST = withFunnelManagement(async ({ workspaceId }, request) => {
  const fields = await readBody(request, funnelSchema);
  await checkAccount(workspaceId, fields.instagramAccountId);
  const siteSecret = newSecret();
  const { id } = await prisma.funnel.create({
    data: { ...fields, workspaceId, siteSecret: encryptToken(siteSecret) },
    select: { id: true },
  });
  return NextResponse.json({ success: true, data: { id, siteSecret } });
});

export const PATCH = withFunnelManagement(async ({ workspaceId }, request) => {
  const { id, stripeWebhookSecret, newSiteSecret, ...fields } = await readBody(
    request,
    changeSchema
  );
  await checkAccount(workspaceId, fields.instagramAccountId);
  const siteSecret = newSiteSecret && newSecret();
  const { count } = await prisma.funnel.updateMany({
    where: { id, workspaceId },
    data: {
      ...fields,
      ...(stripeWebhookSecret && {
        stripeWebhookSecret: encryptToken(stripeWebhookSecret),
      }),
      ...(siteSecret && { siteSecret: encryptToken(siteSecret) }),
    },
  });
  if (!count) throw new ConnectionError("Funnel not found.", 404);
  return NextResponse.json({ success: true, data: { id, siteSecret } });
});
