import { AppError } from "../lib/errors.js";
import { User } from "../modules/auth/user.model.js";
import { activeGateEventIds } from "../modules/staff/staff.service.js";

/**
 * Gate routes (`POST /scan`, `GET /me/scans`). Must run after authenticate and
 * requireRole("user"). Gate access is not a role: the account needs at least one active
 * assignment (D2, D5, agreed 2026-12-09), read from the database on every request, so a removed
 * assignment stops working at once. Without one: 403 and nothing is written (no scan-log row).
 * Which event a scan is for is still checked inside the scan transaction (scan.service.js).
 *
 * The role is re-read from the database too, not taken from the token (as requireAdmin does): an
 * account promoted to organizer or admin loses gate access at once, even if an organizer added an
 * assignment at the same moment as the promotion removed them (D1, D4).
 * Sets `req.gateEventIds`, the events the user can work the gate for.
 */
export async function requireGateAccess(req, _res, next) {
  try {
    if (!req.user) throw new AppError(401, "UNAUTHENTICATED", "Login required");
    const [account, eventIds] = await Promise.all([
      User.findById(req.user.id, { role: 1 }).lean(),
      activeGateEventIds(req.user.id),
    ]);
    if (!account) throw new AppError(401, "UNAUTHENTICATED", "User no longer exists");
    if (account.role !== "user" || !eventIds.length) {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this resource");
    }
    req.gateEventIds = eventIds;
    next();
  } catch (err) {
    next(err);
  }
}
