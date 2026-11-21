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

// Admin user list: filter by role, newest first.
userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ createdAt: -1 });

export const User = mongoose.model("User", userSchema);
