import { loadEnv } from "./lib/env.js";
import { connectDb, disconnectDb } from "./lib/db.js";
import { createRedis } from "./lib/redis.js";
import { logger } from "./lib/logger.js";
import { createApp } from "./app.js";

const env = loadEnv();
await connectDb(env.MONGO_URI);
const redis = createRedis(env.REDIS_URL);
await redis.connect();

const server = createApp({ env, redis }).listen(env.PORT, () =>
  logger.info(`api listening on :${env.PORT}`),
);

// Graceful shutdown: stop accepting requests, then close connections (Docker sends SIGTERM).
async function shutdown(signal) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await disconnectDb();
    redis.disconnect();
    process.exit(0);
  });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
