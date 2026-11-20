// Usage: pnpm dev:api:memory   (from the repo root)
// Runs the API against a throwaway in-memory MongoDB replica set (no Docker needed), seeds the demo
// event and runs the hold-expiry sweeper. Data is lost on exit. No Redis until the final phase.
import { createServer } from "node:http";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadEnv } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import { createApp } from "../app.js";
import { logger } from "../lib/logger.js";
import { startHoldSweeper } from "../modules/holds/holdSweeper.js";
import { attachRealtime } from "../modules/realtime/realtime.js";
import { seedDemoEvent, DEMO_ORGANIZER, DEMO_STAFF } from "./seed.js";

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const env = loadEnv({
  ...process.env,
  MONGO_URI: replSet.getUri(),
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? "dev-only-secret-do-not-use-in-production-1",
});
await connectDb(env.MONGO_URI);
const event = await seedDemoEvent();
const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
const server = createServer(createApp({ env }));
const realtime = attachRealtime(server, { env });
server.listen(env.PORT, () => {
  logger.info(`api (in-memory mongo) on :${env.PORT}`);
  logger.info(
    `demo event ${event._id}; logins (password ${DEMO_ORGANIZER.password}): ` +
      `organizer ${DEMO_ORGANIZER.email}, staff ${DEMO_STAFF.email}`,
  );
});

async function shutdown() {
  await sweeper.stop();
  await realtime.close(); // disconnects sockets, then closes the HTTP server
  await disconnectDb();
  await replSet.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
