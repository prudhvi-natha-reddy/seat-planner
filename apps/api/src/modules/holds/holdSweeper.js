import { startIntervalTask } from "../../lib/intervalTask.js";
import { sweepExpiredHolds } from "./holds.service.js";

/** Runs the expiry sweep every `intervalMs`. Replaced by BullMQ delayed jobs in the Redis phase. */
export const startHoldSweeper = ({ intervalMs, sweep = sweepExpiredHolds }) =>
  startIntervalTask({ name: "hold sweep", intervalMs, run: sweep });
