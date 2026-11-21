import { Router } from "express";
import { scanSchema, scanHistoryQuerySchema } from "@ticketing/shared";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import { scanTicket, listMyScans } from "./scan.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createScanRouter({ env, limiters }) {
  const router = Router();
  const staffOnly = [authenticate(env.JWT_ACCESS_SECRET), requireRole("staff")];

  // Every result (VALID, ALREADY_USED, INVALID, WRONG_EVENT) is a 200: they are answers, not errors.
  router.post(
    "/scan",
    ...staffOnly,
    rateLimit(limiters.scansPerStaff, (req) => req.user.id),
    validate(scanSchema),
    wrap(async (req, res) => {
      const { eventId, payload } = req.body;
      res.json(await scanTicket({ staff: req.user, eventId, payload, env }));
    }),
  );

  router.get(
    "/me/scans",
    ...staffOnly,
    wrap(async (req, res) => {
      res.json(await listMyScans(req.user, scanHistoryQuerySchema.parse(req.query)));
    }),
  );

  return router;
}
