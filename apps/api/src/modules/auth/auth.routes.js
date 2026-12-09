import crypto from "node:crypto";
import { Router } from "express";
import { registerSchema, loginSchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate, readAccessToken, verifyAccessToken } from "../../middleware/auth.js";
import { CSRF_COOKIE, newCsrfToken } from "../../middleware/csrf.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { AppError } from "../../lib/errors.js";
import { activeGateEventIds } from "../staff/staff.service.js";

const REFRESH_COOKIE = "refresh_token";
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createAuthRouter({ env, authService, limiters }) {
  const router = Router();
  // Shared per-IP budget for login + register (password guessing and sign-up spam).
  const perIp = rateLimit(limiters.authPerIp, (req) => req.ip);
  // Per-account budget slows guessing one victim's password from many IPs. Trade-off: someone can
  // burn a victim's budget and delay their login for up to a minute (documented in decisions.md).
  // Keyed by a 16-byte hash, not the address: the same budget per account, but every key is 22
  // characters: a flood of made-up 254-character addresses fills the limiter's 100,000 keys with
  // 22 MB instead of 43 MB (measured; docs/security-review.md MS-4).
  const emailKey = (email) =>
    crypto.createHash("sha256").update(email).digest("base64url").slice(0, 22);
  const perEmail = rateLimit(limiters.loginPerEmail, (req) => emailKey(req.body.email));
  /**
   * Refresh budgets (each refresh is a database write):
   *  - per IP, FAILED refreshes only (no, unknown, expired or replayed token): the guessing and
   *    flooding signal. Checked before any work, counted after a failure. Successful refreshes do
   *    not count, so many people behind one shared IP (an office, a campus NAT) never share it;
   *  - per session and per account, for tokens we know, checked before the token rotates (a
   *    refused refresh leaves the session as it was).
   */
  const limitOrThrow = (limiter, key) => {
    const { allowed, retryAfterMs } = limiter.hit(key);
    if (allowed) return;
    const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    throw new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
      retryAfterSeconds,
    });
  };
  const refreshFailuresBudget = (req, _res, next) => {
    const { allowed, retryAfterMs } = limiters.refreshFailuresPerIp.peek(req.ip);
    if (allowed) return next();
    const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    next(
      new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
        retryAfterSeconds,
      }),
    );
  };
  /** The caller's verified access token, or null (invalid or expired: logout relies on the cookie). */
  const accessClaims = (req) => {
    const token = readAccessToken(req.cookies, req.headers.authorization);
    try {
      return token ? verifyAccessToken(token, env.JWT_ACCESS_SECRET) : null;
    } catch {
      return null;
    }
  };
  const secure = env.NODE_ENV === "production";
  const base = { sameSite: "lax", secure };

  function setSession(res, { accessToken, refreshToken }) {
    res.cookie("access_token", accessToken, {
      ...base,
      httpOnly: true,
      path: "/",
      maxAge: env.ACCESS_TOKEN_TTL_MIN * 60_000,
    });
    // Path-scoped so the long-lived refresh token is only sent to the auth endpoints.
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...base,
      httpOnly: true,
      path: "/api/v1/auth",
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
    res.cookie(CSRF_COOKIE, newCsrfToken(), {
      ...base,
      httpOnly: false,
      path: "/",
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
  }

  router.post(
    "/auth/register",
    perIp,
    validate(registerSchema),
    wrap(async (req, res) => {
      const s = await authService.register(req.body);
      setSession(res, s);
      res.status(201).json({ user: s.user });
    }),
  );

  router.post(
    "/auth/login",
    perIp,
    validate(loginSchema),
    perEmail, // after validate: the email is normalised (trimmed, lower-cased) by then
    wrap(async (req, res) => {
      const s = await authService.login(req.body);
      setSession(res, s);
      res.json({ user: s.user });
    }),
  );

  router.post(
    "/auth/refresh",
    refreshFailuresBudget,
    wrap(async (req, res) => {
      let s;
      try {
        s = await authService.refresh(req.cookies?.[REFRESH_COOKIE], {
          beforeRotate: ({ sessionId, userId }) => {
            limitOrThrow(limiters.refreshPerSession, sessionId);
            limitOrThrow(limiters.refreshPerAccount, userId);
          },
        });
      } catch (err) {
        if (err.status === 401) limiters.refreshFailuresPerIp.hit(req.ip);
        throw err;
      }
      setSession(res, s);
      res.json({ user: s.user });
    }),
  );

  router.post(
    "/auth/logout",
    wrap(async (req, res) => {
      await authService.logout(req.cookies?.[REFRESH_COOKIE], accessClaims(req));
      res.clearCookie("access_token", { ...base, path: "/" });
      res.clearCookie(REFRESH_COOKIE, { ...base, path: "/api/v1/auth" });
      res.clearCookie(CSRF_COOKIE, { ...base, path: "/" });
      res.status(204).end();
    }),
  );

  router.get(
    "/me",
    authenticate(env.JWT_ACCESS_SECRET),
    wrap(async (req, res) => {
      const user = await authService.getUser(req.user.id);
      // How many events this account can work the gate for (D2): the web app shows its gate pages
      // only when there is at least one. The API checks again on every gate request.
      const events = user.role === "user" ? (await activeGateEventIds(user.id)).length : 0;
      res.json({ user: { ...user, gate: { events } } });
    }),
  );

  return router;
}
