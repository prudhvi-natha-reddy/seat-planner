import mongoose from "mongoose";

const sectionSchema = new mongoose.Schema(
  {
    eventId: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    name: { type: String, required: true, trim: true },
    /** Minor currency units (paise). */
    priceCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
    color: { type: String, required: true },
  },
  { timestamps: true },
);
sectionSchema.index({ eventId: 1 });

export const Section = mongoose.model("Section", sectionSchema);
