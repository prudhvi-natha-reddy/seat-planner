import { createServer } from "node:http";
import { loadEnv } from "./lib/env.js";
import { connectDb, disconnectDb } from "./lib/db.js";
import { createRedis } from "./lib/redis.js";
import { logger } from "./lib/logger.js";
import { createApp } from "./app.js";
import { startHoldSweeper } from "./modules/holds/holdSweeper.js";
import { attachRealtime } from "./modules/realtime/realtime.js";

const env = loadEnv();
await connectDb(env.MONGO_URI); // also builds indexes before we accept traffic
const redis = env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
if (redis) await redis.connect();

const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
// One HTTP server for both: Express handles /api, Socket.io handles /socket.io on the same port.
const server = createServer(createApp({ env, redis }));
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
  // Disconnects every socket (clients reconnect to another instance and resync), then closes the
  // HTTP server. Calling server.close() alone would wait forever on the open WebSockets.
  await realtime.close();
  await disconnectDb();
  redis?.disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
