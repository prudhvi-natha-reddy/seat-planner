// Query audit: plans every distinct query the test suite ran, against an empty database with all of
// the app's indexes, and lists the ones MongoDB would answer with a collection scan or an in-memory
// sort. Usage: pnpm --filter @ticketing/api query-audit
import { readFileSync, rmSync } from "node:fs";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { ensureIndexes } from "../src/lib/db.js";
import { deserialize, explainQuery, shapeOf, summarize } from "./queryPlans.js";

await import("../src/app.js"); // registers every model the API uses
await import("../src/lib/demoGuard.js");

// With a file argument, analyse that recording; without one, run the whole suite to record first.
let file = process.argv[2];
if (!file) {
  file = join(tmpdir(), `seat-planner-queries-${process.pid}.ndjson`);
  rmSync(file, { force: true });
  console.log("running the test suite with query recording (vitest.audit.config.js)...");
  execSync("npx vitest run --config vitest.audit.config.js", {
    stdio: "ignore",
    env: { ...process.env, QUERY_AUDIT_FILE: file },
  });
}
const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
const byShape = new Map();
for (const line of lines) {
  const q = deserialize(line);
  const key = shapeOf(q);
  const entry = byShape.get(key) ?? { q, count: 0, from: new Set() };
  entry.count += 1;
  entry.from.add(q.from);
  byShape.set(key, entry);
}

const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(replSet.getUri());
await ensureIndexes();
const rows = [];
for (const { q, count, from } of byShape.values()) {
  try {
    rows.push({ q, count, from: [...from], ...summarize(await explainQuery(q)) });
  } catch (err) {
    rows.push({ q, count, from: [...from], error: err.message });
  }
}
await mongoose.disconnect();
await replSet.stop();

const show = (r) =>
  `${r.count.toString().padStart(6)}  ${r.q.collection}.${r.q.kind}  ${JSON.stringify(r.q.filter ?? r.q.pipeline).slice(0, 160)}` +
  (r.q.sort ? `  sort ${JSON.stringify(r.q.sort)}` : "") +
  `\n        -> ${r.error ?? [...new Set(r.stages)].join(" > ")}\n        at ${r.from.join(", ")}`;
const collscans = rows.filter((r) => r.collscan);
const sorts = rows.filter((r) => !r.collscan && r.blockingSort);
console.log(`${lines.length} queries recorded, ${rows.length} distinct shapes`);
console.log(`\nCOLLECTION SCANS (${collscans.length}):\n${collscans.map(show).join("\n")}`);
console.log(`\nIN-MEMORY SORTS (${sorts.length}):\n${sorts.map(show).join("\n")}`);
const errors = rows.filter((r) => r.error);
if (errors.length) console.log(`\nNOT PLANNED (${errors.length}):\n${errors.map(show).join("\n")}`);
