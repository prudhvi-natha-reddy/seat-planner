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

export const Seat = mongoose.model("Seat", seatSchema);
