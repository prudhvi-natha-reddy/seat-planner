import mongoose from "mongoose";
import { APPLICATION_STATUSES } from "@ticketing/shared";

const { ObjectId } = mongoose.Schema.Types;

/** A buyer asking to become an organizer. An admin approves (role -> organizer) or rejects it. */
const organizerApplicationSchema = new mongoose.Schema(
  {
    userId: { type: ObjectId, ref: "User", required: true },
    organization: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    status: { type: String, enum: APPLICATION_STATUSES, default: "PENDING", required: true },
    reviewedBy: { type: ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
    /** The admin's written reason (also in the audit log). */
    decisionReason: { type: String, default: null },
  },
  { timestamps: true },
);
// One PENDING application per user, enforced by MongoDB (two quick submits cannot both land).
organizerApplicationSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "PENDING" },
    name: "uniq_pending_application",
  },
);
// `_id` last: lists sort by { field, _id } (a stable page order), and the index then gives that
// order directly instead of an in-memory sort (Phase 9 step 3).
// A buyer's latest application (sorted by createdAt only: one per user at a time, no paging).
organizerApplicationSchema.index({ userId: 1, createdAt: -1 });
organizerApplicationSchema.index({ status: 1, createdAt: -1, _id: -1 });
// The admin list with no filter, newest first.
organizerApplicationSchema.index({ createdAt: -1, _id: -1 });

export const OrganizerApplication = mongoose.model(
  "OrganizerApplication",
  organizerApplicationSchema,
);
