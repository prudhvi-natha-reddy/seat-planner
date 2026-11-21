/** Orders that still hold seats: the countdown runs and the buyer can pay or release. */
export const isActive = (status) => status === "PENDING" || status === "PAYMENT_IN_PROGRESS";

const REFUND_REASON = {
  SEATS_TAKEN:
    "Your payment came through after your hold had ended, and someone else had booked some of " +
    "your seats by then. Nobody was charged for seats they did not get.",
  AMOUNT_MISMATCH: "The amount paid did not match the order total.",
  EVENT_UNAVAILABLE: "The event is no longer on sale.",
  PURCHASE_LIMIT:
    "These tickets would have taken you past the limit one person can buy for this event, so " +
    "we refunded them.",
  SUPPORT: "Our support team cancelled this booking and refunded your payment in full.",
};

const REFUND_STATUS = {
  PENDING: "Refund requested. We are sending it to Razorpay.",
  PROCESSING: "Refund on its way. Razorpay is processing it.",
  SUCCEEDED: "Refund sent. It usually shows up in 5-7 working days.",
  FAILED: "The refund did not go through. Our team has been alerted and will sort it out.",
};

/** [headline, line under it] for an order page. */
export function orderHeadline(order) {
  switch (order.status) {
    case "PENDING":
      return ["Seats on hold", "They are yours for a few minutes. Nobody else can take them."];
    case "PAYMENT_IN_PROGRESS":
      return ["Finish paying", "Your seats stay held while you pay."];
    case "PAID":
      return ["You're in!", "Your tickets are ready, and we emailed them to you too."];
    case "REFUNDED":
      return [
        "Payment refunded",
        REFUND_REASON[order.refund?.reason] ?? "We could not complete this booking.",
      ];
    case "EXPIRED":
      return ["Hold expired", "Time ran out, so the seats went back on sale."];
    case "CANCELLED":
      return ["Seats released", "You gave these seats back. Thanks for keeping it fair."];
    default:
      return [`Order ${String(order.status).toLowerCase()}`, ""];
  }
}

export const refundStatusText = (refund) => REFUND_STATUS[refund?.status] ?? "";
