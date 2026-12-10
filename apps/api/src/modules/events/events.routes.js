import { Router } from "express";
import {
  eventCreateSchema,
  eventUpdateSchema,
  sectionCreateSchema,
  sectionUpdateSchema,
  seatMapSchema,
  eventListQuerySchema,
} from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate, optionalAuthenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { eventsService } from "./events.service.js";
import { getSeatSnapshot } from "../seats/seats.service.js";
import { eventAnalytics, organizerSummary } from "../analytics/analytics.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createEventsRouter({ env }) {
  const router = Router();
  const auth = authenticate(env.JWT_ACCESS_SECRET);
  const maybeAuth = optionalAuthenticate(env.JWT_ACCESS_SECRET);
  const organizer = [auth, requireRole("organizer")];

  // ---- public ----
  router.get(
    "/events",
    wrap(async (req, res) => {
      res.json(await eventsService.listPublished(eventListQuerySchema.parse(req.query)));
    }),
  );

  router.get(
    "/events/:id",
    maybeAuth,
    wrap(async (req, res) => {
      const event = await eventsService.getVisibleEvent(req.params.id, req.user);
      res.json({ event, sections: await eventsService.getSections(event._id) });
    }),
  );

  router.get(
    "/events/:id/seats",
    maybeAuth,
    wrap(async (req, res) => {
      const event = await eventsService.getVisibleEvent(req.params.id, req.user);
      res.json({ eventId: String(event._id), seats: await getSeatSnapshot(event._id) });
    }),
  );

  // ---- organizer (owner only) ----
  router.get(
    "/events/:id/analytics",
    ...organizer,
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.json(await eventAnalytics(event));
    }),
  );

  router.get(
    "/me/events",
    ...organizer,
    wrap(async (req, res) => {
      const { page, limit } = eventListQuerySchema.parse(req.query);
      res.json(await eventsService.listOwn(req.user, { page, limit }));
    }),
  );

  // Upgrade U2 (D9): the Dashboard summary, over the caller's own events only.
  router.get(
    "/me/organizer/summary",
    ...organizer,
    wrap(async (req, res) => {
      res.json({ summary: await organizerSummary(req.user.id) });
    }),
  );

  router.post(
    "/events",
    ...organizer,
    validate(eventCreateSchema),
    wrap(async (req, res) => {
      res.status(201).json({ event: await eventsService.createEvent(req.user.id, req.body) });
    }),
  );

  router.patch(
    "/events/:id",
    ...organizer,
    validate(eventUpdateSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.json({ event: await eventsService.updateEvent(event, req.body) });
    }),
  );

  router.post(
    "/events/:id/sections",
    ...organizer,
    validate(sectionCreateSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.status(201).json({ section: await eventsService.addSection(event, req.body) });
    }),
  );

  router.patch(
    "/events/:id/sections/:sectionId",
    ...organizer,
    validate(sectionUpdateSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      const section = await eventsService.updateSection(event, req.params.sectionId, req.body);
      res.json({ section });
    }),
  );

  router.delete(
    "/events/:id/sections/:sectionId",
    ...organizer,
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      await eventsService.deleteSection(event, req.params.sectionId);
      res.status(204).end();
    }),
  );

  router.post(
    "/events/:id/seat-map",
    ...organizer,
    validate(seatMapSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.status(201).json(await eventsService.generateSeatMap(event, req.body));
    }),
  );

  router.post(
    "/events/:id/publish",
    ...organizer,
    wrap(async (req, res) => {
      const event = await eventsService.getOwnedEvent(req.params.id, req.user);
      res.json({ event: await eventsService.publish(event) });
    }),
  );

  return router;
}
