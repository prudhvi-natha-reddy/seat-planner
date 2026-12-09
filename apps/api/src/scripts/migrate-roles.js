// Upgrade U1 role migration: buyer and staff become user (docs/migrations.md).
// Usage: node --env-file-if-exists=../../.env src/scripts/migrate-roles.js [--dry-run | --apply | --rollback]
// The default is --dry-run, which only reads. Stop the API and back up the database first:
//   mongodump --uri "$MONGO_URI" --out backup-before-u1
// Never run by the app itself.
import { fileURLToPath } from "node:url";
import { loadMongoUri } from "../lib/env.js";
import { connectDb, disconnectDb } from "../lib/db.js";
import {
  planRoleMigration,
  applyRoleMigration,
  rollbackRoleMigration,
} from "../modules/auth/roleMigration.js";

const MODES = { "--dry-run": "dry-run", "--apply": "apply", "--rollback": "rollback" };

/** @param {string[]} args @returns {"dry-run" | "apply" | "rollback" | null} */
export function parseMode(args) {
  if (args.length === 0) return "dry-run";
  if (args.length === 1 && MODES[args[0]]) return MODES[args[0]];
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = parseMode(process.argv.slice(2));
  if (!mode) {
    console.error("Usage: migrate-roles [--dry-run | --apply | --rollback]");
    process.exit(1);
  }
  await connectDb(loadMongoUri());
  try {
    const before = await planRoleMigration();
    console.log(`Before (${mode}):`, JSON.stringify(before, null, 2));
    if (mode === "apply") {
      console.log("Applied:", JSON.stringify(await applyRoleMigration(), null, 2));
      console.log("After:", JSON.stringify(await planRoleMigration(), null, 2));
    } else if (mode === "rollback") {
      console.log("Rolled back:", JSON.stringify(await rollbackRoleMigration(), null, 2));
      console.log("After:", JSON.stringify(await planRoleMigration(), null, 2));
    } else {
      console.log("Dry run: nothing was changed. Run with --apply to migrate.");
    }
  } finally {
    await disconnectDb();
  }
}
