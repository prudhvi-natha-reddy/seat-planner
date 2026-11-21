import mongoose from "mongoose";

/**
 * One row per Razorpay webhook delivery we have processed, for support: what came and what we did.
 * Inserted in the SAME transaction as the payment's effects (and as its permanent idempotency
 * record, processedWebhook.model.js), so "recorded" always means "applied".
 *
 * Kept 90 days, then deleted by the retention purge (lib/retention.js), which first makes sure the
 * event id is in the permanent record. Only a summary is stored, not the raw payload: the payload
 * carries the buyer's email, phone and card details, which we have no reason to keep. The money
 * itself (payment and refund ids, amounts) also lives on the order, which is not purged.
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
// The retention purge finds summaries older than 90 days (lib/retention.js).
webhookEventSchema.index({ processedAt: 1 });

export const WebhookEvent = mongoose.model("WebhookEvent", webhookEventSchema);
