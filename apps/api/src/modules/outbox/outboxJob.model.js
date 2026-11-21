import mongoose from "mongoose";

export const OUTBOX_TYPES = ["refund", "email", "reconcile"];
export const OUTBOX_STATUSES = ["PENDING", "DONE", "FAILED"];

/**
 * Transactional outbox. Work that talks to the outside world (a Razorpay refund, an email) cannot be
 * part of a MongoDB transaction, and doing it right after commit is lost if the process dies in
 * between. So the transaction that decides "refund this" or "email these tickets" inserts a job here,
 * atomically with the decision, and a worker carries it out afterwards, retrying until it succeeds.
 *
 * Delivery is at least once: a crash after the side effect but before `DONE` repeats it. Refunds are
 * therefore checked against Razorpay before being created (see outbox.handlers.js); an email may,
 * rarely, arrive twice.
 */
const outboxJobSchema = new mongoose.Schema(
  {
    type: { type: String, enum: OUTBOX_TYPES, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    /** Same key = same job, enqueued once (e.g. one refund per payment, however often it is decided). */
    dedupeKey: { type: String },
    status: { type: String, enum: OUTBOX_STATUSES, default: "PENDING", required: true },
    attempts: { type: Number, default: 0 },
    /** Due time; while a worker runs the job it is pushed forward by the lease (crash = retry later). */
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: null },
    doneAt: { type: Date, default: null },
  },
  { timestamps: true },
);
outboxJobSchema.index({ status: 1, nextAttemptAt: 1 });
// Retention (agreed 2026-11-22): a DONE job is deleted by MongoDB 90 days after it finished. FAILED
// and PENDING jobs never match the filter, so a failed job stays until someone resolves it.
export const DONE_JOB_RETENTION_DAYS = 90;
outboxJobSchema.index(
  { doneAt: 1 },
  {
    name: "ttl_done_jobs",
    expireAfterSeconds: DONE_JOB_RETENTION_DAYS * 86_400,
    partialFilterExpression: { status: "DONE" },
  },
);
// Support's order page lists the order's jobs (refunds, emails). $exists, not $type: an equality on
// the id falls inside an $exists filter, so MongoDB can use it (see lib/db.js, onStringIndex).
outboxJobSchema.index(
  { "payload.orderId": 1 },
  { partialFilterExpression: { "payload.orderId": { $exists: true } } },
);
outboxJobSchema.index(
  { dedupeKey: 1 },
  {
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: "string" } },
    name: "uniq_outbox_dedupe",
  },
);

export const OutboxJob = mongoose.model("OutboxJob", outboxJobSchema);
