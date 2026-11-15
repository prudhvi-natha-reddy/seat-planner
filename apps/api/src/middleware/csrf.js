import crypto from "node:crypto";
import { AppError } from "../lib/errors.js";

export const CSRF_COOKIE = "csrf_token";
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

export const newCsrfToken = () => crypto.randomBytes(24).toString("hex");

/**
 * Double-submit cookie. The csrf cookie is readable by our JS (not httpOnly); the frontend copies it
 * into the X-CSRF-Token header. A cross-site attacker can make the browser SEND the cookie but cannot
 * READ it, so cannot set the header. `skip` lists routes with no session yet (login/register) or
 * server-to-server callers (webhooks, added in Phase 6).
 */
export const csrfProtection =
  (skip = []) =>
  (req, _res, next) => {
    if (SAFE.has(req.method) || skip.includes(req.path)) return next();
    // CSRF only exists because browsers attach cookies automatically. A request that carries no
    // session cookie (e.g. an API client using a Bearer header) has nothing to forge.
    if (!req.cookies?.access_token && !req.cookies?.refresh_token) return next();
    const cookie = req.cookies?.[CSRF_COOKIE];
    const header = req.get("x-csrf-token");
    if (!cookie || !header || cookie.length !== header.length) {
      return next(new AppError(403, "CSRF", "Missing or invalid CSRF token"));
    }
    const ok = crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(header));
    next(ok ? undefined : new AppError(403, "CSRF", "Missing or invalid CSRF token"));
  };
