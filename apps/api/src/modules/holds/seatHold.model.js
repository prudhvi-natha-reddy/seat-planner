import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * One document per held seat. The unique { eventId, seatId } index is what guarantees a single winner
 * when many buyers grab the same seat at once: MongoDB lets only one insert of that key commit.
 *
 * A hold whose `expiresAt` has passed counts as FREE immediately (every query checks expiresAt), so
 * correctness never waits for a cleanup job. The TTL index below is only a garbage-collection backstop:
 * MongoDB's TTL monitor runs about once a minute, far too coarse to rely on for a 5-minute hold.
 */
const seatHoldSchema = new mongoose.Schema(
  {
    eventId: { type: ObjectId, ref: "Event", required: true },
    seatId: { type: ObjectId, ref: "Seat", required: true },
    orderId: { type: ObjectId, ref: "Order", required: true },
    userId: { type: ObjectId, ref: "User", required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
seatHoldSchema.index({ eventId: 1, seatId: 1 }, { unique: true, name: "uniq_hold_per_seat" });
seatHoldSchema.index({ orderId: 1 });
seatHoldSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SeatHold = mongoose.model("SeatHold", seatHoldSchema);
