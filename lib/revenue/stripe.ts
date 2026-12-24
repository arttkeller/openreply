import { z } from "zod";
import type { ConversionType, Funnel } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/db/client";
import { findOrigins, isTestVisit } from "@/lib/revenue/content";
import type { STRIPE_EVENTS } from "@/lib/revenue/stripe-events";

/** The version in which the fields read here were born. */
const OLDEST_VERSION = "2025-03-31";
const PROVIDER = "stripe";

const envelopeSchema = z.object({ id: z.string(), type: z.string() });
const eventSchema = z.object({
  api_version: z.string().nullish(),
  livemode: z.boolean(),
  data: z.object({ object: z.looseObject({ id: z.string() }) }),
});
const currency = z.string().toUpperCase();
const seconds = z.number().transform((value) => new Date(value * 1000));

const invoiceSchema = z.object({
  id: z.string(),
  amount_paid: z.number().int(),
  billing_reason: z.string().nullish(),
  created: seconds,
  currency,
  customer_email: z.string().nullish(),
  customer_name: z.string().nullish(),
  lines: z.object({
    data: z.array(
      z.object({
        pricing: z
          .object({ price_details: z.object({ product: z.string() }).nullish() })
          .nullish(),
      })
    ),
  }),
  parent: z
    .object({
      subscription_details: z
        .object({
          subscription: z.string(),
          metadata: z.record(z.string(), z.string()).nullish(),
        })
        .nullish(),
    })
    .nullish(),
  status_transitions: z.object({ paid_at: seconds.nullish() }),
});
const paymentSchema = z.object({
  invoice: z.string(),
  payment: z.object({
    payment_intent: z.string().nullish(),
    charge: z.string().nullish(),
  }),
});
const reversal = {
  id: z.string(),
  amount: z.number().int(),
  charge: z.string().nullish(),
  created: seconds,
  currency,
  payment_intent: z.string().nullish(),
};
const refundSchema = z.object({ ...reversal, status: z.string().nullish() });
const disputeSchema = z.object({
  ...reversal,
  status: z.string(),
  balance_transactions: z.array(z.object({ amount: z.number().int(), currency })),
});

type Invoice = z.output<typeof invoiceSchema>;
type Reversal = Omit<z.output<typeof refundSchema>, "status">;
type Context = { funnel: Funnel; live: boolean };

/** Shows up in Diagnostics. Never with the person's data. */
function report({ id: funnelId, workspaceId }: Funnel, message: string, id: string) {
  return prisma.operationalEvent.create({
    data: {
      workspaceId,
      source: "SYSTEM",
      level: "ERROR",
      message,
      payload: { funnelId, id },
    },
  });
}

function typeOf(
  { amount_paid, billing_reason, parent }: Invoice,
  earlier: { amountCents: number }[]
): ConversionType | null {
  if (billing_reason === "subscription_create") return "PURCHASE";
  if (amount_paid === 0) return null;
  // The coupon made everything free until now: this is the real purchase.
  if (earlier.length && earlier.every(({ amountCents }) => amountCents === 0))
    return "PURCHASE";
  if (billing_reason === "subscription_update") return "UPGRADE";
  return parent?.subscription_details ? "RENEWAL" : "PURCHASE";
}

type Metadata = Record<string, string | undefined>;

const visitsOf = (utm: Metadata) => ({
  first: {
    source: utm.first_utm_source,
    medium: utm.first_utm_medium,
    content: utm.first_utm_content,
  },
  last: { source: utm.utm_source, medium: utm.utm_medium, content: utm.utm_content },
});

/** Only a purchase creates the contact, never of someone who left, and never
 * without the account of the site: there would be no way to tell who it is. */
