import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import {
  startDb,
  stopDb,
  clearDb,
  buildApp,
  env,
  userWithAuth,
  createPublishedEvent,
} from "./helpers.js";
import { createRazorpayMock } from "./razorpayMock.js";
import { Ticket } from "../src/modules/tickets/ticket.model.js";
import { verifyTicketPayload } from "../src/lib/hmac.js";
import { qrPayloadFor } from "../src/modules/tickets/tickets.service.js";

let app;
let rzp;
beforeAll(async () => {
  await startDb();
  rzp = createRazorpayMock();
  app = buildApp({ razorpay: rzp.client });
});
afterAll(stopDb);
beforeEach(clearDb);

const get = (path, headers = {}) => request(app).get(`/api/v1${path}`).set(headers);

/** A buyer with paid tickets for `n` seats. */
async function buyerWithTickets(n = 2) {
  const ev = await createPublishedEvent(app, { title: "Jazz Night" });
  const buyer = await userWithAuth("buyer");
  const post = (path, body) => request(app).post(`/api/v1${path}`).set(buyer.headers).send(body);
  const { order } = (await post(`/events/${ev.eventId}/holds`, { seatIds: ev.seatIds.slice(0, n) }))
    .body;
  const { checkout } = (await post(`/orders/${order._id}/checkout`)).body;
  await post(
    `/orders/${order._id}/payment`,
    rzp.checkoutResponse(rzp.pay(checkout.providerOrderId)),
  );
  return { ...ev, buyer, order };
}

describe("GET /me/tickets", () => {
  it("lists the buyer's own tickets with event, seat and section", async () => {
    const { buyer, order, eventId } = await buyerWithTickets(2);
    const res = await get("/me/tickets", buyer.headers);
    expect(res.status).toBe(200);
    expect(res.body.tickets).toHaveLength(2);
    expect(res.body.tickets[0]).toMatchObject({
      orderId: order._id,
      status: "VALID",
      event: { _id: eventId, title: "Jazz Night", venue: "Hall" },
      seat: { rowLabel: "A" },
      section: { name: "Gold", color: "#ffcc00" },
    });
    // The QR payload is only ever served as an image, never in JSON.
    expect(JSON.stringify(res.body)).not.toMatch(/\.[A-Za-z0-9_-]{43}/);
  });

  it("other users see none of them; anonymous gets 401", async () => {
    await buyerWithTickets(1);
    const other = await userWithAuth("buyer");
    expect((await get("/me/tickets", other.headers)).body.tickets).toEqual([]);
    expect((await get("/me/tickets")).status).toBe(401);
  });
});

describe("GET /tickets/:id/qr", () => {
  it("the owner gets an SVG QR code, never cached", async () => {
    const { buyer } = await buyerWithTickets(1);
    const [ticket] = (await get("/me/tickets", buyer.headers)).body.tickets;
    const res = await get(`/tickets/${ticket._id}/qr`, buyer.headers).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body.toString()).toMatch(/^<svg/);
    // What the QR encodes verifies back to this ticket (the scanner's check in Phase 8).
    expect(verifyTicketPayload(qrPayloadFor(ticket._id, env), env.TICKET_QR_SECRET)).toBe(
      ticket._id,
    );
  });

  it("anyone else gets 404 (not 403: ticket ids are not confirmed to strangers)", async () => {
    const { buyer } = await buyerWithTickets(1);
    const [ticket] = (await get("/me/tickets", buyer.headers)).body.tickets;
    const other = await userWithAuth("buyer");
    expect((await get(`/tickets/${ticket._id}/qr`, other.headers)).status).toBe(404);
    expect((await get("/tickets/not-an-id/qr", buyer.headers)).status).toBe(404);
    expect((await get(`/tickets/${ticket._id}/qr`)).status).toBe(401);
  });

  it("a cancelled ticket has no QR code (410)", async () => {
    const { buyer } = await buyerWithTickets(1);
    const [ticket] = (await get("/me/tickets", buyer.headers)).body.tickets;
    await Ticket.updateOne({ _id: ticket._id }, { status: "CANCELLED", isLive: false });
    expect((await get(`/tickets/${ticket._id}/qr`, buyer.headers)).status).toBe(410);
  });
});
