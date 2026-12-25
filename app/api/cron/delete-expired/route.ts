import { NextRequest, NextResponse } from "next/server";
import { isCronRequest } from "@/lib/cron-auth";
import { prisma } from "@/lib/db/client";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

/** The terms promised in the privacy policy (app/privacy/page.tsx). */
export async function GET(request: NextRequest) {
  if (!isCronRequest(request)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const { count: webhookEvents } = await prisma.webhookEvent.deleteMany({
    where: { createdAt: { lt: daysAgo(90) } },
  });
  // app/api/webhook/route.ts keeps the start of a notice it could not verify.
  const excerpts = await prisma.$executeRaw`
    DELETE FROM "OperationalEvent"
     WHERE "createdAt" < ${daysAgo(90)} AND payload ? 'bodyPreview'`;
  // No sale after this long: the invoice is from another business of the same
  // Stripe account.
  const stripePayments = await prisma.$executeRaw`
    DELETE FROM "StripePayment" AS payment
     WHERE payment."createdAt" < ${daysAgo(90)}
       AND NOT EXISTS (
         SELECT 1 FROM "Conversion" AS sale
          WHERE sale."funnelId" = payment."funnelId"
            AND sale.provider = 'stripe'
            AND sale."externalId" = payment."invoiceId")`;
  // shortcut: a click without a person counts as its own visitor, so clicks one
  // person repeated over a year ago add up in the all-time totals of a campaign.
  // Put a random id per person here if those totals have to stay the same.
  const { count: linkClicks } = await prisma.linkClick.updateMany({
    where: {
      createdAt: { lt: daysAgo(365) },
      OR: [{ recipientHash: { not: null } }, { ipHash: { not: null } }],
    },
    data: { recipientHash: null, ipHash: null },
  });
  const { count: visits } = await prisma.visit.updateMany({
    where: { arrivedAt: { lt: daysAgo(365) } },
    data: { visitorId: null, arrivedAt: null },
  });
  // The browser drops the code by itself in 12 months, so after them and without
  // an arrival that has it, no other can come.
  await prisma.$executeRaw`
    UPDATE "Contact" AS contact SET "visitorId" = NULL
     WHERE contact."visitorId" IS NOT NULL
       AND contact."createdAt" < ${daysAgo(365)}
       AND NOT EXISTS (SELECT 1 FROM "Visit" WHERE "visitorId" = contact."visitorId")`;
  return NextResponse.json({
    success: true,
    data: { webhookEvents, excerpts, stripePayments, linkClicks, visits },
  });
}
