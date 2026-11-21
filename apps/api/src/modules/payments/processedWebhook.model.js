import mongoose from "mongoose";

/**
 * One tiny document per Razorpay webhook event we have ever processed, kept FOREVER: the event id
 * (as `_id`, so it is unique by construction) and when. Nothing else: no payment, order or person.
 *
 * Why a separate collection: the webhook summaries (webhookEvent.model.js) are deleted after 90 days
 * (agreed retention, 2026-11-22), but Razorpay can redeliver an old event, and a redelivery must
 * never be processed as new. This record is written in the same transaction as the summary and the
 * payment's effects, so "recorded" still means "applied", and it outlives the summary.
 */
const processedWebhookSchema = new mongoose.Schema(
  { _id: { type: String, required: true } },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

export const ProcessedWebhook = mongoose.model(
  "ProcessedWebhook",
  processedWebhookSchema,
  "processedwebhooks",
);
