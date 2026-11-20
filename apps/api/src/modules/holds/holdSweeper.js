import { logger } from "../../lib/logger.js";
import { sweepExpiredHolds } from "./holds.service.js";

/**
 * Runs the expiry sweep every `intervalMs`. Replaced by BullMQ delayed jobs in the Redis phase.
 *  - never overlaps itself: a slow sweep is not joined by the next tick;
 *  - the timer is unref'd, so it never keeps the process alive on its own;
 *  - stop() waits for an in-flight sweep, so shutdown never abandons a transaction mid-way.
 */
export function startHoldSweeper({ intervalMs, sweep = sweepExpiredHolds }) {
  let running = null;

  const tick = () => {
    if (running) return running;
    running = sweep()
      .catch((err) => {
        logger.error({ err }, "hold sweep failed");
        return 0;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref();

  return {
    tick,
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
