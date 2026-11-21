import mongoose from "mongoose";

const { ObjectId } = mongoose.Schema.Types;

/**
 * How many live tickets one buyer owns for one event: the purchase limit's ledger.
 *
 * Why a counter document instead of counting tickets? Under snapshot isolation, two transactions
 * that each COUNT the buyer's tickets can both see "4 of 6" and both add 2: neither writes a document
 * the other reads, so MongoDB sees no conflict (a "write skew"). Making every ticket-issuing
 * transaction update THIS document, conditionally, puts the two on the same document: one commits,
 * the other gets a write conflict, re-runs, and sees the new count.
 */
const purchaseCountSchema = new mongoose.Schema(
  {
    eventId: { type: ObjectId, ref: "Event", required: true },
    userId: { type: ObjectId, ref: "User", required: true },
    tickets: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);
purchaseCountSchema.index({ eventId: 1, userId: 1 }, { unique: true, name: "uniq_purchase_count" });

export const PurchaseCount = mongoose.model("PurchaseCount", purchaseCountSchema);
