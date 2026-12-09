// Phase 8 gate check in a real browser: buy a ticket, then scan it at the gate on a phone-sized page.
// Usage (API + web running, Razorpay test keys in .env):  pnpm e2e:gate
//   -> e2e/screenshots/gate-*.png
//
//   1. A buyer pays for one seat through Razorpay's TEST-mode Checkout (no real money moves).
//   2. The demo gate staff account (a user assigned to the demo event) opens its scanner. Headless Chromium has no camera,
//      so the page must say so and offer manual entry: that is the path exercised here.
//   3. The ticket's code is entered: VALID. Again: ALREADY_USED. An edited code: INVALID.
//      Recent scans lists all three.
// The code is the ticket id signed with TICKET_QR_SECRET, exactly what its QR image contains; the
// script signs it itself (it has the dev secret) instead of reading the QR picture.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { watchCsp, cspSummary } from "./csp.mjs";
import { signTicketPayload } from "../apps/api/src/lib/hmac.js";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
// Same fallback as the dev API (apps/api/src/scripts/dev-memory.js) when .env does not set one.
const QR_SECRET = process.env.TICKET_QR_SECRET ?? "dev-only-qr-secret-do-not-use-in-production";
const STAFF = { email: "staff@demo.test", password: "demo-password-123" };
const TEST_MOBILE = "9123456780";
const problems = [];
const check = (ok, message) => ok || problems.push(message);

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

async function open(name, viewport = { width: 1280, height: 860 }) {
  const context = await browser.newContext({ viewport });
  await watchCsp(context, { base: BASE, name, problems });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && (m.location().url ?? "").startsWith(BASE))
      problems.push(`[${name}] console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`[${name}] page error: ${e.message}`));
  return { context, page };
}

// --- 1. A buyer buys one ticket ------------------------------------------------------------------
const buyer = await open("buyer");
await buyer.page.goto(`${BASE}/register`);
await buyer.page.getByLabel("Your name").fill("Gate Tester");
await buyer.page.getByLabel("Email").fill(`gate-${Date.now()}@example.com`);
await buyer.page.getByLabel("Password", { exact: true }).fill("password123");
await buyer.page.getByRole("button", { name: /create account/i }).click();
await buyer.page.waitForURL(`${BASE}/`);
const eventPath = await buyer.page.locator("a[href^='/events/']").first().getAttribute("href");
const eventId = eventPath.split("/").pop();
await buyer.page.goto(`${BASE}${eventPath}`);
const seatId = await buyer.page
  .locator('[data-seat-id][aria-pressed="false"]')
  .first()
  .getAttribute("data-seat-id");
await buyer.page.locator(`[data-seat-id="${seatId}"]`).click();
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
const tickets = await buyer.page.evaluate(
  async () =>
    (await (await fetch("/api/v1/me/tickets", { credentials: "include" })).json()).tickets,
);
const ticket = tickets.find((t) => t.event?._id === eventId);
check(Boolean(ticket), "the paid ticket is not on My tickets");
const code = signTicketPayload(ticket._id, QR_SECRET);
console.log(
  `bought one ticket (${ticket.section?.name}, row ${ticket.seat?.rowLabel} seat ${ticket.seat?.seatNumber})`,
);

// --- 2. Staff opens the scanner on a phone-sized screen -------------------------------------------
const staff = await open("staff", { width: 390, height: 844 });
const sp = staff.page;
await sp.goto(`${BASE}/login`);
await sp.getByLabel("Email").fill(STAFF.email);
await sp.getByLabel("Password", { exact: true }).fill(STAFF.password);
await sp.getByRole("button", { name: /^log in$/i }).click();
// Since U1 gate staff are user accounts and land on the home page; their gates are at /staff.
await sp.waitForURL((url) => url.pathname === "/");
await sp.goto(`${BASE}/staff`);
await sp.getByRole("link", { name: "Open scanner" }).first().click();
await sp.waitForURL(new RegExp(`/staff/events/${eventId}/scan$`));
await sp.getByText("Camera unavailable").waitFor({ timeout: 15_000 });
console.log("scanner opened; no camera in headless Chromium, manual entry offered");
await sp.screenshot({ path: `${OUT}gate-1-scanner.png`, fullPage: true });

// --- 3. Scan: VALID, then ALREADY_USED, then an edited code ---------------------------------------
async function enter(text) {
  await sp.getByLabel("Type or paste a code").fill(text);
  await sp.getByRole("button", { name: "Check" }).click();
}
const verdict = () =>
  sp.getByRole("status").filter({ hasText: /let them in|already used|not a valid|wrong event/i });

await enter(code);
await verdict().filter({ hasText: "Valid: let them in" }).waitFor();
const valid = await verdict().textContent();
check(valid.includes(`Seat ${ticket.seat?.seatNumber}`), `VALID does not show the seat: ${valid}`);
await sp.screenshot({ path: `${OUT}gate-2-valid.png`, fullPage: true });
console.log(`VALID: ${valid.trim()}`);

await enter(code);
await verdict().filter({ hasText: "Already used" }).waitFor();
await sp.screenshot({ path: `${OUT}gate-3-already-used.png`, fullPage: true });
console.log(`ALREADY_USED: ${(await verdict().textContent()).trim()}`);

const edited = `${code.slice(0, -1)}${code.endsWith("A") ? "B" : "A"}`;
await enter(edited);
await verdict().filter({ hasText: "Not a valid ticket" }).waitFor();
await sp.screenshot({ path: `${OUT}gate-4-invalid.png`, fullPage: true });
console.log(`INVALID: ${(await verdict().textContent()).trim()}`);

const recent = sp.locator("section", { hasText: "Your recent scans" }).locator("li");
await sp.waitForFunction(() => document.querySelectorAll("section li").length >= 3, null, {
  timeout: 10_000,
});
check((await recent.count()) >= 3, "recent scans does not list the three scans");
console.log(`recent scans lists ${await recent.count()} entries`);

await browser.close();
console.log(cspSummary());
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("\ngate check passed");
