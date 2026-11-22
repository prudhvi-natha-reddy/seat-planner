import mongoose from "mongoose";
import {
  ORDER_STATUSES,
  ACTIVE_HOLD_STATUSES,
  REFUND_REASONS,
  REFUND_STATUSES,
  EXTRA_PAYMENT_REFUND_REASONS,
} from "@ticketing/shared";

const itemSchema = new mongoose.Schema(
  {
    seatId: { type: mongoose.Schema.Types.ObjectId, ref: "Seat", required: true },
    /** Copied from the section at hold time: later price edits never change an open order. */
    priceCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
  },
  { _id: false },
);

/** The captured Razorpay payment behind a PAID (or REFUNDED) order. */
const paymentSchema = new mongoose.Schema(
  {
    providerPaymentId: { type: String, required: true },
    amountCents: { type: Number, required: true },
    method: { type: String, default: null },
    capturedAt: { type: Date, required: true },
  },
  { _id: false },
);

/** Set when a paid order could not be fulfilled; the refund itself runs from the outbox. */
const refundSchema = new mongoose.Schema(
  {
    reason: { type: String, enum: REFUND_REASONS, required: true },
    status: { type: String, enum: REFUND_STATUSES, required: true },
    providerPaymentId: { type: String, required: true },
    providerRefundId: { type: String, default: null },
    amountCents: { type: Number, required: true },
    requestedAt: { type: Date, required: true },
    processedAt: { type: Date, default: null },
  },
  { _id: false },
);

/** The refund of an extra payment: the same states as the order's own refund, forward only. */
const extraRefundSchema = new mongoose.Schema(
  {
    reason: { type: String, enum: EXTRA_PAYMENT_REFUND_REASONS, required: true },
    status: { type: String, enum: REFUND_STATUSES, required: true },
    providerRefundId: { type: String, default: null },
    amountCents: { type: Number, required: true },
    requestedAt: { type: Date, required: true },
    processedAt: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * A captured payment the order did not keep (the buyer paid twice), and its refund (MS-7). Kept with
 * the order, a financial record, so it outlives the refund job and the webhook summaries (both
 * deleted after 90 days). Only Razorpay ids, amounts, the method name and times: no card, VPA, bank
 * or contact details.
 */
const extraPaymentSchema = new mongoose.Schema(
  {
    providerPaymentId: { type: String, required: true },
    /** The payment the order kept (or refunded): links original, duplicate and refund. */
    settledPaymentId: { type: String, required: true },
    amountCents: { type: Number, required: true },
    currency: { type: String, default: null },
    method: { type: String, default: null },
    /** When we confirmed the capture (as `payment.capturedAt`). */
    capturedAt: { type: Date, required: true },
    /** When it was recognised as an extra payment and its refund decided. */
    detectedAt: { type: Date, required: true },
    refund: { type: extraRefundSchema, required: true },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    eventId: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    items: { type: [itemSchema], required: true },
    totalCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
    status: { type: String, enum: ORDER_STATUSES, default: "PENDING", required: true },
    /** Hold deadline. Opening checkout extends it once, to the end of the payment window. */
    holdExpiresAt: { type: Date, required: true },
    idempotencyKey: { type: String },
    /** Razorpay's order id (order_...), set when checkout opens. */
    providerOrderId: { type: String },
    payment: { type: paymentSchema, default: undefined },
    refund: { type: refundSchema, default: undefined },
    // Absent (not empty) on orders paid once, so they stay out of the extra-payment indexes.
    extraPayments: { type: [extraPaymentSchema], default: undefined },
  },
  { timestamps: true },
);

// Webhooks and the checkout callback find our order by Razorpay's order id.
orderSchema.index(
  { providerOrderId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerOrderId: { $type: "string" } },
    name: "uniq_provider_order",
  },
);
// refund.processed / refund.failed webhooks name the payment that was refunded.
orderSchema.index(
  { "refund.providerPaymentId": 1 },
  { partialFilterExpression: { "refund.providerPaymentId": { $type: "string" } } },
);

// Retried hold requests return the original order. PARTIAL, not sparse: a compound sparse index still
// indexes every document that has ANY of its fields (every order has userId), so two key-less orders
// from one user would collide on { userId, null }. The partial filter indexes only orders with a key.
orderSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
    name: "uniq_user_idempotency_key",
  },
);
// One active hold per user per event, enforced by the database so two parallel requests from the same
// user cannot both get one. EXPIRED/CANCELLED/PAID orders fall out of the index.
orderSchema.index(
  { userId: 1, eventId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ACTIVE_HOLD_STATUSES } },
    name: "uniq_active_hold_per_user_event",
  },
);
orderSchema.index({ eventId: 1, status: 1 });
// `_id` last: lists sort by { field, _id } (a stable page order), and the index then gives that
// order directly instead of an in-memory sort (Phase 9 step 3).
orderSchema.index({ userId: 1, createdAt: -1, _id: -1 });
// Admin order list (newest first) and its refund-state filter ("show me failed refunds"). $exists,
// not $type: `{ "refund.status": "FAILED" }` falls inside an $exists filter, so it can be used.
orderSchema.index({ createdAt: -1, _id: -1 });
orderSchema.index(
  { "refund.status": 1, createdAt: -1, _id: -1 },
  { partialFilterExpression: { "refund.status": { $exists: true } } },
);
// Support search by Razorpay payment id (with the refund's payment id, above).
orderSchema.index(
  { "payment.providerPaymentId": 1 },
  { partialFilterExpression: { "payment.providerPaymentId": { $exists: true } } },
);
// Admin order list filtered by status, newest first. Without it a status filter (PAID, most orders)
// reads every matching order and sorts them in memory for each page.
orderSchema.index({ status: 1, createdAt: -1, _id: -1 });
// The expiry sweeper's query: active orders past their hold time, oldest first.
orderSchema.index({ status: 1, holdExpiresAt: 1 });
// Extra payments (MS-7): refund jobs, refund webhooks and support search find the order by the
// extra payment's id. Unique ACROSS orders. Within one order a unique multikey index does not stop
// a repeated value (the constraint is between documents), so the settle update guards that itself
// (`$ne` on the payment id, in its transaction).
orderSchema.index(
  { "extraPayments.providerPaymentId": 1 },
  {
    unique: true,
    partialFilterExpression: { "extraPayments.providerPaymentId": { $exists: true } },
    name: "uniq_extra_payment",
  },
);
// Support's refund-state filter and the failed-refund count include extra payments' refunds.
orderSchema.index(
  { "extraPayments.refund.status": 1, createdAt: -1, _id: -1 },
  { partialFilterExpression: { "extraPayments.refund.status": { $exists: true } } },
);

export const Order = mongoose.model("Order", orderSchema);
