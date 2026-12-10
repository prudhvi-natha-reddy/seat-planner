// Visual check of every page on a phone and a laptop, driven like a real user.
// Usage (API + web running):  node e2e/screenshots.mjs   -> e2e/screenshots/*.png
// Fails on console errors and on horizontal overflow (the classic mobile layout bug).
// Flows: buyer (register, pick, hold, release, my tickets), organizer (build + publish an event), staff.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
const DEMO_PASSWORD = "demo-password-123";
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  laptop: { viewport: { width: 1440, height: 900 } },
};

const problems = [];
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

/** A fresh, logged-out browser tab that records errors and takes checked screenshots. */
async function openPage(device) {
  // Reduced motion makes animations instant, so screenshots never catch a half-finished frame.
  const context = await browser.newContext({ ...DEVICES[device], reducedMotion: "reduce" });
  const page = await context.newPage();
  page.on(
    "console",
    (m) => m.type() === "error" && problems.push(`[${device}] console: ${m.text()}`),
  );
  page.on("pageerror", (e) => problems.push(`[${device}] page error: ${e.message}`));
  const shot = async (name, fullPage = false) => {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    if (overflow > 0)
      problems.push(`[${device}] ${name}: page is ${overflow}px wider than the screen`);
    await page.screenshot({ path: `${OUT}${device}-${name}.png`, fullPage });
    console.log(`saved ${device}-${name}.png`);
  };
  return { context, page, shot };
}

async function logIn(page, email) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: /^log in/i }).click();
}

async function buyerFlow(device) {
  const { context, page, shot } = await openPage(device);

  await page.goto(`${BASE}/`);
  await page.locator("a[href^='/events/']").first().waitFor();
  await shot("1-home", true);
  if (device === "phone") {
    await page.getByRole("button", { name: "Open menu" }).click();
    await shot("1b-menu");
    await page.getByRole("button", { name: "Close menu" }).click();
  }

  await page.goto(`${BASE}/register`);
  await page.getByLabel("Your name").waitFor();
  await shot("2-register");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email").fill(`shot-${device}-${Date.now()}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /create account/i }).click();
  await page.waitForURL(`${BASE}/`);

  await page.locator("a[href^='/events/']").first().click();
  await page.locator("[data-seat-id]").first().waitFor();
  await page.waitForTimeout(300);
  await shot("3-event");

  const ids = await page
    .locator('[data-seat-id][aria-pressed="false"]')
    .evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute("data-seat-id")));
  const seat = (id) => page.locator(`[data-seat-id="${id}"]`);
  if (device === "phone") {
    await seat(ids[0]).tap(); // too small to hit reliably: the first tap zooms in
    await page.waitForTimeout(400);
    await shot("4a-tap-zooms-in");
    for (const id of ids) await seat(id).tap();
    await shot("4b-selected");
    await page.getByRole("button", { name: /your seats/i }).click();
    await shot("4c-selection-sheet");
  } else {
    await seat(ids[0]).hover();
    await shot("4a-hover-tooltip");
    for (const id of ids) await seat(id).click();
    await page.getByRole("button", { name: /^VIP/ }).click(); // price-tier chip: dims others, zooms in
    await page.waitForTimeout(400);
    await shot("4b-selected-vip-focus");
  }
  const pressed = await page.locator('[data-seat-id][aria-pressed="true"]').count();
  if (pressed !== 3) problems.push(`[${device}] expected 3 selected seats, found ${pressed}`);

  await page.locator("button:visible", { hasText: /^Hold \d/ }).click();
  await page.waitForURL(/\/orders\//);
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(300);
  await shot("5-order", true);

  await page.getByRole("button", { name: /release seats/i }).click();
  await page.getByRole("heading", { name: /seats released/i }).waitFor();
  await shot("6-released", true);

  // A new buyer has no tickets yet (a paid purchase is covered by e2e/purchase.mjs).
  await page.goto(`${BASE}/tickets`);
  await page.getByRole("heading", { name: /no tickets yet/i }).waitFor();
  await shot("6b-my-tickets-empty");

  await page.goto(`${BASE}/no-such-page`);
  await page.getByRole("heading", { name: /seat 404/i }).waitFor();
  await shot("7-404");
  await context.close();

  const anon = await openPage(device);
  await anon.page.goto(`${BASE}/login`);
  await anon.page.getByLabel("Email").waitFor();
  await anon.shot("8-login");
  await anon.context.close();
}

