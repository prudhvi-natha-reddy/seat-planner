import mongoose from "mongoose";
import { ROLES } from "@ticketing/shared";

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: ROLES, default: "buyer", required: true },
  },
  { timestamps: true },
);

// `_id` last: lists sort by { field, _id } (a stable page order), and the index then gives that
// order directly instead of an in-memory sort (Phase 9 step 3).
// Admin user list: filter by role, newest first. Also counts users per role (platform stats).
userSchema.index({ role: 1, createdAt: -1, _id: -1 });
userSchema.index({ createdAt: -1, _id: -1 });

export const User = mongoose.model("User", userSchema);
