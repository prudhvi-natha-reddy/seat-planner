// Phase 8 admin check in a real browser. Usage (API + web running, Razorpay test keys in .env):
//   pnpm e2e:admin   -> e2e/screenshots/admin-*.png
//
//   1. A buyer applies to organize; the demo admin approves it (with a reason); the buyer switches
//      to their organizer account without logging out.
//   2. The admin finds another account and makes it an organizer (gate access is not a role since
//      U1: organizers assign user accounts to their events).
//   3. A third buyer pays for a seat through Razorpay's TEST-mode Checkout; the admin finds the order
//      by the buyer's email and refunds the whole order. The outbox asks Razorpay for the refund.
//   4. The audit log lists all three actions with their reasons; the admin cannot buy tickets.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { watchCsp, cspSummary } from "./csp.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
const ADMIN = { email: "admin@demo.test", password: "demo-password-123" };
const TEST_MOBILE = "9123456780";
const stamp = Date.now();
const problems = [];
const check = (ok, message) => ok || problems.push(message);

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

async function open(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await watchCsp(context, { base: BASE, name, problems });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && (m.location().url ?? "").startsWith(BASE))
      problems.push(`[${name}] console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`[${name}] page error: ${e.message}`));
  return { context, page };
}
async function register(page, name, email) {
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /create account/i }).click();
  await page.waitForURL(`${BASE}/`);
}
async function login(page, { email, password }) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /^log in$/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}
/** Opens the reason form behind `button`, writes the reason and confirms. */
async function withReason(scope, button, reason) {
  await scope.getByRole("button", { name: button }).first().click();
  await scope.getByLabel("Reason (kept in the audit log)").fill(reason);
  await scope.getByRole("button", { name: button }).first().click();
}

// --- 1. Apply, approve, switch ------------------------------------------------------------------
const applicant = await open("applicant");
const applicantEmail = `applicant-${stamp}@example.com`;
await register(applicant.page, "Asha Applicant", applicantEmail);
await applicant.page.getByRole("link", { name: "Organize" }).first().click();
await applicant.page.getByLabel("Organization or your name").fill(`Pune Jazz Nights ${stamp}`);
await applicant.page
  .getByLabel("What do you run?")
  .fill("Monthly jazz evenings at a 300-seat hall.");
await applicant.page.getByRole("button", { name: "Send application" }).click();
await applicant.page.getByText("Application received").waitFor();
console.log("buyer applied to organize");

const admin = await open("admin");
const ap = admin.page;
await login(ap, ADMIN);
await ap.getByRole("link", { name: "Admin" }).first().click();
await ap.getByText("Pending applications").waitFor();
await ap.screenshot({ path: `${OUT}admin-1-overview.png`, fullPage: true });
await ap.getByRole("button", { name: "Applications" }).click();
const card = ap.locator("li", { hasText: `Pune Jazz Nights ${stamp}` });
await withReason(card, "Approve", "Verified the venue booking by phone");
await ap.locator("li", { hasText: `Pune Jazz Nights ${stamp}` }).waitFor({ state: "detached" });
console.log("admin approved the application (with a reason)");

await applicant.page.reload();
await applicant.page.getByRole("button", { name: /go to your organizer account/i }).click();
await applicant.page.waitForURL(`${BASE}/organizer`);
// Since U2 the organizer home is the Dashboard (D9); the events list moved to /organizer/events.
await applicant.page.getByRole("heading", { name: "Dashboard" }).waitFor();
console.log("the applicant switched to their organizer account without logging out");

// --- 2. Change an existing account's role ----------------------------------------------------------
const gateEmail = `gate-${stamp}@example.com`;
const gate = await open("gate");
await register(gate.page, "Gita Gatekeeper", gateEmail);
await ap.getByRole("button", { name: "Users" }).click();
await ap.getByLabel("Search").fill(gateEmail);
await ap.getByRole("button", { name: "Search" }).click();
const row = ap.locator("li", { hasText: gateEmail });
await row.getByLabel(`New role for ${gateEmail}`).selectOption("organizer");
await withReason(row, "Make organizer", "Runs the Friday shows");
await ap
  .locator("li", { hasText: gateEmail })
  .getByText(/^organizer ·/)
  .waitFor();
console.log("admin made an existing account an organizer");

// --- 3. A paid order, refunded by support ----------------------------------------------------------
const buyer = await open("buyer");
const buyerEmail = `refund-${stamp}@example.com`;
await register(buyer.page, "Ravi Refund", buyerEmail);
const eventPath = await buyer.page.locator("a[href^='/events/']").first().getAttribute("href");
await buyer.page.goto(`${BASE}${eventPath}`);
await buyer.page.locator('[data-seat-id][aria-pressed="false"]').first().click();
await buyer.page.locator("button:visible", { hasText: /^Hold \d/ }).click();
await buyer.page.waitForURL(/\/orders\//);
await buyer.page.getByRole("button", { name: /^Pay ₹/ }).click();
const checkout = await (
  await buyer.page.waitForSelector("iframe.razorpay-checkout-frame", { timeout: 30_000 })
).contentFrame();
const netbanking = checkout.getByTestId("Netbanking");
await netbanking.waitFor({ timeout: 30_000 });
const contact = checkout.locator("input[name=contact]");
if (
  await contact.waitFor({ timeout: 4000 }).then(
    () => true,
    () => false,
  )
) {
  await contact.fill(TEST_MOBILE);
  await checkout
    .getByTestId("contact-overlay-container")
    .getByRole("button", { name: "Continue" })
    .click();
}
await netbanking.click();
const bankPage = buyer.context.waitForEvent("page", { timeout: 30_000 });
await checkout.getByText("Canara Bank", { exact: true }).first().click();
const bank = await bankPage;
await bank.waitForURL(/razorpay\.com/, { timeout: 30_000 });
await bank.getByRole("button", { name: "Success" }).click();
await buyer.page.getByRole("heading", { name: "You're in!" }).waitFor({ timeout: 60_000 });
console.log("a buyer paid through Razorpay test Checkout");

await ap.getByRole("button", { name: "Orders" }).click();
await ap.getByLabel("Search").fill(buyerEmail);
await ap.getByRole("button", { name: "Search" }).click();
await ap.locator(`a[href^='/admin/orders/']`, { hasText: "Ravi Refund" }).click();
await ap.getByText("Refund the whole order").waitFor();
await withReason(ap, "Refund the whole order", "Buyer cannot attend: family emergency");
await ap.getByText("REFUNDED", { exact: true }).waitFor();
// The outbox worker sends the refund to Razorpay within a few seconds.
let refundState = "";
for (let i = 0; i < 20 && !/Refunded|Refund processing/.test(refundState); i++) {
  await ap.waitForTimeout(1500);
  await ap.reload();
  refundState = (await ap.locator("h1 + p").textContent()) ?? "";
}
check(
  /Refunded|Refund processing/.test(refundState),
  `refund did not reach Razorpay: "${refundState}"`,
);
await ap.screenshot({ path: `${OUT}admin-2-refunded-order.png`, fullPage: true });
console.log(
  `support refunded the whole order; refund state: ${refundState.split("·").pop().trim()}`,
);

await buyer.page.reload();
await buyer.page.getByRole("heading", { name: "Payment refunded" }).waitFor();
check(
  (await buyer.page.textContent("body")).includes("Our support team cancelled this booking"),
  "the buyer's order page does not explain the support refund",
);
console.log("the buyer's order page explains the refund");

// --- 4. Audit log; admins cannot buy -----------------------------------------------------------------
await ap.goto(`${BASE}/admin?tab=audit`);
for (const reason of [
  "Verified the venue booking by phone",
  "Working the Friday gate",
  "Buyer cannot attend: family emergency",
]) {
  await ap.getByText(reason, { exact: false }).first().waitFor();
}
await ap.screenshot({ path: `${OUT}admin-3-audit.png`, fullPage: true });
console.log("the audit log lists all three actions with their reasons");

await ap.goto(`${BASE}/tickets`);
await ap.getByText("Not for this account").waitFor();
console.log("an admin cannot open the buyer pages");

await browser.close();
console.log(cspSummary());
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("\nadmin check passed");
