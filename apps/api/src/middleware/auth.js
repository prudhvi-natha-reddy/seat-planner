import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { normalizeRole } from "@ticketing/shared";
import { AppError } from "../lib/errors.js";
import { RefreshToken } from "../modules/auth/refreshToken.model.js";

/**
 * The access token from the httpOnly cookie (browser) or Authorization header (API clients).
 * Shared by HTTP routes and the Socket.io handshake, so both accept exactly the same credentials.
 */
export function readAccessToken(cookies, authorization) {
  return (
    cookies?.access_token ?? (authorization?.startsWith("Bearer ") ? authorization.slice(7) : null)
  );
}

/** The only algorithm we sign with. Pinned so a token signed any other way is refused. */
export const ACCESS_TOKEN_ALGORITHM = "HS256";

/**
 * @returns {{ id: string, role: string, sid: string | null }} `sid` is the session (refresh-token
 *   family) the token was issued for. A legacy role name (buyer, staff) in a token issued before
 *   the U1 role migration reads as `user`: such tokens live at most ACCESS_TOKEN_TTL_MIN.
 * @throws if the token is invalid or expired
 */
export function verifyAccessToken(token, secret) {
  const payload = jwt.verify(token, secret, { algorithms: [ACCESS_TOKEN_ALGORITHM] });
  return { id: payload.sub, role: normalizeRole(payload.role), sid: payload.sid ?? null };
}

/**
 * Is the session behind a verified access token still open? A valid signature is not enough: after
 * a logout, a replayed refresh token or a demo session in production, the session is ENDED
 * (`endedAt` on every token of its family) and its access tokens stop working at once, not when
 * they expire. A rotation only sets `revokedAt` on the old token, so it does not count as ended.
 * Tokens without `sid` (issued before sessions were named) are refused; the browser refreshes.
 * One indexed read per authenticated request (index `{ familyId, endedAt }`).
 * @param {{ id: string, sid: string | null }} claims
 */
export async function isSessionOpen(claims) {
  if (!claims?.sid || !mongoose.isValidObjectId(claims.id)) return false;
  const open = await RefreshToken.exists({
    familyId: claims.sid,
    endedAt: null,
    userId: claims.id,
    expiresAt: { $gt: new Date() },
  });
  return Boolean(open);
}

/**
 * Every authenticated route: a valid HS256 token AND an open session. `sessionOpen` can be replaced
 * in unit tests that have no database.
 */
export const authenticate =
  (secret, { sessionOpen = isSessionOpen } = {}) =>
  async (req, _res, next) => {
    const token = readAccessToken(req.cookies, req.headers.authorization);
    if (!token) return next(new AppError(401, "UNAUTHENTICATED", "Login required"));
    let claims;
    try {
      claims = verifyAccessToken(token, secret);
    } catch {
      return next(new AppError(401, "UNAUTHENTICATED", "Invalid or expired token"));
    }
    try {
      if (!(await sessionOpen(claims))) {
        return next(new AppError(401, "UNAUTHENTICATED", "This session has ended"));
      }
    } catch (err) {
      return next(err);
    }
    req.user = claims;
    next();
  };

/** Like authenticate, but anonymous callers pass through with req.user unset (public routes that
 *  show extra data to the owner, such as a draft event). An ended session is anonymous too. */
export const optionalAuthenticate =
  (secret, { sessionOpen = isSessionOpen } = {}) =>
  async (req, _res, next) => {
    const token = readAccessToken(req.cookies, req.headers.authorization);
    if (!token) return next();
    let claims;
    try {
      claims = verifyAccessToken(token, secret);
    } catch {
      return next(); // invalid token: treat as anonymous
    }
    try {
      if (await sessionOpen(claims)) req.user = claims;
    } catch (err) {
      return next(err);
    }
    next();
  };
