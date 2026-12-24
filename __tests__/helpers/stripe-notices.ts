/**
 * Shaped like the notices Stripe really sent this kind of account in December
 * 2026 (api_version 2026-06-24.dahlia), cut to what matters and with made up
 * people. Disputes follow the API reference: the account never had one.
 */
const PRODUCT = "prod_shop";
const CREATED = 1798070137;

const event = (type: string, object: object, change: object = {}) => ({
  id: `evt_${type}`,
  object: "event",
  api_version: "2026-06-24.dahlia",
  created: CREATED,
  livemode: true,
  type,
  data: { object },
  ...change,
});

type InvoiceChange = {
  id?: string;
  amount?: number;
  reason?: string;
  product?: string;
  subscription?: string | null;
  metadata?: Record<string, string>;
  currency?: string;
  status_transitions?: { paid_at: number };
};

export function invoicePaid(
  {
    id = "in_1",
    amount = 4900,
    reason = "subscription_create",
    product = PRODUCT,
    subscription = "sub_1",
    metadata = {},
    ...change
  }: InvoiceChange = {},
  envelope: object = {}
) {
  return event(
    "invoice.paid",
    {
      id,
      object: "invoice",
      amount_due: amount,
      amount_paid: amount,
      billing_reason: reason,
      created: CREATED,
      currency: "brl",
      customer: "cus_1",
      customer_email: "maria@example.com",
      customer_name: "Maria",
      lines: {
        object: "list",
        data: [
          {
            id: "il_1",
            amount,
            pricing: {
              price_details: { price: "price_1", product },
              type: "price_details",
              unit_amount_decimal: String(amount),
            },
            quantity: 1,
          },
        ],
        has_more: false,
      },
      livemode: true,
      metadata: {},
      parent: subscription && {
        quote_details: null,
        subscription_details: { metadata: { userId: "usr-1", ...metadata }, subscription },
        type: "subscription_details",
      },
      status: "paid",
      status_transitions: { finalized_at: CREATED, paid_at: CREATED + 1 },
      ...change,
    },
    envelope
  );
}

export const invoicePaymentPaid = (invoice = "in_1", payment_intent = "pi_1") =>
  event("invoice_payment.paid", {
    id: `inpay_${invoice}`,
    object: "invoice_payment",
    amount_paid: 4900,
    amount_requested: 4900,
    created: CREATED,
    currency: "brl",
    invoice,
    is_default: true,
    livemode: true,
    payment: { payment_intent, type: "payment_intent" },
    status: "paid",
    status_transitions: { canceled_at: null, paid_at: CREATED + 1 },
  });

export const refund = (
  type: "created" | "updated" | "failed",
  { status = "succeeded", amount = 4900, payment_intent = "pi_1", id = "re_1", currency = "brl" } = {}
) =>
  event(`refund.${type}`, {
    id,
    object: "refund",
    amount,
    charge: "ch_1",
    created: CREATED + 1000,
    currency,
    payment_intent,
    reason: "requested_by_customer",
    status,
  });

export const dispute = (
  type: "created" | "closed" | "funds_withdrawn" | "funds_reinstated",
  { status = "needs_response", moved = [-4900], settled = "brl" } = {}
) =>
  event(`charge.dispute.${type}`, {
    id: "du_1",
    object: "dispute",
    amount: 4900,
    balance_transactions: moved.map((amount) => ({
      object: "balance_transaction",
      amount,
      currency: settled,
      fee: 5500,
    })),
    charge: "ch_1",
    created: CREATED + 2000,
    currency: "brl",
    livemode: true,
    payment_intent: "pi_1",
    status,
  });
