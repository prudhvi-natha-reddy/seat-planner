// Content-Security-Policy checks shared by the browser runs.
//
// Every Content-Security-Policy violation on OUR pages is a failure (Razorpay's iframe and bank pages
// run under Razorpay's own policy and are not ours to judge). With E2E_REQUIRE_CSP=1 every page of
// the app must also arrive with the policy header, so a run against a server without it (the Vite
// dev server) cannot pass by accident. Run against the production build:
//   pnpm preview:web            (builds, then serves on http://localhost:4173 with the headers)
//   BASE_URL=http://localhost:4173 E2E_REQUIRE_CSP=1 node e2e/purchase.mjs
export const requireCsp = process.env.E2E_REQUIRE_CSP === "1";

let documentsWithPolicy = 0;
/**
 * Blocked on purpose, reported but not a failure. Checkout and payment work without them (proved by
 * e2e/purchase.mjs under the policy), so the policy does not allow them:
 *  - Razorpay Checkout's telemetry beacon (lumberjack.razorpay.com; to stay blocked, agreed);
 *  - Razorpay's risk-detection script (cdn.razorpay.com/static/cx/razorpay-risk-detection/),
 *    first requested by checkout.js on 2026-11-22; kept blocked (decided 2026-11-22), reconsidered
 *    only after live-mode testing and Razorpay's confirmation (docs/security-review.md, SR-21).
 * Anything else blocked fails the run, and the summary names whatever was blocked.
 */
const EXPECTED = [
  (v) => v.directive === "connect-src" && v.blocked.startsWith("https://lumberjack.razorpay.com/"),
  (v) =>
    v.directive.startsWith("script-src") &&
    v.blocked.startsWith("https://cdn.razorpay.com/static/cx/razorpay-risk-detection/"),
];
const expectedSeen = new Set();

/**
 * @param {import("@playwright/test").BrowserContext} context
 * @param {{ base: string, name: string, problems: string[] }} opts
 */
export async function watchCsp(context, { base, name, problems }) {
  const origin = new URL(base).origin;
  await context.exposeBinding("__reportCspViolation", (_source, v) => {
    if (EXPECTED.some((match) => match(v)))
      return expectedSeen.add(`${v.directive} ${new URL(v.blocked).origin}`);
    problems.push(`[${name}] CSP violation: ${v.directive} blocked "${v.blocked}" at ${v.where}`);
  });
  await context.addInitScript((appOrigin) => {
    if (location.origin !== appOrigin) return; // Razorpay frames and pages: not our policy
    document.addEventListener("securitypolicyviolation", (e) =>
      window.__reportCspViolation({
        directive: e.effectiveDirective,
        blocked: e.blockedURI,
        where: `${e.sourceFile || location.href}:${e.lineNumber}`,
      }),
    );
  }, origin);
  context.on("response", (res) => {
    if (res.request().resourceType() !== "document" || !res.url().startsWith(origin)) return;
    if (res.headers()["content-security-policy"]) documentsWithPolicy += 1;
    else if (requireCsp) problems.push(`[${name}] no Content-Security-Policy on ${res.url()}`);
  });
}

/** One line for the run's summary. */
export const cspSummary = () =>
  (requireCsp
    ? `CSP enforced on ${documentsWithPolicy} page loads, no unexpected violations allowed`
    : `CSP not required (E2E_REQUIRE_CSP unset); ${documentsWithPolicy} page loads had a policy`) +
  (expectedSeen.size ? `; blocked as intended: ${[...expectedSeen].join(", ")}` : "");
