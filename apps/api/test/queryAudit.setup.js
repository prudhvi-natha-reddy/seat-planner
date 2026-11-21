// Opt-in (vitest.audit.config.js): while the whole test suite runs, write every query Mongoose
// sends to QUERY_AUDIT_FILE, one line each. test/queryAudit.run.js then asks MongoDB to plan them.
import { appendFileSync } from "node:fs";
import mongoose from "mongoose";
import { toPlannable, serialize, issuedFrom } from "./queryPlans.js";

const file = process.env.QUERY_AUDIT_FILE;
if (file) {
  mongoose.set("debug", (collection, method, ...args) => {
    const q = toPlannable(collection, method, args);
    if (!q) return;
    const from = issuedFrom(); // null: a test's own query (cleanup, assertions), not the app's
    if (!from) return;
    try {
      appendFileSync(file, `${serialize({ ...q, from })}\n`);
    } catch {
      /* a value EJSON cannot write: skipped */
    }
  });
}
