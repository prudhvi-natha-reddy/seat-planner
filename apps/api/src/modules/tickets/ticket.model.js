import mongoose from "mongoose";
import { TICKET_STATUSES } from "@ticketing/shared";

const { ObjectId } = mongoose.Schema.Types;

const ticketSchema = new mongoose.Schema(
  {
    orderId: { type: ObjectId, ref: "Order", required: true },
    eventId: { type: ObjectId, ref: "Event", required: true },
    seatId: { type: ObjectId, ref: "Seat", required: true },
    userId: { type: ObjectId, ref: "User", required: true },
    status: { type: String, enum: TICKET_STATUSES, default: "VALID", required: true },
    /** true while the ticket occupies its seat. Set false on cancel/refund so the seat can be resold. */
    isLive: { type: Boolean, default: true, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/**
 * THE FINAL GUARD against double booking. At most one live ticket per seat, enforced by MongoDB itself,
 * whatever happens to holds, caches or application code. Partial: cancelled/refunded tickets
 * (isLive: false) drop out of the index, so the seat can be sold again.
 */
ticketSchema.index(
  { eventId: 1, seatId: 1 },
  { unique: true, partialFilterExpression: { isLive: true }, name: "uniq_live_ticket_per_seat" },
);
ticketSchema.index({ userId: 1, createdAt: -1 });
ticketSchema.index({ orderId: 1 });

export const Ticket = mongoose.model("Ticket", ticketSchema);
