// Usage: pnpm dev:api:memory   (from the repo root; reads the repo's .env if there is one)
// Runs the API against a throwaway in-memory MongoDB replica set (no Docker needed), seeds the demo
// event and runs the hold-expiry sweeper and the outbox worker. Data is lost on exit. No Redis until
// the final phase. Razorpay test keys are required (see .env.example); there is no payment fallback.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadEnvOrExit } from "../lib/env.js";
import { logger } from "../lib/logger.js";
import { startApi } from "../lifecycle.js";
import { seedDemoEvent, DEMO_ORGANIZER, DEMO_STAFF, DEMO_ADMIN } from "./seed.js";

// Throwaway-data conveniences only. Razorpay credentials get NO default: they must be real test keys.
const devEnv = {
  ...process.env,
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET ?? "dev-only-secret-do-not-use-in-production-1",
  TICKET_QR_SECRET: process.env.TICKET_QR_SECRET ?? "dev-only-qr-secret-do-not-use-in-production",
};
// Validate before the (slow) database start, so a missing key fails in a second, not ten.
loadEnvOrExit({ ...devEnv, MONGO_URI: "mongodb://checked-before-start" });
const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const env = loadEnvOrExit({ ...devEnv, MONGO_URI: replSet.getUri() });
// Same start-up and shutdown as production (lifecycle.js); only the database is throwaway.
const api = await startApi({ env });
const event = await seedDemoEvent();
logger.info(`api (in-memory mongo) on :${api.port}`);
logger.info(
  `demo event ${event._id}; logins (password ${DEMO_ORGANIZER.password}): ` +
    `organizer ${DEMO_ORGANIZER.email}, staff ${DEMO_STAFF.email}, admin ${DEMO_ADMIN.email}`,
);

async function shutdown() {
  const { errors } = await api.stop();
  await replSet.stop();
  process.exit(errors.length ? 1 : 0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
