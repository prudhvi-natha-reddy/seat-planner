import { Router } from "express";
import QRCode from "qrcode";
import { AppError } from "../../lib/errors.js";
import { authenticate } from "../../middleware/auth.js";
import { listMyTickets, getOwnedTicket, qrPayloadFor } from "./tickets.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createTicketsRouter({ env }) {
  const router = Router();
  const auth = authenticate(env.JWT_ACCESS_SECRET);

  router.get(
    "/me/tickets",
    auth,
    wrap(async (req, res) => res.json({ tickets: await listMyTickets(req.user.id) })),
  );

  /** The QR code as SVG. It is a credential (whoever shows it gets in), so: owner only, never cached. */
  router.get(
    "/tickets/:id/qr",
    auth,
    wrap(async (req, res) => {
      const ticket = await getOwnedTicket(req.params.id, req.user);
      if (ticket.status === "CANCELLED") {
        throw new AppError(410, "TICKET_CANCELLED", "This ticket was cancelled");
      }
      const svg = await QRCode.toString(qrPayloadFor(ticket._id, env), {
        type: "svg",
        margin: 1,
        errorCorrectionLevel: "M",
      });
      res.set("Cache-Control", "private, no-store").type("image/svg+xml").send(svg);
    }),
  );

  return router;
}
