// Usage: pnpm --filter @ticketing/api dev:memory
// Runs the API against a throwaway in-memory MongoDB replica set (no Docker needed) and seeds the
// demo event. Data is lost on exit. Redis is stubbed, so this works for Phases 1-3 only; from Phase 4
// (holds in Redis) use Docker Compose.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import { loadEnv } from "../lib/env.js";
import { createApp } from "../app.js";
import { logger } from "../lib/logger.js";
import { seedDemoEvent, DEMO_ORGANIZER } from "./seed.js";

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(replSet.getUri());
const env = loadEnv({
  ...process.env,
  MONGO_URI: replSet.getUri(),
  REDIS_URL: "stub",
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? "dev-only-secret-do-not-use-in-production-1",
});
const event = await seedDemoEvent();
const redis = { ping: async () => "PONG" };
createApp({ env, redis }).listen(env.PORT, () => {
  logger.info(`api (in-memory mongo) on :${env.PORT}`);
  logger.info(
    `demo event ${event._id}; organizer ${DEMO_ORGANIZER.email} / ${DEMO_ORGANIZER.password}`,
  );
});
process.on("SIGINT", async () => {
  await mongoose.disconnect();
  await replSet.stop();
  process.exit(0);
});
