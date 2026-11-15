import { AppError } from "../lib/errors.js";

/** Must run after authenticate. admin passes every role check. */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new AppError(401, "UNAUTHENTICATED", "Login required"));
    if (req.user.role === "admin" || roles.includes(req.user.role)) return next();
    next(new AppError(403, "FORBIDDEN", "You do not have access to this resource"));
  };
