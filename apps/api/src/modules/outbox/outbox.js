import { logger } from "../../lib/logger.js";
import { startIntervalTask } from "../../lib/intervalTask.js";
import { OutboxJob } from "./outboxJob.model.js";
import { onStringIndex } from "../../lib/db.js";

/** How long a claimed job is reserved for its worker. A worker that dies mid-job frees it after this. */
export const LEASE_MS = 60_000;
export const MAX_ATTEMPTS = 15;
/** 5 s, 10 s, 20 s ... capped at 1 hour: about 5 hours of retrying before a job is FAILED. */
export const backoffMs = (attempts) => Math.min(3_600_000, 5000 * 2 ** (attempts - 1));

/**
 * Error text is stored on the job (a FAILED one is kept until someone resolves it), and a mail
 * server's rejection names the recipient. Support needs the reason, not the address.
 */
export const redactEmails = (text) => text.replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, "<email>");

/** A failure that retrying cannot fix (bad data, unknown job type): fail the job at once. */
export class PermanentJobError extends Error {}

/**
 * Adds a job INSIDE the caller's transaction, so it exists if and only if the transaction commits.
 * `runAt` schedules it for later (default: as soon as a worker is free).
 * With a dedupeKey it is an upsert rather than an insert: inside a transaction a duplicate-key error
 * would abort the caller's whole transaction, while an upsert of an existing key is a quiet no-op.
 */
export async function enqueue(session, { type, payload, dedupeKey, runAt = new Date() }) {
  const job = { type, payload, status: "PENDING", attempts: 0, nextAttemptAt: runAt };
  if (!dedupeKey) {
    await OutboxJob.create([job], { session });
    return;
  }
  await OutboxJob.updateOne(
    { dedupeKey: onStringIndex(dedupeKey) }, // the unique index, not a collection scan
    { $setOnInsert: { ...job, dedupeKey } },
    { upsert: true, session },
  );
}

/**
 * Claims and runs due jobs one at a time, up to `batchSize`. The claim is a single atomic
 * findOneAndUpdate (push nextAttemptAt out by the lease, count the attempt), so two workers, even in
 * two processes, never run the same job at once.
 * @param {{ handlers: Record<string, (payload: object, job: object) => Promise<void>>,
 *           onFailed?: (job: object) => Promise<void>, batchSize?: number }} opts
 * @returns {Promise<number>} jobs completed
 */
export async function runOutboxOnce({ handlers, onFailed, batchSize = 20 }) {
  let completed = 0;
  for (let i = 0; i < batchSize; i++) {
    const now = new Date();
    const job = await OutboxJob.findOneAndUpdate(
      { status: "PENDING", nextAttemptAt: { $lte: now } },
      { $set: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { sort: { nextAttemptAt: 1 }, new: true },
    ).lean();
    if (!job) break;

    // `attempts` in the filter: if our lease ran out and another worker re-claimed the job, our late
    // result must not overwrite theirs.
    const mine = { _id: job._id, attempts: job.attempts };
    try {
      const handler = handlers[job.type];
      if (!handler) throw new PermanentJobError(`no handler for job type "${job.type}"`);
      await handler(job.payload, job);
      await OutboxJob.updateOne(mine, {
        $set: { status: "DONE", doneAt: new Date(), lastError: null },
      });
      completed += 1;
    } catch (err) {
      const failed = err instanceof PermanentJobError || job.attempts >= MAX_ATTEMPTS;
      const lastError = redactEmails(String(err?.message ?? err)).slice(0, 500);
      await OutboxJob.updateOne(mine, {
        $set: failed
          ? { status: "FAILED", lastError }
          : { nextAttemptAt: new Date(Date.now() + backoffMs(job.attempts)), lastError },
      });
      const log = { err, jobId: String(job._id), type: job.type, attempts: job.attempts };
      if (!failed) {
        logger.warn(log, "outbox job failed, will retry");
        continue;
      }
      logger.error(log, "outbox job FAILED permanently; needs a human");
      await onFailed?.(job).catch((e) => logger.error({ err: e }, "outbox onFailed hook failed"));
    }
  }
  return completed;
}

export const startOutboxWorker = ({ intervalMs, handlers, onFailed }) =>
  startIntervalTask({
    name: "outbox",
    intervalMs,
    run: () => runOutboxOnce({ handlers, onFailed }),
  });
