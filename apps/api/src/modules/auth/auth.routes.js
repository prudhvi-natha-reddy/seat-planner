import crypto from "node:crypto";
import { Router } from "express";
import { registerSchema, loginSchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate, readAccessToken, verifyAccessToken } from "../../middleware/auth.js";
import { CSRF_COOKIE, newCsrfToken } from "../../middleware/csrf.js";
import { rateLimit } from "../../middleware/rateLimit.js";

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
  // Each refresh is a database write. Its own budget, so busy tabs cannot use up the login budget.
  const refreshPerIp = rateLimit(limiters.refreshPerIp, (req) => req.ip);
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
    refreshPerIp,
    wrap(async (req, res) => {
      const s = await authService.refresh(req.cookies?.[REFRESH_COOKIE]);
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
      res.json({ user: await authService.getUser(req.user.id) });
    }),
  );

  return router;
}
