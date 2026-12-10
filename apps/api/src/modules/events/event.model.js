import mongoose from "mongoose";
import { EVENT_STATUSES, PURCHASE_LIMIT } from "@ticketing/shared";

const eventSchema = new mongoose.Schema(
  {
    organizerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    venue: { type: String, required: true, trim: true },
    startsAt: { type: Date, required: true },
    salesOpenAt: { type: Date, required: true },
    salesCloseAt: { type: Date, required: true },
    status: { type: String, enum: EVENT_STATUSES, default: "draft", required: true },
    /** Most tickets one buyer may own for this event, across all their orders. */
    maxTicketsPerBuyer: {
      type: Number,
      min: PURCHASE_LIMIT.MIN,
      max: PURCHASE_LIMIT.MAX,
      default: PURCHASE_LIMIT.DEFAULT,
      validate: Number.isInteger,
    },
  },
  { timestamps: true },
);
// `_id` last: lists sort by { field, _id } (a stable page order), and the index then gives that
// order directly instead of an in-memory sort (Phase 9 step 3).
// Public list: published events, soonest first.
eventSchema.index({ status: 1, startsAt: 1, _id: 1 });
// "My events, newest first" for organizers.
eventSchema.index({ organizerId: 1, createdAt: -1, _id: -1 });
// Upgrade U2 (D9): the organizer Dashboard's "upcoming", soonest first.
eventSchema.index({ organizerId: 1, startsAt: 1, _id: 1 });

export const Event = mongoose.model("Event", eventSchema);
