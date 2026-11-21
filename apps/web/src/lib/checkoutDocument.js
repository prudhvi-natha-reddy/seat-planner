import { isCheckoutPath } from "../../securityHeaders.js";

/**
 * The page's Content-Security-Policy is fixed when the document loads. Only documents loaded at an
 * order page (/orders/:id) allow the inline styles Razorpay Checkout needs (securityHeaders.js), so
 * the order page must always be a full page load, never a client-side route change from a page
 * loaded elsewhere.
 */

/** The path this document was loaded at (not where client-side routing has taken it since). */
export function documentPath(win = window) {
  const [nav] = win.performance?.getEntriesByType?.("navigation") ?? [];
  return new URL(nav?.name ?? win.location.href).pathname;
}

/** True when `currentPath` is the order page but this document was loaded somewhere else. */
export const needsCheckoutDocument = (loadedPath, currentPath) =>
  isCheckoutPath(currentPath) && !isCheckoutPath(loadedPath);

/** Goes to an order page as a full page load. */
export const openOrderPage = (orderId, win = window) => win.location.assign(`/orders/${orderId}`);
