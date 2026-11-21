import mongoose from "mongoose";

const seatSchema = new mongoose.Schema(
  {
    eventId: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    sectionId: { type: mongoose.Schema.Types.ObjectId, ref: "Section", required: true },
    rowLabel: { type: String, required: true },
    seatNumber: { type: Number, required: true },
    x: { type: Number, required: true },
    y: { type: Number, required: true },
  },
  { timestamps: true },
);
// Prevents duplicate seats. Its leading `eventId` field also serves "all seats of an event" queries,
// so the separate { eventId } index in the spec would be redundant.
seatSchema.index({ eventId: 1, rowLabel: 1, seatNumber: 1 }, { unique: true });
// The public seat map lists an event's seats top to bottom, left to right: read in this order
// instead of sorting up to 5,000 seats in memory on every page view. Seats are written once (when
// the map is generated), so the extra index costs almost nothing.
seatSchema.index({ eventId: 1, y: 1, x: 1 });

export const Seat = mongoose.model("Seat", seatSchema);
