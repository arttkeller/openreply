/** What the endpoint in Stripe has to send. The settings screen lists these. */
export const STRIPE_EVENTS = [
  "invoice.paid",
  "invoice_payment.paid",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
] as const;
