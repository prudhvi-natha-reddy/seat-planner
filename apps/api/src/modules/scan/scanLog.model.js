import mongoose from "mongoose";
import { SCAN_RESULTS, SCAN_REASONS } from "@ticketing/shared";

const { ObjectId } = mongoose.Schema.Types;

/**
 * Every scan at the gate, whatever the result: written in the same transaction that marks a ticket
 * used, so a ticket is never USED without the scan that used it, and the log is the full history
 * when a buyer disputes "I never got in".
 */
const scanLogSchema = new mongoose.Schema(
  {
    eventId: { type: ObjectId, ref: "Event", required: true },
    staffId: { type: ObjectId, ref: "User", required: true },
    /** null when the code could not be read as a genuine ticket (forged, edited, not ours). */
    ticketId: { type: ObjectId, ref: "Ticket", default: null },
    result: { type: String, enum: SCAN_RESULTS, required: true },
    reason: { type: String, enum: [...SCAN_REASONS, null], default: null },
    scannedAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
scanLogSchema.index({ ticketId: 1 });
scanLogSchema.index({ staffId: 1, scannedAt: -1 });
scanLogSchema.index({ eventId: 1, scannedAt: -1 });

export const ScanLog = mongoose.model("ScanLog", scanLogSchema);
