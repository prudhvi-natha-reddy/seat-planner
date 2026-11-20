import { loadEnv } from "./lib/env.js";
import { connectDb, disconnectDb } from "./lib/db.js";
import { createRedis } from "./lib/redis.js";
import { logger } from "./lib/logger.js";
import { createApp } from "./app.js";
import { startHoldSweeper } from "./modules/holds/holdSweeper.js";

const env = loadEnv();
await connectDb(env.MONGO_URI); // also builds indexes before we accept traffic
const redis = env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
if (redis) await redis.connect();

const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
const server = createApp({ env, redis }).listen(env.PORT, () =>
  logger.info(`api listening on :${env.PORT}`),
);

// Graceful shutdown (Docker sends SIGTERM): stop background work, finish in-flight requests, then
// close connections. A second signal, or a hung request after 10 s, forces exit.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return process.exit(1);
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  setTimeout(() => process.exit(1), 10_000).unref();
  await sweeper.stop();
  server.close(async () => {
    await disconnectDb();
    redis?.disconnect();
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
