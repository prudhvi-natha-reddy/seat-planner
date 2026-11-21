// Usage: pnpm dev:api:memory   (from the repo root; reads the repo's .env if there is one)
// Runs the API against a throwaway in-memory MongoDB replica set (no Docker needed), seeds the demo
// event and runs the hold-expiry sweeper and the outbox worker. Data is lost on exit. No Redis until
// the final phase. Razorpay test keys are required (see .env.example); there is no payment fallback.
import { createServer } from "node:http";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadEnvOrExit } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import { createApp } from "../app.js";
import { logger } from "../lib/logger.js";
import { startHoldSweeper } from "../modules/holds/holdSweeper.js";
import { attachRealtime } from "../modules/realtime/realtime.js";
import { razorpayFromEnv } from "../modules/payments/razorpay.js";
import { createPaymentsService } from "../modules/payments/payments.service.js";
import { startOutboxWorker } from "../modules/outbox/outbox.js";
import { createOutboxHandlers } from "../modules/outbox/outbox.handlers.js";
import { createMailer } from "../lib/mailer.js";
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
await connectDb(env.MONGO_URI);
const event = await seedDemoEvent();
const sweeper = startHoldSweeper({ intervalMs: env.HOLD_SWEEP_INTERVAL_MS });
const razorpay = razorpayFromEnv(env);
const payments = createPaymentsService({ razorpay, env });
const mailer = createMailer(env);
const outbox = startOutboxWorker({
  intervalMs: env.OUTBOX_INTERVAL_MS,
  ...createOutboxHandlers({ razorpay, mailer, env, payments }),
});
const server = createServer(createApp({ env, razorpay, payments }));
const realtime = attachRealtime(server, { env });
server.listen(env.PORT, () => {
  logger.info(`api (in-memory mongo) on :${env.PORT}`);
  logger.info(
    `demo event ${event._id}; logins (password ${DEMO_ORGANIZER.password}): ` +
      `organizer ${DEMO_ORGANIZER.email}, staff ${DEMO_STAFF.email}, admin ${DEMO_ADMIN.email}`,
  );
});

async function shutdown() {
  await sweeper.stop();
  await outbox.stop();
  await realtime.close(); // disconnects sockets, then closes the HTTP server
  await disconnectDb();
  mailer.close();
  await replSet.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
