import { logger } from "./logger.js";

/**
 * Runs `run()` every `intervalMs` (in-process background work until BullMQ arrives in Phase 10).
 *  - never overlaps itself: a slow run is not joined by the next tick;
 *  - the timer is unref'd, so it never keeps the process alive on its own;
 *  - stop() waits for an in-flight run, so shutdown never abandons a transaction mid-way.
 */
export function startIntervalTask({ name, intervalMs, run }) {
  let running = null;

  const tick = () => {
    if (running) return running;
    running = run()
      .catch((err) => {
        logger.error({ err }, `${name} failed`);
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
