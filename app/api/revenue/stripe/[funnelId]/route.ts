import { receiveNotices } from "@/lib/revenue/receive-notice";
import { recordStripeEvent } from "@/lib/revenue/stripe";

export const POST = receiveNotices({
  secret: "stripeWebhookSecret",
  receivedAt: "lastStripeEventAt",
  header: "stripe-signature",
  maxBytes: 1024 * 1024,
  record: recordStripeEvent,
});
