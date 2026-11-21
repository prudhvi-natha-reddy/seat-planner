// Phase 6 "done" check: two real browsers on one event see each other's holds in under a second.
// Usage (API + web running):  node e2e/realtime.mjs   -> prints latencies, e2e/screenshots/rt-*.png
//
//   Browser A (a buyer) holds two seats. Browser B (anonymous) had already picked one of them.
//   B must see both seats turn held, be told "Someone beat you to it", then see the seats come back
//   when A releases. Then B drops off the network, A holds again, and B must catch up on reconnect.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { watchCsp, cspSummary } from "./csp.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const OUT = fileURLToPath(new URL("./screenshots/", import.meta.url));
const LIMIT_MS = 1000;
const problems = [];
const check = (ok, message) => ok || problems.push(message);
/** While B is deliberately offline, the browser logs its failed reconnect attempts: expected. */
let offline = false;
const expected = (text) => offline && text.includes("ERR_INTERNET_DISCONNECTED");

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();

async function open(name) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await watchCsp(context, { base: BASE, name, problems });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && !expected(m.text()))
      problems.push(`[${name}] console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`[${name}] page error: ${e.message}`));
  return { context, page };
}

const seat = (page, id) => page.locator(`[data-seat-id="${id}"]`);
const labelOf = (page, id) => seat(page, id).getAttribute("aria-label");
/** Milliseconds until seat `id` in `page` has an aria-label containing `text` (checked every frame). */
async function timeUntil(page, id, text, since) {
  await page.waitForFunction(
    ([sid, t]) =>
      document.querySelector(`[data-seat-id="${sid}"]`)?.getAttribute("aria-label")?.includes(t),
    [id, text],
    { timeout: 10_000 },
  );
  return Date.now() - since;
}
const liveBadge = (page) => page.locator('[title^="Seats update here"]');

// --- A: a fresh buyer. B: an anonymous visitor. Both on the same event. -------------------------
const A = await open("A");
await A.page.goto(`${BASE}/register`);
await A.page.getByLabel("Your name").fill("Live Tester");
await A.page.getByLabel("Email").fill(`live-${Date.now()}@example.com`);
await A.page.getByLabel("Password", { exact: true }).fill("password123");
await A.page.getByRole("button", { name: /create account/i }).click();
await A.page.waitForURL(`${BASE}/`);
const eventPath = await A.page.locator("a[href^='/events/']").first().getAttribute("href");

const B = await open("B");
// B's WebSockets go through Playwright (passed straight to the server), so step 3 can cut them:
// offline mode alone does not close a WebSocket that is already open.
const bSockets = [];
await B.page.routeWebSocket(/\/socket\.io\//, (ws) => {
  ws.connectToServer();
  bSockets.push(ws);
});
await Promise.all([A.page.goto(`${BASE}${eventPath}`), B.page.goto(`${BASE}${eventPath}`)]);
await Promise.all([liveBadge(A.page).waitFor(), liveBadge(B.page).waitFor()]);
console.log("both browsers connected (Live badge shown)");

const [s1, s2, s3] = await A.page
  .locator('[data-seat-id][aria-pressed="false"]')
  .evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute("data-seat-id")));

// --- 1. A holds s1 + s2; B had picked s1 ----------------------------------------------------------
await seat(B.page, s1).click();
await seat(A.page, s1).click();
await seat(A.page, s2).click();
const holdAt = Date.now();
await A.page.locator("button:visible", { hasText: /^Hold \d/ }).click();
const heldMs = await timeUntil(B.page, s2, "on hold", holdAt);
const takenMs = await timeUntil(B.page, s1, "just taken", holdAt);
console.log(
  `hold    -> B sees it held after ${heldMs} ms (its own pick flagged after ${takenMs} ms)`,
);
check(heldMs < LIMIT_MS, `hold took ${heldMs} ms to reach B (limit ${LIMIT_MS})`);
check(
  await B.page.getByText("Someone beat you to it").first().isVisible(),
  "B was not told that its seat was taken",
);
check(
  (await B.page.locator('[data-seat-id][aria-pressed="true"]').count()) === 0,
  "the taken seat is still in B's selection",
);
await B.page.screenshot({ path: `${OUT}rt-1-b-sees-hold.png` });

// --- 2. A releases: the seats come back for B ----------------------------------------------------
await A.page.waitForURL(/\/orders\//);
const releaseAt = Date.now();
await A.page.getByRole("button", { name: /release seats/i }).click();
const freedMs = await timeUntil(B.page, s2, "available", releaseAt);
await timeUntil(B.page, s1, "available", releaseAt); // B's "just taken" flag clears: pickable again
console.log(`release -> B sees it free after ${freedMs} ms`);
check(freedMs < LIMIT_MS, `release took ${freedMs} ms to reach B (limit ${LIMIT_MS})`);

// --- 3. B's connection drops, A holds s3 meanwhile, B reconnects: the join reply catches it up -----
offline = true;
await B.page.context().setOffline(true); // reconnect attempts fail until we come back
bSockets.forEach((ws) => ws.close());
await liveBadge(B.page).waitFor({ state: "detached", timeout: 10_000 });
console.log("B dropped off (Live badge gone)");

await A.page.goto(`${BASE}${eventPath}`);
await liveBadge(A.page).waitFor();
await seat(A.page, s3).click();
await A.page.locator("button:visible", { hasText: /^Hold \d/ }).click();
await A.page.waitForURL(/\/orders\//);
await B.page.waitForTimeout(500); // well past the batch window: an update would have arrived by now
check(!(await labelOf(B.page, s3)).includes("on hold"), "B received an update while offline");

const backAt = Date.now();
await B.page.context().setOffline(false);
await liveBadge(B.page).waitFor({ timeout: 30_000 });
offline = false;
const caughtUpMs = await timeUntil(B.page, s3, "on hold", backAt);
console.log(
  `reconnect -> B caught up on the hold it missed, ${caughtUpMs} ms after the network came back` +
    " (mostly Socket.io's reconnect backoff)",
);
await B.page.screenshot({ path: `${OUT}rt-2-b-after-reconnect.png` });
await A.page.getByRole("button", { name: /release seats/i }).click(); // leave the demo clean
await A.page.getByRole("heading", { name: /seats released/i }).waitFor();

await browser.close();
console.log(cspSummary());
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`\nlive updates reach the other browser in under ${LIMIT_MS} ms; no console errors`);
