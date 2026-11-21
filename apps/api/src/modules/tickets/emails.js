import { seatLabel } from "./tickets.service.js";

/** Organizer-entered text (event titles, venues) goes into HTML: escape it, always. */
export const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/** Header values must be one line (a newline in a subject could inject extra mail headers). */
const oneLine = (value) => String(value).replace(/[\r\n]+/g, " ");

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const formatCents = (cents) => money.format(cents / 100);
const formatWhen = (date) =>
  new Date(date).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "full",
    timeStyle: "short",
  });

const REFUND_WHY = {
  SEATS_TAKEN:
    "Your payment arrived after your hold had ended, and by then some of your seats had been " +
    "booked by someone else.",
  AMOUNT_MISMATCH: "The amount paid did not match the order total.",
  EVENT_UNAVAILABLE: "The event is no longer on sale.",
  PURCHASE_LIMIT:
    "These tickets would have taken you past the limit of tickets one person can buy for this event.",
  SUPPORT: "Our support team cancelled the booking, so your tickets are no longer valid.",
};

const layout = (title, inner) =>
  `<!doctype html><html><body style="margin:0;background:#f3ecdf;font-family:Arial,sans-serif;color:#16130f">` +
  `<div style="max-width:560px;margin:0 auto;padding:24px">` +
  `<h1 style="font-size:24px;margin:0 0 12px">${title}</h1>${inner}</div></body></html>`;

/**
 * "Your tickets": one QR code per seat, attached as an inline image (cid:) so it shows without the
 * mail client loading anything remote.
 * @param {{ user: { name: string, email: string }, event: object, tickets: object[],
 *           qrPngs: Map<string, Buffer>, webUrl: string }} data  tickets as from describeTickets
 */
export function ticketsEmail({ user, event, tickets, qrPngs, webUrl }) {
  const when = formatWhen(event.startsAt);
  const myTickets = `${webUrl}/tickets`;
  const rows = tickets
    .map(
      (t) =>
        `<div style="background:#fffaf0;border:2px solid #16130f;border-radius:12px;padding:16px;margin:12px 0;text-align:center">` +
        `<p style="margin:0 0 8px;font-weight:bold">${escapeHtml(seatLabel(t))}` +
        (t.section ? ` · ${escapeHtml(t.section.name)}` : "") +
        `</p><img src="cid:qr-${t._id}" width="220" height="220" alt="QR code for ${escapeHtml(seatLabel(t))}"></div>`,
    )
    .join("");
  return {
    to: user.email,
    subject: oneLine(`Your tickets: ${event.title}`),
    text:
      `Hi ${user.name},\n\nYou're in! ${tickets.length} ticket(s) for ${event.title}, ` +
      `${event.venue}, ${when}.\n\n` +
      tickets.map((t) => `- ${seatLabel(t)}${t.section ? ` (${t.section.name})` : ""}`).join("\n") +
      `\n\nShow the QR codes at the gate. They are also on ${myTickets}\n`,
    html: layout(
      "You're in!",
      `<p>Hi ${escapeHtml(user.name)}, here are your tickets for <b>${escapeHtml(event.title)}</b>, ` +
        `${escapeHtml(event.venue)}, ${escapeHtml(when)}.</p>${rows}` +
        `<p>Show these at the gate, or open <a href="${escapeHtml(myTickets)}">My tickets</a>.</p>`,
    ),
    attachments: tickets.map((t) => ({
      filename: `ticket-${t._id}.png`,
      content: qrPngs.get(t._id),
      cid: `qr-${t._id}`,
    })),
  };
}

export function refundEmail({ user, event, order, webUrl }) {
  const amount = formatCents(order.refund.amountCents);
  const why = REFUND_WHY[order.refund.reason] ?? "We could not complete your booking.";
  const orderUrl = `${webUrl}/orders/${order._id}`;
  // A support refund cancels a booking that existed; the others are bookings that never completed.
  const lead =
    order.refund.reason === "SUPPORT"
      ? `Your booking for ${event.title} was cancelled.`
      : `We could not book your seats for ${event.title}.`;
  return {
    to: user.email,
    subject: oneLine(`Refund on its way: ${event.title}`),
    text:
      `Hi ${user.name},\n\n${lead} ${why}\n\n` +
      `We have refunded ${amount} to your original payment method. Refunds usually take 5-7 ` +
      `working days to appear.\n\nDetails: ${orderUrl}\n`,
    html: layout(
      "We refunded your payment",
      `<p>Hi ${escapeHtml(user.name)}. ${escapeHtml(lead)} ${escapeHtml(why)}</p>` +
        `<p>We have refunded <b>${escapeHtml(amount)}</b> to your original payment method. ` +
        `Refunds usually take 5-7 working days to appear.</p>` +
        `<p><a href="${escapeHtml(orderUrl)}">See the order</a></p>`,
    ),
  };
}
