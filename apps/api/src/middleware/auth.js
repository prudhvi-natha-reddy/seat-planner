import jwt from "jsonwebtoken";
import { AppError } from "../lib/errors.js";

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
 *   family) the token was issued for; live-update connections check it is still open.
 * @throws if the token is invalid or expired
 */
export function verifyAccessToken(token, secret) {
  const payload = jwt.verify(token, secret, { algorithms: [ACCESS_TOKEN_ALGORITHM] });
  return { id: payload.sub, role: payload.role, sid: payload.sid ?? null };
}

export const authenticate = (secret) => (req, _res, next) => {
  const token = readAccessToken(req.cookies, req.headers.authorization);
  if (!token) return next(new AppError(401, "UNAUTHENTICATED", "Login required"));
  try {
    req.user = verifyAccessToken(token, secret);
    next();
  } catch {
    next(new AppError(401, "UNAUTHENTICATED", "Invalid or expired token"));
  }
};

/** Like authenticate, but anonymous callers pass through with req.user unset (public routes that
 *  show extra data to the owner, such as a draft event). */
export const optionalAuthenticate = (secret) => (req, _res, next) => {
  const token = readAccessToken(req.cookies, req.headers.authorization);
  if (token) {
    try {
      req.user = verifyAccessToken(token, secret);
    } catch {
      /* invalid token: treat as anonymous */
    }
  }
  next();
};
