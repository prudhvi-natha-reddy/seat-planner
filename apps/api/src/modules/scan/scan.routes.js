import { Router } from "express";
import { scanSchema, scanHistoryQuerySchema } from "@ticketing/shared";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { requireGateAccess } from "../../middleware/requireGateAccess.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import { scanTicket, listMyScans } from "./scan.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createScanRouter({ env, limiters }) {
  const router = Router();
  const users = [authenticate(env.JWT_ACCESS_SECRET), requireRole("user")];

  // Every result (VALID, ALREADY_USED, INVALID, WRONG_EVENT) is a 200: they are answers, not errors.
  // Gate access (an active assignment) is checked after the rate limit, so a flood of scans costs
  // no database reads; which event the scan is for is decided inside the scan transaction.
  router.post(
    "/scan",
    ...users,
    rateLimit(limiters.scansPerStaff, (req) => req.user.id),
    requireGateAccess,
    validate(scanSchema),
    wrap(async (req, res) => {
      const { eventId, payload } = req.body;
      res.json(await scanTicket({ staff: req.user, eventId, payload, env }));
    }),
  );

  router.get(
    "/me/scans",
    ...users,
    requireGateAccess,
    wrap(async (req, res) => {
      res.json(
        await listMyScans(req.user, scanHistoryQuerySchema.parse(req.query), req.gateEventIds),
      );
    }),
  );

  return router;
}