async function organizerFlow(device) {
  const { context, page, shot } = await openPage(device);
  await logIn(page, "organizer@demo.test");
  // Since U2 organizers land on the Dashboard (D9); its upcoming demo event links to the editor.
  await page.waitForURL(`${BASE}/organizer`);
  await page.locator("a[href^='/organizer/events/']").first().waitFor();
  await shot("9-organizer-home", true);

  // Step 1: details
  await page.getByRole("link", { name: /new event/i }).click();
  await page.getByLabel("Show title").fill(`Rooftop Jazz (${device})`);
  await page.getByLabel("Venue").fill("Skyline Terrace, Pune");
  await page.getByLabel("Show starts").fill("2027-01-15T20:00");
  await page.getByLabel("Sales open").fill("2026-11-01T10:00");
  await page.getByLabel("Sales close").fill("2027-01-15T18:00");
  await shot("10-editor-details", true);
  await page.getByRole("button", { name: "Create event" }).click();
  await page.waitForURL(/step=tiers/);

  // Step 2: two price tiers
  for (const [name, price] of [
    ["Front", "3500"],
    ["Lawn", "1200"],
  ]) {
    await page.locator("#new-tier-name").fill(name);
    await page.locator("#new-tier-price").fill(price);
    await page.getByRole("button", { name: /add tier/i }).click();
    await page.waitForFunction(() => document.querySelector("#new-tier-name")?.value === "");
  }
  await shot("11-editor-tiers", true);

  // Step 3: seat map with live preview
  await page.getByRole("button", { name: /next: seat map/i }).click();
  await page.locator("[data-seat-id]").first().waitFor();
  for (let i = 0; i < 3; i++)
    await page.getByRole("button", { name: "More rows in Front" }).click();
  await page.waitForTimeout(300);
  await shot("12-editor-map", true);
  await page.getByRole("button", { name: "Save seat map" }).click();
  await page.getByRole("button", { name: "Seat map saved" }).waitFor();

  // Step 4: staff
  await page.getByRole("button", { name: /next: staff/i }).click();
  await page.getByLabel("Staff member's email").fill("staff@demo.test");
  await page.getByRole("button", { name: /^add$/i }).click();
  await page.locator("li", { hasText: "staff@demo.test" }).waitFor();
  await shot("13-editor-staff", true);

  // Step 5: publish
  await page.getByRole("button", { name: /next: publish/i }).click();
  await page.getByRole("button", { name: "Publish event" }).waitFor();
  await shot("14-editor-publish", true);
  await page.getByRole("button", { name: "Publish event" }).click();
  await page.getByRole("button", { name: "Yes, open sales" }).click();
  await page.getByRole("heading", { name: "On sale" }).waitFor();
  await shot("15-editor-published");
  await context.close();
}

async function staffFlow(device) {
  const { context, page, shot } = await openPage(device);
  await logIn(page, "staff@demo.test");
  // Since U1 gate staff are user accounts and land on the home page; their gates are at /staff.
  await page.waitForURL(`${BASE}/`);
  await page.goto(`${BASE}/staff`);
  await page.locator("main li").first().waitFor();
  await shot("16-staff-home", true);
  await context.close();
}

for (const device of Object.keys(DEVICES)) {
  await buyerFlow(device);
  await organizerFlow(device);
  await staffFlow(device);
}

await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(
  "\nno console errors, no horizontal overflow; buyer, organizer and staff flows passed on both devices",
);
