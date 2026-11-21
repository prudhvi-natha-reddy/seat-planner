import mongoose from "mongoose";

export async function connectDb(uri) {
  await mongoose.connect(uri);
  await ensureIndexes();
  return mongoose.connection;
}

export const disconnectDb = () => mongoose.disconnect();

/**
 * Build every registered model's collection and indexes BEFORE serving traffic. Mongoose would do this
 * in the background, but the unique indexes are what make double booking impossible: if the first
 * burst of requests arrived before the index existed, two holds on one seat could both succeed.
 * Also pre-creates collections, so transactions never have to create one implicitly.
 */
export async function ensureIndexes() {
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await dropSupersededIndexes();
}

/**
 * Indexes replaced in Phase 9 step 3 by a superset with `_id` appended (so paginated lists, which
 * sort by `{ field, _id }`, are read in index order instead of sorted in memory), or by one whose
 * partial filter MongoDB can use. Every query the old index served, the new one serves, so the old
 * one only costs writes. All non-unique, and dropped only after init() built the replacements.
 * Databases created after this step never had them.
 */
export const SUPERSEDED_INDEXES = {
  events: ["status_1_startsAt_1", "organizerId_1_createdAt_-1"],
  users: ["role_1_createdAt_-1", "createdAt_-1"],
  orders: ["userId_1_createdAt_-1", "createdAt_-1", "refund.status_1_createdAt_-1"],
  auditlogs: ["at_-1", "targetType_1_targetId_1_at_-1", "actorId_1_at_-1", "action_1_at_-1"],
  // Step 5 (clarification 7): `_id` kept only where a list sorts by it, so these two step-3
  // versions go back to their earlier form.
  organizerapplications: ["status_1_createdAt_-1", "userId_1_createdAt_-1__id_-1"],
  scanlogs: ["staffId_1_scannedAt_-1", "eventId_1_scannedAt_-1__id_-1"],
  // Phase 9 step 5: the session check needs endedAt in the index.
  refreshtokens: ["familyId_1"],
};

async function dropSupersededIndexes() {
  const { db } = mongoose.connection;
  for (const [collection, names] of Object.entries(SUPERSEDED_INDEXES)) {
    const existing = new Set((await db.collection(collection).indexes()).map((i) => i.name));
    for (const name of names.filter((n) => existing.has(n))) {
      // Another instance starting at the same moment may have dropped it first: that is fine.
      await db
        .collection(collection)
        .dropIndex(name)
        .catch((err) => {
          if (err.codeName !== "IndexNotFound") throw err;
        });
    }
  }
}

/**
 * Equality on a field whose index is PARTIAL on `{ $type: "string" }`: the unique Razorpay order id,
 * the refund's payment id and the outbox dedupe key. MongoDB uses a partial index only when the query
 * provably falls inside its filter; `{ field: "x" }` does not count (it scans the whole collection),
 * `{ field: { $eq: "x", $type: "string" } }` does. Checked by test/queryPlans.test.js.
 * (The indexes themselves are left as they are: changing a unique index's filter means dropping it,
 * and for that moment nothing would stop duplicates.)
 * @param {string} value
 */
export const onStringIndex = (value) => ({ $eq: value, $type: "string" });

/**
 * Runs `fn(session)` in a transaction. The driver retries the WHOLE function on transient errors
 * (e.g. a WriteConflict when two requests touch the same seat), so `fn` must be safe to re-run:
 * no side effects outside the session (emit events / send emails only after this resolves).
 * @template T
 * @param {(session: mongoose.ClientSession) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/** True for a unique-index violation, whether from a single insert or a bulk insert. */
export const isDuplicateKeyError = (err) =>
  err?.code === 11000 ||
  (Array.isArray(err?.writeErrors) && err.writeErrors.some((w) => w.code === 11000));
