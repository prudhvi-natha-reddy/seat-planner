import jwt from "jsonwebtoken";
import { AppError } from "../lib/errors.js";

/** Reads the access token from the httpOnly cookie (browser) or Authorization header (API clients). */
export const authenticate = (secret) => (req, _res, next) => {
  const header = req.headers.authorization;
  const token =
    req.cookies?.access_token ?? (header?.startsWith("Bearer ") ? header.slice(7) : null);
  if (!token) return next(new AppError(401, "UNAUTHENTICATED", "Login required"));
  try {
    const payload = jwt.verify(token, secret);
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    next(new AppError(401, "UNAUTHENTICATED", "Invalid or expired token"));
  }
};
