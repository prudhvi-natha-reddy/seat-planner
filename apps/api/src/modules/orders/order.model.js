import mongoose from "mongoose";
import { ORDER_STATUSES } from "@ticketing/shared";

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
    idempotencyKey: { type: String }, // used from Phase 4
    providerOrderId: { type: String }, // used from Phase 6
  },
  { timestamps: true },
);
// Sparse: orders without an idempotency key (Phase 3) must not collide on null.
orderSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true, sparse: true });
orderSchema.index({ eventId: 1, status: 1 });
orderSchema.index({ userId: 1, createdAt: -1 });

export const Order = mongoose.model("Order", orderSchema);
