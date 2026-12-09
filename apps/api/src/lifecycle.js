import { createServer } from "node:http";
import { connectDb, disconnectDb } from "./lib/db.js";
import { createRedis } from "./lib/redis.js";
import { logger as defaultLogger } from "./lib/logger.js";
import { createApp } from "./app.js";
import { startHoldSweeper } from "./modules/holds/holdSweeper.js";
import { attachRealtime } from "./modules/realtime/realtime.js";
import { razorpayFromEnv } from "./modules/payments/razorpay.js";
import { createPaymentsService } from "./modules/payments/payments.service.js";
import { startOutboxWorker } from "./modules/outbox/outbox.js";
import { createOutboxHandlers } from "./modules/outbox/outbox.handlers.js";
import { createMailer } from "./lib/mailer.js";
import { productionStartupChecks } from "./lib/demoGuard.js";
import { startRetentionTask } from "./lib/retention.js";
import { checkRoleMigration } from "./modules/auth/roleMigration.js";

/**
 * Starts the whole API process: database (indexes built before traffic), production checks, Redis
 * (optional until Phase 10), the background workers, and one HTTP server for Express and Socket.io.
 * server.js and dev-memory.js both start through here, and tests can too, so the start-up and
 * shutdown order is defined (and tested) in one place.
 *
 * @param {{ env: object, razorpay?: object, mailer?: object, logger?: object }} opts
 *   razorpay and mailer can be replaced in tests; by default they come from env.
 * @returns {Promise<{ httpServer: import("node:http").Server, realtime: object, port: number,
 *                     stop: () => Promise<{ errors: Error[] }> }>}
 */
export async function startApi({ env, razorpay, mailer, logger = defaultLogger }) {
  await connectDb(env.MONGO_URI); // also builds indexes before we accept traffic
  const production = env.NODE_ENV === "production";
  try {
    // Marks this database as production; refuses to start while demo accounts exist in it.
    if (production) await productionStartupChecks();
    // Upgrade U1: refuses to start in production while accounts have pre-U1 roles; warns otherwise.
    await checkRoleMigration({ production, logger });
  } catch (err) {
    await disconnectDb();
    throw err;
  }
  const redis = env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
  if (redis) await redis.connect();

  razorpay ??= razorpayFromEnv(env);
  mailer ??= createMailer(env);
  const payments = createPaymentsService({ razorpay, env });
  const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
  // Deletes webhook summaries past their retention period (lib/retention.js).
  const retention = startRetentionTask({ intervalMs: env.RETENTION_INTERVAL_MS });
  // Refunds, emails and payment reconciliation decided inside transactions run here, with retries.
  const outbox = startOutboxWorker({
    intervalMs: env.OUTBOX_INTERVAL_MS,
    ...createOutboxHandlers({ razorpay, mailer, env, payments }),
  });
  const httpServer = createServer(createApp({ env, redis, razorpay, payments }));
  const realtime = attachRealtime(httpServer, { env });
  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(env.PORT, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  /**
   * Graceful shutdown, in dependency order:
   *  1. background workers stop taking work and finish the job in hand (a refund or a hold sweep is
   *     never abandoned half-way: each runs in a transaction that either commits or not);
   *  2. Socket.io disconnects every client (they reconnect elsewhere and resync), then the HTTP
   *     server stops accepting connections and waits for in-flight requests to finish. (Calling
   *     server.close() alone would wait forever on the open WebSockets.);
   *  3. only then the database, the mailer and Redis, which those requests may still have needed.
   * Every step runs even if an earlier one fails; failures are logged and returned. Calling stop()
   * again returns the same result.
   */
  let stopping = null;
  const stop = () =>
    (stopping ??= (async () => {
      const errors = [];
      const step = async (name, fn) => {
        try {
          await fn();
        } catch (err) {
          logger.error({ err }, `shutdown: ${name} failed`);
          errors.push(err);
        }
      };
      await step("hold sweeper", () => sweeper.stop());
      await step("retention purge", () => retention.stop());
      await step("outbox worker", () => outbox.stop());
      await step("realtime and HTTP server", () => realtime.close());
      await step("database", () => disconnectDb());
      await step("mailer", () => mailer.close());
      await step("redis", () => redis?.disconnect());
      return { errors };
    })());

  return { httpServer, realtime, port: httpServer.address().port, stop };
}