async function findContact(
  { funnel, live }: Context,
  invoice: Invoice,
  utm: Metadata,
  isPurchase: boolean
) {
  const funnelId = funnel.id;
  const externalId = utm.userId;
  if (!externalId || funnel.excludedContacts.includes(externalId)) return null;

  const where = { funnelId_externalId: { funnelId, externalId } };
  if (!isPurchase) return prisma.contact.findUnique({ where });
  const { first, last } = visitsOf(utm);
  return prisma.contact.upsert({
    where,
    create: {
      funnelId,
      externalId,
      name: invoice.customer_name,
      email: invoice.customer_email,
      isTest: !live || isTestVisit(first, last),
      firstTouchAt: z.coerce.date().safeParse(utm.first_touch_at).data,
      ...(await findOrigins(funnelId, { first, last })),
    },
    // Not empty: only then Prisma writes it as one ON CONFLICT statement.
    update: { externalId },
  });
}

/** Who bought and where they came from. */
async function findBuyer(context: Context, invoice: Invoice, isPurchase: boolean) {
  const utm = invoice.parent?.subscription_details?.metadata ?? {};
  const { first, last } = visitsOf(utm);
  const contact = await findContact(context, invoice, utm, isPurchase);
  return {
    contactId: contact?.id ?? null,
    isTest: contact?.isTest || !context.live || isTestVisit(first, last),
    ...(await findOrigins(context.funnel.id, { first, last }, contact)),
  };
}

async function recordInvoice(context: Context, invoice: Invoice) {
  const { id: funnelId, stripeProductIds } = context.funnel;
  const isOurs = invoice.lines.data.some(({ pricing }) =>
    stripeProductIds.includes(pricing?.price_details?.product ?? "")
  );
  if (!isOurs) return;

  const subscriptionId = invoice.parent?.subscription_details?.subscription ?? null;
  const earlier = subscriptionId
    ? await prisma.conversion.findMany({
        where: {
          funnelId,
          subscriptionId,
          type: { in: ["PURCHASE", "RENEWAL", "UPGRADE"] },
          externalId: { not: invoice.id },
        },
        orderBy: { occurredAt: "asc" },
        select: {
          amountCents: true,
          contactId: true,
          isTest: true,
          firstSource: true,
          firstContentId: true,
          lastSource: true,
          lastContentId: true,
        },
      })
    : [];
  const type = typeOf(invoice, earlier);
  if (!type) return;

  // What follows a purchase stays on the content that brought it. The purchase
  // itself can arrive late, after an invoice that could not create the contact.
  const isFollowUp = invoice.billing_reason !== "subscription_create";
  const { contactId, isTest, firstSource, firstContentId, lastSource, lastContentId } =
    (isFollowUp && earlier[0]) || (await findBuyer(context, invoice, type === "PURCHASE"));
  await prisma.conversion.createMany({
    data: {
      funnelId,
      type,
      provider: PROVIDER,
      externalId: invoice.id,
      subscriptionId,
      amountCents: invoice.amount_paid,
      currency: invoice.currency,
      occurredAt: invoice.status_transitions.paid_at ?? invoice.created,
      contactId,
      isTest,
      firstSource,
      firstContentId,
      lastSource,
      lastContentId,
    },
    skipDuplicates: true,
  });
}

const paymentRefs = ({ payment_intent, charge }: Partial<Reversal>) =>
  [payment_intent, charge].filter((ref) => typeof ref === "string");

/** Kept for every business of the account: the notice does not say which. */
async function recordPayment(
  { funnel }: Context,
  { invoice, payment }: z.output<typeof paymentSchema>
) {
  await prisma.stripePayment.createMany({
    data: paymentRefs(payment).map((paymentRef) => ({
      funnelId: funnel.id,
      invoiceId: invoice,
      paymentRef,
    })),
    skipDuplicates: true,
  });
}

/** Takes money out of the sale it belongs to. A `final` amount replaces the one
 * already there, and no late notice changes it back. */
