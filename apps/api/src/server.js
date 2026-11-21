import { loadEnvOrExit } from "./lib/env.js";
import { logger } from "./lib/logger.js";
import { startApi } from "./lifecycle.js";

const env = loadEnvOrExit();
let api;
try {
  api = await startApi({ env });
} catch (err) {
  logger.fatal(err.message);
  process.exit(1);
}
logger.info(`api listening on :${api.port}`);

// Graceful shutdown (Docker sends SIGTERM): see stop() in lifecycle.js for the order. A second
// signal, or a hung request after 10 s, forces exit.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return process.exit(1);
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  setTimeout(() => process.exit(1), 10_000).unref();
  const { errors } = await api.stop();
  process.exit(errors.length ? 1 : 0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
