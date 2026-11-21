import { createServer } from "node:http";
import { loadEnvOrExit } from "./lib/env.js";
import { connectDb, disconnectDb } from "./lib/db.js";
import { createRedis } from "./lib/redis.js";
import { logger } from "./lib/logger.js";
import { createApp } from "./app.js";
import { startHoldSweeper } from "./modules/holds/holdSweeper.js";
import { attachRealtime } from "./modules/realtime/realtime.js";
import { razorpayFromEnv } from "./modules/payments/razorpay.js";
import { createPaymentsService } from "./modules/payments/payments.service.js";
import { startOutboxWorker } from "./modules/outbox/outbox.js";
import { createOutboxHandlers } from "./modules/outbox/outbox.handlers.js";
import { createMailer } from "./lib/mailer.js";
import { productionStartupChecks } from "./lib/demoGuard.js";

const env = loadEnvOrExit();
await connectDb(env.MONGO_URI); // also builds indexes before we accept traffic
if (env.NODE_ENV === "production") {
  // Marks this database as production and refuses to start while demo accounts exist in it.
  try {
    await productionStartupChecks();
  } catch (err) {
    logger.fatal(err.message);
    await disconnectDb();
    process.exit(1);
  }
}
const redis = env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
if (redis) await redis.connect();

const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
const razorpay = razorpayFromEnv(env);
const payments = createPaymentsService({ razorpay, env });
const mailer = createMailer(env);
// Refunds, emails and payment reconciliation decided inside transactions run here, with retries.
const outbox = startOutboxWorker({
  intervalMs: env.OUTBOX_INTERVAL_MS,
  ...createOutboxHandlers({ razorpay, mailer, env, payments }),
});
// One HTTP server for both: Express handles /api, Socket.io handles /socket.io on the same port.
const server = createServer(createApp({ env, redis, razorpay, payments }));
const realtime = attachRealtime(server, { env });
server.listen(env.PORT, () => logger.info(`api listening on :${env.PORT}`));

// Graceful shutdown (Docker sends SIGTERM): stop background work, finish in-flight requests, then
// close connections. A second signal, or a hung request after 10 s, forces exit.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return process.exit(1);
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  setTimeout(() => process.exit(1), 10_000).unref();
  await sweeper.stop();
  await outbox.stop(); // lets an in-flight refund or email finish
  // Disconnects every socket (clients reconnect to another instance and resync), then closes the
  // HTTP server. Calling server.close() alone would wait forever on the open WebSockets.
  await realtime.close();
  await disconnectDb();
  mailer.close();
  redis?.disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