async function recordReversal(
  { funnel }: Context,
  type: "REFUND" | "DISPUTE",
  object: Reversal,
  { amountCents, final }: { amountCents: number; final: boolean }
) {
  const funnelId = funnel.id;
  const pairs = await prisma.stripePayment.findMany({
    where: { funnelId, paymentRef: { in: paymentRefs(object) } },
  });
  if (!pairs.length) {
    await report(funnel, "Stripe returned money of a payment that is not recorded here: it is older than the connection, or from another business and over 90 days old.", object.id);
    return;
  }
  const sale = await prisma.conversion.findFirst({
    where: {
      funnelId,
      provider: PROVIDER,
      externalId: { in: pairs.map(({ invoiceId }) => invoiceId) },
    },
  });
  if (!sale) return; // Another business.

  const key = { funnelId, provider: PROVIDER, externalId: object.id };
  const data = {
    ...key,
    type,
    amountCents,
    currency: object.currency,
    occurredAt: object.created,
    subscriptionId: sale.subscriptionId,
    contactId: sale.contactId,
    isTest: sale.isTest,
    firstSource: sale.firstSource,
    firstContentId: sale.firstContentId,
    lastSource: sale.lastSource,
    lastContentId: sale.lastContentId,
  };
  if (final)
    await prisma.conversion.upsert({
      where: { funnelId_provider_externalId: key },
      create: data,
      update: { amountCents },
    });
  else await prisma.conversion.createMany({ data, skipDuplicates: true });
}

function recordRefund(context: Context, refund: z.output<typeof refundSchema>) {
  const undone = refund.status === "failed" || refund.status === "canceled";
  return recordReversal(context, "REFUND", refund, {
    amountCents: undone ? 0 : -refund.amount,
    final: undone,
  });
}

type Dispute = z.output<typeof disputeSchema>;

/** Stripe can return only a part, when the rest was refunded before. These
 * amounts are in the currency the account receives in: when it is another one,
 * only a won dispute counts as returned. */
function stillOut({ amount: disputed, currency: charged, status, balance_transactions }: Dispute) {
  if (balance_transactions.some((moved) => moved.currency !== charged))
    return status === "won" ? 0 : -disputed;
  return Math.min(0, balance_transactions.reduce((sum, { amount }) => sum + amount, 0));
}

const recordDispute =
  (returned: boolean) => (context: Context, dispute: Dispute) =>
    recordReversal(context, "DISPUTE", dispute, {
      amountCents: returned ? stillOut(dispute) : -dispute.amount,
      final: returned,
    });

function reader<T extends z.ZodType>(
  schema: T,
  record: (context: Context, object: z.output<T>) => Promise<void>
) {
  return async (context: Context, object: { id: string }) => {
    const parsed = schema.safeParse(object);
    if (parsed.success) await record(context, parsed.data);
    else await report(context.funnel, "Stripe sent a notice in a format OpenReply does not know.", object.id);
  };
}

const refund = reader(refundSchema, recordRefund);
const READERS: Record<(typeof STRIPE_EVENTS)[number], ReturnType<typeof reader>> = {
  "invoice.paid": reader(invoiceSchema, recordInvoice),
  "invoice_payment.paid": reader(paymentSchema, recordPayment),
  "refund.created": refund,
  "refund.updated": refund,
  "refund.failed": refund,
  "charge.dispute.funds_withdrawn": reader(disputeSchema, recordDispute(false)),
  "charge.dispute.funds_reinstated": reader(disputeSchema, recordDispute(true)),
};

/** False when nothing this endpoint sends can be read. */
export async function recordStripeEvent(funnel: Funnel, notice: unknown) {
  const { id, type } = envelopeSchema.parse(notice);
  // The Thin format, which Stripe recommends, does not bring the invoice.
  if (type.startsWith("v1.")) {
    await report(funnel, "The Stripe endpoint uses the Thin format. Create it again with the Snapshot format.", id);
    return false;
  }
  if (!Object.hasOwn(READERS, type)) return;
  const event = eventSchema.parse(notice);
  if ((event.api_version ?? "") < OLDEST_VERSION) {
    await report(funnel, "The Stripe endpoint uses an old API version. Create it again with the latest one.", id);
    return false;
  }
  await READERS[type as keyof typeof READERS](
    { funnel, live: event.livemode },
    event.data.object
  );
}
