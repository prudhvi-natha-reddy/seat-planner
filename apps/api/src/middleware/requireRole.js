import { AppError } from "../lib/errors.js";

/**
 * Must run after authenticate. No role passes implicitly: admins get their own routes (requireAdmin)
 * instead of a bypass, so they cannot buy tickets or act as an organizer.
 */
export const requireRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user) return next(new AppError(401, "UNAUTHENTICATED", "Login required"));
    if (roles.includes(req.user.role)) return next();
    next(new AppError(403, "FORBIDDEN", "You do not have access to this resource"));
  };
