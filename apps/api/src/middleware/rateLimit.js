import { AppError } from "../lib/errors.js";

/**
 * Express middleware around a limiter. `keyFn` picks the dimension (IP, user, email) and may return
 * null to skip (e.g. no user on the request).
 * @param {{ hit: (key: string) => { allowed: boolean, retryAfterMs: number } }} limiter
 * @param {(req: import("express").Request) => string | null | undefined} keyFn
 */
export const rateLimit = (limiter, keyFn) => (req, res, next) => {
  const key = keyFn(req);
  if (!key) return next();
  const { allowed, retryAfterMs } = limiter.hit(key);
  if (allowed) return next();
  const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  res.set("Retry-After", String(retryAfterSeconds));
  next(
    new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
      retryAfterSeconds,
    }),
  );
};
