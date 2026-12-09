import mongoose from "mongoose";
import { AUDIT_ACTIONS, AUDIT_TARGETS, MAX_REASON_LENGTH } from "@ticketing/shared";

const { ObjectId } = mongoose.Schema.Types;

/**
 * One row per admin action: who did what to which record, why, and when. APPEND-ONLY through the
 * application: rows are only ever created (see recordAudit), and the hooks below make every Mongoose
 * update, replace or delete on this model throw, so no code path can rewrite history by accident.
 * (Someone with direct database access still could; that is what database roles are for.)
 */
const auditLogSchema = new mongoose.Schema(
  {
    actorId: { type: ObjectId, ref: "User", required: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    targetType: { type: String, enum: AUDIT_TARGETS, required: true },
    targetId: { type: ObjectId, required: true },
    reason: { type: String, required: true, trim: true, maxlength: MAX_REASON_LENGTH },
    /** Action-specific facts, e.g. { from: "user", to: "organizer" } for a role change. Rows written
     *  before the U1 role migration keep their legacy role names (buyer, staff). */
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    at: { type: Date, required: true },
  },
  // No updatedAt: an audit row is never updated.
  { timestamps: { createdAt: true, updatedAt: false } },
);

// `_id` last: lists sort by { field, _id } (a stable page order), and the index then gives that
// order directly instead of an in-memory sort (Phase 9 step 3).
auditLogSchema.index({ at: -1, _id: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, at: -1, _id: -1 });
auditLogSchema.index({ actorId: 1, at: -1, _id: -1 });
auditLogSchema.index({ action: 1, at: -1, _id: -1 });

export class AuditLogIsAppendOnly extends Error {
  constructor() {
    super("auditLogs is append-only: rows cannot be updated or deleted");
  }
}

function refuse() {
  throw new AuditLogIsAppendOnly();
}
for (const op of [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
]) {
  auditLogSchema.pre(op, { query: true, document: true }, refuse);
}
// doc.save() on an existing row is an update.
auditLogSchema.pre("save", function guardSave() {
  if (!this.isNew) refuse();
});
auditLogSchema.pre("insertMany", refuse); // bulk inserts would skip validation-by-design paths
auditLogSchema.pre("bulkWrite", refuse);

export const AuditLog = mongoose.model("AuditLog", auditLogSchema);
