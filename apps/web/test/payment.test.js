import { describe, it, expect, beforeEach } from "vitest";
import {
  loadRazorpay,
  resetRazorpayLoader,
  checkoutOptions,
  CHECKOUT_SRC,
} from "../src/lib/razorpay.js";
import { isActive, orderHeadline, refundStatusText } from "../src/lib/orderStatus.js";
import { groupByEvent, seatLabel } from "../src/lib/tickets.js";

/** Just enough of document/window for the script loader. */
function fakeDom() {
  const scripts = [];
  const win = {};
  const doc = {
    createElement: () => {
      const el = { remove: () => scripts.splice(scripts.indexOf(el), 1) };
      return el;
    },
    head: { append: (el) => scripts.push(el) },
  };
  return { doc, win, scripts };
}

describe("Razorpay Checkout loader", () => {
  beforeEach(resetRazorpayLoader);

  it("adds one script for any number of callers, and resolves with window.Razorpay", async () => {
    const { doc, win, scripts } = fakeDom();
    const a = loadRazorpay({ doc, win });
    const b = loadRazorpay({ doc, win });
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(CHECKOUT_SRC);
    win.Razorpay = function Razorpay() {};
    scripts[0].onload();
    expect(await a).toBe(win.Razorpay);
    expect(await b).toBe(win.Razorpay);
    expect(await loadRazorpay({ doc, win })).toBe(win.Razorpay); // already loaded: no new script
    expect(scripts).toHaveLength(1);
  });

  it("a failed load can be retried", async () => {
    const { doc, win, scripts } = fakeDom();
    const first = loadRazorpay({ doc, win });
    scripts[0].onerror();
    await expect(first).rejects.toThrow(/Could not reach Razorpay/);
    expect(scripts).toHaveLength(0);
    loadRazorpay({ doc, win });
    expect(scripts).toHaveLength(1);
  });

  it("checkout options come from the server's payload", () => {
    const onPaid = () => {};
    const onDismiss = () => {};
    const opts = checkoutOptions(
      {
        keyId: "rzp_test_abc",
        providerOrderId: "order_1",
        amountCents: 300000,
        currency: "INR",
        name: "Seat Planner",
        description: "2 seats · Show",
        prefill: { name: "Asha", email: "a@example.com" },
      },
      { onPaid, onDismiss },
    );
    expect(opts).toMatchObject({
      key: "rzp_test_abc",
      order_id: "order_1",
      amount: 300000,
      currency: "INR",
      prefill: { email: "a@example.com" },
      handler: onPaid,
      modal: { ondismiss: onDismiss },
    });
  });
});

describe("order status copy", () => {
  it("active means seats are still held", () => {
    expect(["PENDING", "PAYMENT_IN_PROGRESS"].every(isActive)).toBe(true);
    expect(["PAID", "EXPIRED", "CANCELLED", "REFUNDED"].some(isActive)).toBe(false);
  });

  it("explains a refund by its reason and status", () => {
    const order = { status: "REFUNDED", refund: { reason: "SEATS_TAKEN", status: "SUCCEEDED" } };
    const [title, body] = orderHeadline(order);
    expect(title).toBe("Payment refunded");
    expect(body).toMatch(/after your hold had ended/);
    expect(refundStatusText(order.refund)).toMatch(/5-7 working days/);
    expect(orderHeadline({ status: "PAID" })[0]).toBe("You're in!");
  });
});

describe("My tickets grouping", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  const ev = (id, startsAt) => ({ _id: id, title: id, startsAt });
  const t = (id, event, rowLabel, seatNumber) => ({
    _id: id,
    event,
    seat: { rowLabel, seatNumber },
  });

  it("upcoming shows first (soonest at top), then past shows (latest first); seats in order", () => {
    const soon = ev("soon", "2026-11-25T14:00:00Z");
    const later = ev("later", "2026-12-25T14:00:00Z");
    const old = ev("old", "2026-01-01T14:00:00Z");
    const older = ev("older", "2025-06-01T14:00:00Z");
    const { upcoming, past } = groupByEvent(
      [
        t("1", later, "A", 1),
        t("2", soon, "B", 2),
        t("3", soon, "A", 10),
        t("4", soon, "A", 9),
        t("5", older, "A", 1),
        t("6", old, "A", 1),
      ],
      now,
    );
    expect(upcoming.map((g) => g.event._id)).toEqual(["soon", "later"]);
    expect(past.map((g) => g.event._id)).toEqual(["old", "older"]);
    expect(upcoming[0].tickets.map(seatLabel)).toEqual([
      "Row A · Seat 9",
      "Row A · Seat 10",
      "Row B · Seat 2",
    ]);
  });
});
