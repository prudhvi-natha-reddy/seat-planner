/**
 * The web app's Content-Security-Policy and other security headers: the ONE definition. `vite
 * preview` (the production build, apps/web/vite.config.js) serves these, and Phase 10's reverse
 * proxy must serve exactly the same values (docs/security-review.md lists every directive and why).
 *
 * External origins: only what Razorpay Checkout needs, verified by running the complete checkout
 * flow under this policy (pnpm e2e:purchase against the production build):
 *   - https://checkout.razorpay.com  checkout.js, loaded when the buyer presses Pay (script-src)
 *   - https://api.razorpay.com       the Checkout iframe that checkout.js opens (frame-src)
 * Card, UPI and bank details are entered inside Razorpay's iframe and bank pages, never on our page.
 */
export const CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "https://checkout.razorpay.com"],
  // 'unsafe-inline' for styles only: checkout.js injects a <style> element and style attributes into
  // our page, and without them its iframe never becomes visible (seen in the e2e run). A hash would
  // break whenever Razorpay changes its CSS, and it does not take a nonce. Scripts stay strict.
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:"],
  "font-src": ["'self'"],
  // Not https://lumberjack.razorpay.com: that is Checkout's telemetry. It is blocked on purpose and
  // payment works without it (e2e/csp.mjs lists it as the one expected, reported violation).
  "connect-src": ["'self'"],
  "frame-src": ["https://api.razorpay.com"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};

export const CONTENT_SECURITY_POLICY = Object.entries(CSP_DIRECTIVES)
  .map(([name, values]) => `${name} ${values.join(" ")}`)
  .join("; ");

export const SECURITY_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // The gate scanner needs the camera on our own pages; nothing needs the microphone or location.
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};
