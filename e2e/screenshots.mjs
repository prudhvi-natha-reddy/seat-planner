// Visual check of every page on a phone and a laptop, driven like a real user.
// Usage (API + web running):  node e2e/screenshots.mjs   -> e2e/screenshots/*.png
// Also fails on console errors and on horizontal overflow (the classic mobile layout bug).
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  laptop: { viewport: { width: 1440, height: 900 } },
};

const problems = [];
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

for (const [device, opts] of Object.entries(DEVICES)) {
  // Reduced motion makes animations instant, so screenshots never catch a half-finished frame.
  const context = await browser.newContext({ ...opts, reducedMotion: "reduce" });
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

  // Home
  await page.goto(`${BASE}/`);
  await page.locator("a[href^='/events/']").first().waitFor();
  await shot("1-home", true);
  if (device === "phone") {
    await page.getByRole("button", { name: "Open menu" }).click();
    await shot("1b-menu");
    await page.getByRole("button", { name: "Close menu" }).click();
  }

  // Register a fresh buyer
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Your name").waitFor();
  await shot("2-register");
  await page.getByLabel("Your name").fill("Asha Rao");
  await page.getByLabel("Email").fill(`shot-${device}-${Date.now()}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill("password123");
  await page.getByRole("button", { name: /create account/i }).click();
  await page.waitForURL(`${BASE}/`);

  // Event page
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

  // Hold -> order page
  await page.locator("button:visible", { hasText: /^Hold \d/ }).click();
  await page.waitForURL(/\/orders\//);
  await page.getByRole("timer").waitFor();
  await page.waitForTimeout(300);
  await shot("5-order", true);

  // Release
  await page.getByRole("button", { name: /release seats/i }).click();
  await page.getByRole("heading", { name: /seats released/i }).waitFor();
  await shot("6-released", true);

  // 404
  await page.goto(`${BASE}/no-such-page`);
  await page.getByRole("heading", { name: /seat 404/i }).waitFor();
  await shot("7-404");
  await context.close();

  // Logged-out login page
  const anon = await browser.newContext({ ...opts, reducedMotion: "reduce" });
  const loginPage = await anon.newPage();
  await loginPage.goto(`${BASE}/login`);
  await loginPage.getByLabel("Email").waitFor();
  await loginPage.screenshot({ path: `${OUT}${device}-8-login.png` });
  console.log(`saved ${device}-8-login.png`);
  await anon.close();
}

await browser.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("\nno console errors, no horizontal overflow, selection worked on both devices");
