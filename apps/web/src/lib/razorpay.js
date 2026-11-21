/** Razorpay's hosted Checkout (it opens as a modal over our page; card/UPI details never touch us). */
export const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

let loading = null;

/**
 * Loads Checkout on first use only, so no third-party script runs on pages that do not pay.
 * Parallel callers share one <script>; a failed load can be retried.
 * @returns {Promise<new (options: object) => { open(): void, close(): void, on(e: string, f: Function): void }>}
 */
export function loadRazorpay({ doc = document, win = window } = {}) {
  if (win.Razorpay) return Promise.resolve(win.Razorpay);
  loading ??= new Promise((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () =>
      win.Razorpay ? resolve(win.Razorpay) : reject(new Error("Razorpay did not load"));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Could not reach Razorpay. Check your connection and try again."));
    };
    doc.head.append(script);
  });
  return loading;
}

/** Test hook: forget a previous load. */
export const resetRazorpayLoader = () => {
  loading = null;
};

/**
 * Checkout options from our API's checkout payload. The amount and order id come from the server
 * (the Razorpay order was created there), so the browser cannot change what is charged.
 */
export function checkoutOptions(checkout, { onPaid, onDismiss }) {
  return {
    key: checkout.keyId,
    order_id: checkout.providerOrderId,
    amount: checkout.amountCents,
    currency: checkout.currency,
    name: checkout.name,
    description: checkout.description,
    prefill: checkout.prefill,
    theme: { color: "#e5432b" },
    // Gets { razorpay_payment_id, razorpay_order_id, razorpay_signature }: proof for the server to
    // verify. The browser saying "success" is not enough on its own.
    handler: onPaid,
    modal: { ondismiss: onDismiss, confirm_close: true },
  };
}
