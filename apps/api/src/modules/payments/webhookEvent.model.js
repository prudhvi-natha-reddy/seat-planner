import mongoose from "mongoose";

/**
 * One row per Razorpay webhook delivery we have processed. The unique providerEventId is the
 * idempotency guard: Razorpay retries deliveries (and may send one twice at once), and the row is
 * inserted in the SAME transaction as the payment's effects, so "recorded" always means "applied".
 *
 * Only a summary is stored, not the raw payload: the payload carries the buyer's email, phone and
 * card details, which we have no reason to keep.
 */
const webhookEventSchema = new mongoose.Schema(
  {
    providerEventId: { type: String, required: true },
    event: { type: String, required: true },
    providerOrderId: { type: String, default: null },
    providerPaymentId: { type: String, default: null },
    providerRefundId: { type: String, default: null },
    amountCents: { type: Number, default: null },
    /** What we did with it, for support: PAID, ALREADY_PAID, REFUNDED, UNKNOWN_ORDER, IGNORED... */
    outcome: { type: String, required: true },
    processedAt: { type: Date, required: true },
  },
  { timestamps: true },
);
webhookEventSchema.index({ providerEventId: 1 }, { unique: true, name: "uniq_provider_event" });
webhookEventSchema.index({ providerPaymentId: 1 });
// Support's order page lists the webhooks Razorpay sent about the order.
webhookEventSchema.index({ providerOrderId: 1 });

export const WebhookEvent = mongoose.model("WebhookEvent", webhookEventSchema);
