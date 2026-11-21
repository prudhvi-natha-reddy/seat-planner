import mongoose from "mongoose";

/**
 * A single document that every transaction granting or removing the admin role writes first.
 *
 * Why: "never zero admins" is a rule about the whole set of admins, and two transactions that each
 * demote a DIFFERENT admin write different user documents. Under snapshot isolation each sees the
 * other admin still in place, both pass the "at least one admin left" check, and both commit: zero
 * admins (a write skew). Writing this one document as well puts them on the same document, so one
 * commits and the other gets a write conflict, re-runs, and sees the first one's change.
 */
const roleGuardSchema = new mongoose.Schema(
  { _id: { type: String }, version: { type: Number, default: 0 } },
  { timestamps: true },
);

export const ADMIN_ROLE_GUARD = "admin-role";
export const RoleGuard = mongoose.model("RoleGuard", roleGuardSchema);
