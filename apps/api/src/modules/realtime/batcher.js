import { logger } from "../../lib/logger.js";

/**
 * Collects seat changes per event and hands each event's changes to `send` as ONE batch, at most
 * `intervalMs` after the first change arrived.
 *
 * Why: the hold sweeper can expire a hundred orders in one pass. Sent one by one, that is a hundred
 * messages to every viewer of the event; batched, it is one. Within a batch only the newest status
 * per seat survives, so a seat that went held -> available inside one window is sent once, as
 * available. Updates carry absolute states ("seat X is now held"), never deltas, so dropping the
 * intermediate one loses nothing.
 *
 * Memory: the buffer holds at most one window's worth of changes and is emptied on every flush.
 * There is no interval timer: a single timeout is armed by the first change and cleared by the flush,
 * so an idle server runs no timers at all.
 *
 * @param {{
 *   intervalMs: number,
 *   send: (eventId: string, changes: { seatId: string, status: string }[]) => void,
 *   timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} opts
 */
export function createSeatBatcher({ intervalMs, send, timers = globalThis }) {
  /** @type {Map<string, Map<string, string>>} eventId -> (seatId -> newest status) */
  let pending = new Map();
  let timer = null;

  function flush() {
    timer = null;
    // Swap before sending: anything added during send() belongs to the next batch.
    const batch = pending;
    pending = new Map();
    for (const [eventId, seats] of batch) {
      try {
        send(
          eventId,
          [...seats].map(([seatId, status]) => ({ seatId, status })),
        );
      } catch (err) {
        // One event's failure must not drop the other events' updates.
        logger.error({ err, eventId }, "failed to broadcast seat changes");
      }
    }
  }

  return {
    /** @param {{ seatId: string, status: string }[]} changes */
    add(eventId, changes) {
      if (!changes.length) return;
      let seats = pending.get(eventId);
      if (!seats) pending.set(eventId, (seats = new Map()));
      for (const { seatId, status } of changes) seats.set(seatId, status);
      if (!timer) {
        timer = timers.setTimeout(flush, intervalMs);
        timer.unref?.(); // never keep the process alive just to send a batch
      }
    },
    /** Sends everything now (tests, and before a graceful shutdown). */
    flushNow() {
      if (!timer) return;
      timers.clearTimeout(timer);
      flush();
    },
    /** Drops pending changes and the timer. Clients resync on reconnect, so nothing is lost. */
    close() {
      if (timer) timers.clearTimeout(timer);
      timer = null;
      pending = new Map();
    },
    /** Events with changes waiting (tests and metrics). */
    size: () => pending.size,
  };
}
