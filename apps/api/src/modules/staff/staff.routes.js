import { Router } from "express";
import { staffAssignSchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { eventsService } from "../events/events.service.js";
import { staffService } from "./staff.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createStaffRouter({ env }) {
  const router = Router();
  const auth = authenticate(env.JWT_ACCESS_SECRET);
  const organizer = [auth, requireRole("organizer")];

  // Every route below loads the event through getOwnedEvent: another organizer's event is a 404.
  router.get(
    "/events/:id/staff",
    ...organizer,
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.json({ staff: await staffService.list(event) });
    }),
  );

  router.post(
    "/events/:id/staff",
    ...organizer,
    validate(staffAssignSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.status(201).json({ staff: await staffService.assign(event, req.user, req.body.email) });
    }),
  );

  router.delete(
    "/events/:id/staff/:staffId",
    ...organizer,
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      await staffService.unassign(event, req.params.staffId);
      res.status(204).end();
    }),
  );

  router.get(
    "/me/assignments",
    auth,
    requireRole("staff"),
    wrap(async (req, res) => {
      res.json({ events: await staffService.assignmentsFor(req.user) });
    }),
  );

  return router;
}
