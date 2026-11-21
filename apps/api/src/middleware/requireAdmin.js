import { AppError } from "../lib/errors.js";
import { User } from "../modules/auth/user.model.js";

/**
 * Admin routes only. Must run after authenticate. Unlike requireRole, it does NOT trust the role in
 * the access token: it re-reads the account on every request, so an admin who was demoted (or
 * deleted) loses access immediately instead of when their token expires (up to
 * ACCESS_TOKEN_TTL_MIN). Admin traffic is tiny, so one indexed read per request costs nothing.
 */
export async function requireAdmin(req, _res, next) {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Login required");
    const account = await User.findById(req.user.id, { role: 1, name: 1, email: 1 }).lean();
    if (!account) throw new AppError(401, "UNAUTHENTICATED", "User no longer exists");
    if (account.role !== "admin") {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this resource");
    }
    req.admin = { id: String(account._id), name: account.name, email: account.email };
    next();
  } catch (err) {
    next(err);
  }
}
