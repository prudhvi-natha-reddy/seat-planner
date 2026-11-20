import mongoose from "mongoose";
import { ORDER_STATUSES, ACTIVE_HOLD_STATUSES } from "@ticketing/shared";

const itemSchema = new mongoose.Schema(
  {
    seatId: { type: mongoose.Schema.Types.ObjectId, ref: "Seat", required: true },
    /** Copied from the section at hold time: later price edits never change an open order. */
    priceCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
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
    holdExpiresAt: { type: Date, required: true },
    idempotencyKey: { type: String },
    providerOrderId: { type: String }, // used from Phase 7
  },
  { timestamps: true },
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
orderSchema.index({ userId: 1, createdAt: -1 });
// The expiry sweeper's query: PENDING orders past their hold time, oldest first.
orderSchema.index({ status: 1, holdExpiresAt: 1 });

export const Order = mongoose.model("Order", orderSchema);
