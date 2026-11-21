// Phase 9: the production bundle is checked automatically on every test run. It is built for real
// (vite build, the same config as deployment) into a temporary folder and searched.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import { CSP_DIRECTIVES, CONTENT_SECURITY_POLICY, SECURITY_HEADERS } from "../securityHeaders.js";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const REPO_ENV = fileURLToPath(new URL("../../../.env", import.meta.url));

/** Demo logins (apps/api/src/lib/demoGuard.js, seed.js) and the published demo password. */
const DEMO_MARKERS = [
  /demo\.test/i, // every demo address: admin@, organizer@, staff@ ... @demo.test
  /demo-password/i, // the README's demo password, demo-password-123
];

/** Server secrets from the developer's .env: none may ever reach the browser bundle. */
function serverSecrets() {
  if (!existsSync(REPO_ENV)) return [];
  return readFileSync(REPO_ENV, "utf8")
    .split(/\r?\n/)
    .map((line) =>
      line.match(/^\s*([A-Z0-9_]*(SECRET|PASSWORD|_URI|_URL)[A-Z0-9_]*)\s*=\s*(.+?)\s*$/),
    )
    .filter((m) => m && !m[1].startsWith("VITE_") && m[3].length >= 12)
    .map((m) => ({ name: m[1], value: m[3].replace(/^["']|["']$/g, "") }));
}

let outDir;
let files; // [{ name, text }]
beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "seat-planner-build-"));
  // Vitest runs with NODE_ENV=test. The bundle is built that way too: dev-only text must be dropped
  // because the build is a production-mode build, whatever NODE_ENV says (finding SR-12).
  expect(process.env.NODE_ENV).toBe("test");
  await build({ root: WEB, logLevel: "silent", build: { outDir, emptyOutDir: true } });
  const names = await readdir(outDir, { recursive: true });
  files = [];
  for (const name of names) {
    if (/\.(html|js|css|json|svg|txt|map)$/.test(name)) {
      files.push({ name, text: await readFile(join(outDir, name), "utf8") });
    }
  }
}, 120_000);
afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

describe("production bundle", () => {
  it("was built and has the app in it (so the searches below are meaningful)", () => {
    expect(files.some((f) => f.name === "index.html")).toBe(true);
    const js = files.filter((f) => f.name.endsWith(".js"));
    expect(js.length).toBeGreaterThan(0);
    expect(js.some((f) => f.text.includes("checkout.razorpay.com"))).toBe(true);
  });

  it("contains no demo account address and no demo password", () => {
    for (const f of files) {
      for (const marker of DEMO_MARKERS) expect(f.text, `${f.name} ${marker}`).not.toMatch(marker);
    }
  });

  it("contains none of the server's secrets from .env", () => {
    for (const { name, value } of serverSecrets()) {
      for (const f of files) expect(f.text.includes(value), `${name} in ${f.name}`).toBe(false);
    }
  });

  it("ships no source maps (they would publish the original source, dev-only text included)", () => {
    expect(files.filter((f) => f.name.endsWith(".map"))).toEqual([]);
    for (const f of files) expect(f.text, f.name).not.toMatch(/sourceMappingURL/);
  });

  it("works under the CSP: no inline script, no inlined font", () => {
    const html = files.find((f) => f.name === "index.html").text;
    for (const tag of html.match(/<script\b[^>]*>/g) ?? [])
      expect(tag).toMatch(/\ssrc="\/assets\//);
    expect(html).not.toMatch(/<script\b(?![^>]*\ssrc=)[^>]*>/);
    expect(html).not.toMatch(/\son[a-z]+=/i); // no inline event handlers
    for (const f of files.filter((x) => x.name.endsWith(".css"))) {
      expect(f.text, f.name).not.toMatch(/data:font/);
    }
  });
});

describe("Content-Security-Policy", () => {
  const external = () =>
    Object.values(CSP_DIRECTIVES)
      .flat()
      .filter((v) => /^https?:/.test(v));

  it("allows exactly the two Razorpay Checkout origins, each only where it is needed", () => {
    expect([...new Set(external())].sort()).toEqual([
      "https://api.razorpay.com",
      "https://checkout.razorpay.com",
    ]);
    expect(CSP_DIRECTIVES["script-src"]).toEqual(["'self'", "https://checkout.razorpay.com"]);
    expect(CSP_DIRECTIVES["frame-src"]).toEqual(["https://api.razorpay.com"]);
    expect(CSP_DIRECTIVES["connect-src"]).toEqual(["'self'"]);
  });

  it("scripts stay strict; nothing may frame the app; no plugins; no base or form hijacking", () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/\*/);
    expect(CSP_DIRECTIVES["frame-ancestors"]).toEqual(["'none'"]);
    expect(CSP_DIRECTIVES["object-src"]).toEqual(["'none'"]);
    expect(CSP_DIRECTIVES["base-uri"]).toEqual(["'none'"]);
    expect(CSP_DIRECTIVES["form-action"]).toEqual(["'self'"]);
    expect(CSP_DIRECTIVES["default-src"]).toEqual(["'self'"]);
  });

  it("the production build is served with the policy and the other security headers", async () => {
    const server = await preview({
      root: WEB,
      logLevel: "silent",
      build: { outDir },
      preview: { port: 0, strictPort: false, open: false },
    });
    try {
      const { port } = server.httpServer.address();
      for (const path of ["/", "/events/abc", "/orders/abc"]) {
        const res = await fetch(`http://localhost:${port}${path}`);
        expect(res.status, path).toBe(200);
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
          expect(res.headers.get(name), `${name} on ${path}`).toBe(value);
        }
      }
    } finally {
      await new Promise((resolve) => server.httpServer.close(resolve));
    }
  });
});
