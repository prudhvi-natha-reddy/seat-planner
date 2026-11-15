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

export const User = mongoose.model("User", userSchema);
