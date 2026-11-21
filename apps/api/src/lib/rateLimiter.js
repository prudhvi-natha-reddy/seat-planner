/**
 * In-memory sliding-window rate limiter (the "sliding window counter" approximation used by
 * Cloudflare). Per key it keeps only three numbers: the current fixed window's start, its count, and
 * the previous window's count. The estimate weights the previous window by how much of it still
 * overlaps the sliding window:
 *
 *     estimate = prev * (1 - elapsedInCurrentWindow / windowMs) + curr
 *
 * Memory is O(keys), never O(requests). Stale keys are pruned on the request path (amortised, at most
 * once per window), so there are no background timers to leak. A hard cap on keys bounds memory even
 * under a flood of unique keys (e.g. spoofed or rotating IPs); the oldest key is evicted first.
 *
 * Limitation (documented in decisions.md): state is per process. With several API instances each has
 * its own counters until the Redis-backed limiter replaces this in the final phase.
 *
 * @param {{ windowMs: number, max: number, maxKeys?: number, now?: () => number }} opts
 */
export function createRateLimiter({ windowMs, max, maxKeys = 100_000, now = Date.now }) {
  /** @type {Map<string, { start: number, prev: number, curr: number }>} */
  const buckets = new Map();
  let lastPrune = now();

  function prune(t) {
    const currentStart = Math.floor(t / windowMs) * windowMs;
    for (const [key, b] of buckets) {
      // Older than the previous window: contributes nothing to any future estimate.
      if (b.start < currentStart - windowMs) buckets.delete(key);
    }
    lastPrune = t;
  }

  function roll(b, windowStart) {
    if (b.start === windowStart) return;
    b.prev = windowStart - b.start === windowMs ? b.curr : 0;
    b.curr = 0;
    b.start = windowStart;
  }

  /**
   * Milliseconds until one more request would be allowed, i.e. until prev * weight + curr + 1 <= max.
   * Solving for the elapsed time e in a window of length W: e >= W * (1 - (max - curr - 1) / prev).
   */
  function retryAfter(b, t) {
    const elapsed = t - b.start;
    if (b.curr >= max) {
      // This window is full: wait for the next one, where today's count becomes `prev` and decays.
      const decay = windowMs * (1 - (max - 1) / b.curr);
      return windowMs - elapsed + Math.max(0, decay);
    }
    // This window has room (so prev > 0): wait for the previous window's weight to decay.
    const needed = windowMs * (1 - (max - b.curr - 1) / b.prev);
    return Math.max(1, needed - elapsed);
  }

  return {
    /** Records a hit for `key`; returns whether it is allowed. Blocked hits are not counted. */
    hit(key) {
      const t = now();
      if (t - lastPrune >= windowMs) prune(t);
      const windowStart = Math.floor(t / windowMs) * windowMs;

      let b = buckets.get(key);
      if (!b) {
        if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
        b = { start: windowStart, prev: 0, curr: 0 };
        buckets.set(key, b);
      } else {
        roll(b, windowStart);
      }

      const weight = 1 - (t - windowStart) / windowMs;
      const estimate = b.prev * weight + b.curr;
      if (estimate + 1 > max) return { allowed: false, retryAfterMs: Math.ceil(retryAfter(b, t)) };
      b.curr += 1;
      return { allowed: true, retryAfterMs: 0 };
    },
    /**
     * Would one more hit be allowed? Counts nothing. For budgets that only count failures: check
     * before the work, hit() only when it failed.
     */
    peek(key) {
      const t = now();
      const b = buckets.get(key);
      if (!b) return { allowed: true, retryAfterMs: 0 };
      const windowStart = Math.floor(t / windowMs) * windowMs;
      const view = { ...b };
      roll(view, windowStart);
      const estimate = view.prev * (1 - (t - windowStart) / windowMs) + view.curr;
      if (estimate + 1 > max)
        return { allowed: false, retryAfterMs: Math.ceil(retryAfter(view, t)) };
      return { allowed: true, retryAfterMs: 0 };
    },
    /** Drops a key that can never be seen again (a disconnected socket's id). */
    forget(key) {
      buckets.delete(key);
    },
    /** Number of tracked keys (for tests and metrics). */
    size: () => buckets.size,
  };
}
