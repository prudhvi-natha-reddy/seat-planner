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
}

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
