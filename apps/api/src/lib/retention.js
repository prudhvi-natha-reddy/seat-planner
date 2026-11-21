import { startIntervalTask } from "./intervalTask.js";
import { WebhookEvent } from "../modules/payments/webhookEvent.model.js";
import { ProcessedWebhook } from "../modules/payments/processedWebhook.model.js";

/**
 * Data retention (agreed 2026-11-22):
 *  - webhook summaries: deleted 90 days after they were processed (here);
 *  - every webhook event id: kept forever in processedwebhooks, so an old redelivery is never
 *    processed as new;
 *  - finished (DONE) outbox jobs: deleted 90 days after they finished, by a TTL index
 *    (outboxJob.model.js); FAILED jobs stay until someone resolves them;
 *  - orders (with their payment and refund records) and the audit log: never deleted here; they
 *    follow the separate financial-records policy.
 */
export const WEBHOOK_SUMMARY_RETENTION_DAYS = 90;
const DAY = 86_400_000;

/**
 * Deletes webhook summaries older than the retention period, in batches. For each batch it first
 * records the event ids in the permanent collection (a no-op when they are there already, as they
 * are for everything processed since that collection exists), and only then deletes the summaries:
 * a summary is never removed while its event id is not safely recorded. A crash between the two
 * steps leaves the summaries for the next run.
 * @returns {Promise<number>} summaries deleted
 */
export async function purgeWebhookSummaries({
  now = new Date(),
  batchSize = 1000,
  maxBatches = 20,
} = {}) {
  const cutoff = new Date(now.getTime() - WEBHOOK_SUMMARY_RETENTION_DAYS * DAY);
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const old = await WebhookEvent.find(
      { processedAt: { $lt: cutoff } },
      { providerEventId: 1, processedAt: 1 },
    )
      .limit(batchSize)
      .lean();
    if (!old.length) break;
    await ProcessedWebhook.bulkWrite(
      old.map((w) => ({
        updateOne: {
          filter: { _id: w.providerEventId },
          update: { $setOnInsert: { createdAt: w.processedAt } },
          upsert: true,
        },
      })),
      { ordered: false, timestamps: false },
    );
    const r = await WebhookEvent.deleteMany({ _id: { $in: old.map((w) => w._id) } });
    deleted += r.deletedCount;
    if (old.length < batchSize) break;
  }
  return deleted;
}

/** Runs the purge every `intervalMs` (one unref'd interval; stop() waits for a run in hand). */
export const startRetentionTask = ({ intervalMs, purge = purgeWebhookSummaries }) =>
  startIntervalTask({ name: "retention purge", intervalMs, run: () => purge() });
