/**
 * The web app's Content-Security-Policy and other security headers: the ONE definition. `vite
 * preview` (the production build, apps/web/vite.config.js) serves these, and Phase 10's reverse
 * proxy must serve exactly the same values, by the same path rule (docs/security-review.md lists
 * every directive and why).
 *
 * External origins: only what Razorpay Checkout needs, verified by running the complete checkout
 * flow under this policy (pnpm e2e:purchase against the production build):
 *   - https://checkout.razorpay.com  checkout.js, loaded when the buyer presses Pay (script-src)
 *   - https://api.razorpay.com       the Checkout iframe that checkout.js opens (frame-src)
 * Card, UPI and bank details are entered inside Razorpay's iframe and bank pages, never on our page.
 * NOT allowed, and no *.razorpay.com wildcard: Razorpay's telemetry (https://lumberjack.razorpay.com)
 * and its risk-detection script (https://cdn.razorpay.com/static/cx/razorpay-risk-detection/).
 * Checkout and payment work without both (e2e/csp.mjs reports them as expected blocks). The
 * risk-detection script is reconsidered only after live-mode testing and Razorpay's confirmation of
 * why it is needed, what it collects and exactly what CSP it needs (docs/security-review.md, SR-21,
 * decided 2026-11-22).
 *
 * Scripts never get 'unsafe-inline' (or 'unsafe-eval'), on any page.
 */
export const CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "https://checkout.razorpay.com"],
  // Our own pages need no inline styles (React's style={} goes through the CSSOM, which CSP allows).
  "style-src": ["'self'"],
  "img-src": ["'self'", "data:"],
  "font-src": ["'self'"],
  "connect-src": ["'self'"],
  "frame-src": ["https://api.razorpay.com"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};

/**
 * The order page, the only page that opens Razorpay Checkout. checkout.js injects a <style> element
 * and style attributes into the page, and without them its iframe never becomes visible (seen in
 * the e2e run). A hash would break whenever Razorpay changes its CSS, and it takes no nonce. So
 * inline STYLES (never scripts) are allowed in documents loaded at this path, and nowhere else.
 */
export const CHECKOUT_PATH = /^\/orders\/[^/]+\/?$/;
export const isCheckoutPath = (pathname) => CHECKOUT_PATH.test(pathname);

export const CHECKOUT_CSP_DIRECTIVES = {
  ...CSP_DIRECTIVES,
  "style-src": ["'self'", "'unsafe-inline'"],
};

const serialize = (directives) =>
  Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");

export const CONTENT_SECURITY_POLICY = serialize(CSP_DIRECTIVES);
export const CHECKOUT_CONTENT_SECURITY_POLICY = serialize(CHECKOUT_CSP_DIRECTIVES);

const OTHER_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // The gate scanner needs the camera on our own pages; nothing needs the microphone or location.
  "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
};

/** The headers for a response at `pathname`. HSTS is the TLS terminator's (Phase 10's Caddy). */
export const securityHeadersFor = (pathname) => ({
  "Content-Security-Policy": isCheckoutPath(pathname)
    ? CHECKOUT_CONTENT_SECURITY_POLICY
    : CONTENT_SECURITY_POLICY,
  ...OTHER_HEADERS,
});
