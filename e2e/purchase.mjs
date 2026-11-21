// Phase 7 "done" check in a real browser: a full purchase through Razorpay's TEST-mode Checkout.
// Usage (API with Razorpay test keys in .env + web running):  node e2e/purchase.mjs
//   -> e2e/screenshots/pay-*.png
//
//   Buyer holds 2 seats and pays: Checkout -> Netbanking -> any bank -> "Success" on Razorpay's
//   mock bank page. The server verifies the signature, fetches the payment from Razorpay, issues
//   the tickets. Meanwhile a second (anonymous) browser watches the seats turn sold live.
//   Then: My tickets shows 2 QR codes, the tickets email lands in apps/api/tmp/mail, and a second
//   order whose payment FAILS stays payable and can be released.
// Test mode only: no real money moves. Razorpay's checkout UI is theirs, so its selectors may need
// updating if they redesign it.
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { watchCsp, cspSummary } from "./csp.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
const MAIL_DIR = fileURLToPath(new URL("../apps/api/tmp/mail/", import.meta.url));
const TEST_MOBILE = "9123456780"; // Razorpay rejects obviously fake numbers like 9999999999
const startedAt = Date.now();
const problems = [];
const check = (ok, message) => ok || problems.push(message);

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

async function open(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await watchCsp(context, { base: BASE, name, problems });
  const page = await context.newPage();
  // Only our app's errors count. Razorpay's iframe logs its own (tracking, device probes).
  page.on("console", (m) => {
    if (m.type() === "error" && (m.location().url ?? "").startsWith(BASE))
      problems.push(`[${name}] console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`[${name}] page error: ${e.message}`));
  return { context, page };
}
const seat = (page, id) => page.locator(`[data-seat-id="${id}"]`);
const waitForLabel = (page, id, text) =>
  page.waitForFunction(
    ([sid, t]) =>
      document.querySelector(`[data-seat-id="${sid}"]`)?.getAttribute("aria-label")?.includes(t),
    [id, text],
    { timeout: 15_000 },
  );

/** Opens Checkout from the order page and pays by test Netbanking, pressing `outcome` at the bank. */
async function payWithTestBank(page, context, outcome) {
  await page.getByRole("button", { name: /^Pay ₹/ }).click();
  const checkout = await (
    await page.waitForSelector("iframe.razorpay-checkout-frame", { timeout: 30_000 })
  ).contentFrame();
  const netbanking = checkout.getByTestId("Netbanking");
  await netbanking.waitFor({ timeout: 30_000 });
  // First time only: Razorpay asks for a mobile number (it remembers it for the next checkout).
  const contact = checkout.locator("input[name=contact]");
  const asksForContact = await contact.waitFor({ timeout: 4000 }).then(
    () => true,
    () => false,
  );
  if (asksForContact) {
    await contact.fill(TEST_MOBILE);
    await checkout
      .getByTestId("contact-overlay-container")
      .getByRole("button", { name: "Continue" })
      .click();
  }
  await netbanking.click();
  const bankPage = context.waitForEvent("page", { timeout: 30_000 });
  await checkout.getByText("Canara Bank", { exact: true }).first().click();
  const bank = await bankPage;
  await bank.waitForURL(/razorpay\.com/, { timeout: 30_000 });
  await bank.getByRole("button", { name: outcome }).click();
  return checkout;
}

// --- Buyer and an anonymous viewer on the demo event ---------------------------------------------
const buyer = await open("buyer");
const { page } = buyer;
const email = `pay-${Date.now()}@example.com`;
await page.goto(`${BASE}/register`);
await page.getByLabel("Your name").fill("Pay Tester");
await page.getByLabel("Email").fill(email);
await page.getByLabel("Password", { exact: true }).fill("password123");
await page.getByRole("button", { name: /create account/i }).click();
await page.waitForURL(`${BASE}/`);
const eventPath = await page.locator("a[href^='/events/']").first().getAttribute("href");

const viewer = await open("viewer");
await Promise.all([page.goto(`${BASE}${eventPath}`), viewer.page.goto(`${BASE}${eventPath}`)]);
await viewer.page.locator('[title^="Seats update here"]').waitFor();
const [s1, s2] = await page
  .locator('[data-seat-id][aria-pressed="false"]')
  .evaluateAll((els) => els.slice(0, 2).map((el) => el.getAttribute("data-seat-id")));
await seat(page, s1).click();
await seat(page, s2).click();
await page.locator("button:visible", { hasText: /^Hold \d/ }).click();
await page.waitForURL(/\/orders\//);
await waitForLabel(viewer.page, s1, "on hold");
console.log("held 2 seats; the viewer sees them on hold");

// --- 1. Pay: success ------------------------------------------------------------------------------
await payWithTestBank(page, buyer.context, "Success");
await page.getByRole("heading", { name: "You're in!" }).waitFor({ timeout: 60_000 });
console.log("paid through Razorpay test Checkout -> order PAID (signature verified by the API)");
await page.screenshot({ path: `${OUT}pay-1-paid.png` });
await waitForLabel(viewer.page, s1, "sold");
await waitForLabel(viewer.page, s2, "sold");
console.log("the viewer saw both seats turn sold, live");

// --- 2. My tickets: two QR codes that actually load -----------------------------------------------
await page.getByRole("link", { name: /view my tickets/i }).click();
await page.getByRole("heading", { name: "My tickets" }).waitFor();
const qr = page.locator('img[alt^="QR code for"]');
await qr.first().waitFor();
await page.waitForFunction(
  () =>
    [...document.querySelectorAll('img[alt^="QR code for"]')].every(
      (img) => img.complete && img.naturalWidth > 0,
    ),
  null,
  { timeout: 15_000 },
);
check((await qr.count()) === 2, `expected 2 QR codes, found ${await qr.count()}`);
await page.screenshot({ path: `${OUT}pay-2-my-tickets.png`, fullPage: true });
console.log("My tickets shows 2 QR codes");

// --- 3. The tickets email (outbox worker, file transport in dev) ---------------------------------
async function findMail() {
  const names = await readdir(MAIL_DIR).catch(() => []);
  for (const name of names.filter((n) => n.endsWith(".eml"))) {
    const file = `${MAIL_DIR}${name}`;
    if ((await stat(file)).mtimeMs < startedAt) continue;
    const raw = await readFile(file, "utf8");
    if (raw.includes(email) && raw.includes("Your tickets")) return { name, raw };
  }
  return null;
}
let mail = null;
for (let i = 0; i < 20 && !mail; i++) {
  mail = await findMail();
  if (!mail) await new Promise((r) => setTimeout(r, 500));
}
check(Boolean(mail), "no tickets email in apps/api/tmp/mail");
if (mail) {
  const pngs = (mail.raw.match(/Content-Type: image\/png/g) ?? []).length;
  check(pngs === 2, `the email should carry 2 QR images, found ${pngs}`);
  console.log(`tickets email written: apps/api/tmp/mail/${mail.name} (${pngs} QR images)`);
}

// --- 4. A failed payment leaves the order payable, then it can be released ------------------------
await page.goto(`${BASE}${eventPath}`);
await page.locator('[data-seat-id][aria-pressed="false"]').first().waitFor();
const [s3] = await page
  .locator('[data-seat-id][aria-pressed="false"]')
  .evaluateAll((els) => els.slice(0, 1).map((el) => el.getAttribute("data-seat-id")));
await seat(page, s3).click();
await page.locator("button:visible", { hasText: /^Hold \d/ }).click();
await page.waitForURL(/\/orders\//);
const checkout = await payWithTestBank(page, buyer.context, "Failure");
await checkout.getByText("Payment could not be completed").waitFor({ timeout: 30_000 });
await page.screenshot({ path: `${OUT}pay-3-failed-in-checkout.png` });
// The buyer gives up: close Razorpay's failure sheet, then its window, then confirm "Yes, exit"
// (we open Checkout with confirm_close). Each close sits on top of the last, hence the loop.
const payButton = page.getByRole("button", { name: /^Pay ₹/ });
for (let i = 0; i < 5 && !(await payButton.isVisible()); i++) {
  const yesExit = checkout.getByTestId("confirm-positive");
  if (await yesExit.isVisible()) await yesExit.click();
  else await checkout.getByTestId("checkout-close").click({ force: true });
  await page.waitForTimeout(800);
}
await payButton.waitFor({ timeout: 20_000 });
check(
  await page
    .getByText(/declined|did not go through|didn't go through/i)
    .first()
    .isVisible(),
  "the failed payment was not explained on the order page",
);
check(
  await page.getByRole("heading", { name: "Finish paying" }).isVisible(),
  "after a failed payment the order should still be payable",
);
await page.screenshot({ path: `${OUT}pay-4-after-failure.png` });
console.log("a failed payment leaves the order payable, with the reason shown");
await page.getByRole("button", { name: /release seats/i }).click();
await page.getByRole("heading", { name: /seats released/i }).waitFor();
await waitForLabel(viewer.page, s3, "available");
console.log("released; the seat is back on sale for the viewer");

await browser.close();
console.log(cspSummary());
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("\nfull purchase with Razorpay test mode works end to end; no console errors");
