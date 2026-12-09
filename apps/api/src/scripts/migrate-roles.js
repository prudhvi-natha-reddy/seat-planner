// Upgrade U1 role migration: buyer and staff become user (docs/migrations.md).
// Usage: node --env-file-if-exists=../../.env src/scripts/migrate-roles.js [--dry-run | --apply | --rollback]
// The default is --dry-run, which only reads. Stop the API and back up the database first:
//   mongodump --uri "$MONGO_URI" --out backup-before-u1
// Never run by the app itself.
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { loadMongoUri } from "../lib/env.js";
import { disconnectDb } from "../lib/db.js";
import {
  RoleMigration,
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

/**
 * Connects, runs one mode, disconnects. Never the API's start-up index sync (`connectDb` builds
 * every index, creates missing collections and drops superseded indexes: that is the API's job
 * when it starts), and Mongoose's own automatic index building and collection creation are off.
 * So the dry run only reads, and `--apply` and `--rollback` write only `users` and
 * `rolemigrations` (created first, so the per-account transactions never create it).
 * @param {"dry-run" | "apply" | "rollback"} mode
 * @param {string} uri
 * @param {(...args: unknown[]) => void} [print]
 */
export async function runRoleMigrationCommand(mode, uri, print = console.log) {
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  if (mode !== "dry-run") await RoleMigration.createCollection();
  try {
    const before = await planRoleMigration();
    print(`Before (${mode}):`, JSON.stringify(before, null, 2));
    if (mode === "apply") {
      print("Applied:", JSON.stringify(await applyRoleMigration(), null, 2));
      print("After:", JSON.stringify(await planRoleMigration(), null, 2));
    } else if (mode === "rollback") {
      print("Rolled back:", JSON.stringify(await rollbackRoleMigration(), null, 2));
      print("After:", JSON.stringify(await planRoleMigration(), null, 2));
    } else {
      print("Dry run: nothing was changed. Run with --apply to migrate.");
    }
    return before;
  } finally {
    await disconnectDb();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = parseMode(process.argv.slice(2));
  if (!mode) {
    console.error("Usage: migrate-roles [--dry-run | --apply | --rollback]");
    process.exit(1);
  }
  await runRoleMigrationCommand(mode, loadMongoUri());
}
