import mongoose from "mongoose";
import { User } from "../modules/auth/user.model.js";

/**
 * Keeps the demo accounts (and their password, which is published in the README) out of
 * production. Three safeguards, each enough on its own:
 *  1. the demo seed refuses to run against a production database;
 *  2. the API refuses to start in production while any demo account exists;
 *  3. in production, sign-up, login and refresh refuse demo emails.
 * The seed does not trust NODE_ENV alone (it may be missing or wrong): a database the API has ever
 * started on in production carries a marker the seed refuses, and a database that is not on this
 * machine needs an explicit opt-in.
 */

export const DEMO_EMAIL_DOMAIN = "demo.test";
/** The password printed in the README for the demo accounts. Never acceptable for a real account. */
export const PUBLIC_DEMO_PASSWORD = "demo-password-123";

/** Unicode-normalized, trimmed, lower case: how emails are compared everywhere here. */
export const normalizeEmail = (email) =>
  String(email ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();

/** True for x@demo.test and x@anything.demo.test, in any letter case (and with a trailing dot). */
export function isDemoEmail(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf("@");
  if (at < 0) return false;
  const domain = e.slice(at + 1).replace(/\.$/, "");
  return domain === DEMO_EMAIL_DOMAIN || domain.endsWith(`.${DEMO_EMAIL_DOMAIN}`);
}
/** The same rule as a database query (case-insensitive). */
export const DEMO_EMAIL_PATTERN = /@(?:[^@]+\.)?demo\.test\.?$/i;

// ---- The production marker ---------------------------------------------------------------------

const markerSchema = new mongoose.Schema(
  { _id: { type: String }, firstStartedAt: Date, lastStartedAt: Date },
  { timestamps: true, collection: "deploymentMarkers" },
);
export const DeploymentMarker = mongoose.model("DeploymentMarker", markerSchema);
const PRODUCTION = "production";

/** Written by the API at every production start: "this database is production". */
export async function markProductionDatabase(now = new Date()) {
  await DeploymentMarker.updateOne(
    { _id: PRODUCTION },
    { $setOnInsert: { firstStartedAt: now }, $set: { lastStartedAt: now } },
    { upsert: true },
  );
}
export const isProductionDatabase = async () =>
  Boolean(await DeploymentMarker.exists({ _id: PRODUCTION }));

// ---- Safeguard 1: the demo seed ---------------------------------------------------------------

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "mongo", "mongodb"]);
/** This machine, or the Docker Compose database service. */
export const isLocalHost = (host) => LOCAL_HOSTS.has(String(host ?? "").toLowerCase());

/** Why the demo seed must not run here, or null. Pure, so every rule is unit-tested. */
export function demoSeedProblem({ nodeEnv, productionMarker, hosts, allowRemote }) {
  if (nodeEnv === "production") return "NODE_ENV is production";
  if (productionMarker)
    return "this database has run in production (it carries the production marker)";
  const remote = hosts.filter((h) => !isLocalHost(h));
  if (!hosts.length) return "the database host could not be determined";
  if (remote.length && !allowRemote) {
    return (
      `the database is not on this machine (${remote.join(", ")}). If it is definitely not ` +
      "production, set ALLOW_DEMO_SEED_REMOTE=yes for this one run"
    );
  }
  return null;
}

export class DemoSeedRefused extends Error {}

/** The hosts the current Mongoose connection talks to (after SRV resolution). */
function connectedHosts() {
  const fromOptions = mongoose.connection.client?.options?.hosts?.map(
    (h) => h.host ?? h.socketPath,
  );
  const hosts = (fromOptions?.length ? fromOptions : [mongoose.connection.host]).filter(Boolean);
  return [...new Set(hosts)];
}

/** Called by the demo seed before it writes anything. */
export async function assertDemoSeedAllowed(source = process.env) {
  const problem = demoSeedProblem({
    nodeEnv: source.NODE_ENV,
    productionMarker: await isProductionDatabase(),
    hosts: connectedHosts(),
    allowRemote: source.ALLOW_DEMO_SEED_REMOTE === "yes",
  });
  if (problem) throw new DemoSeedRefused(`Refusing to seed demo accounts: ${problem}.`);
}

// ---- Safeguard 2: production start ---------------------------------------------------------------

export class DemoAccountsInProduction extends Error {}

/**
 * At every production start: mark the database as production (so the seed refuses it from now on,
 * whatever NODE_ENV says), then refuse to start while any demo account exists.
 */
export async function productionStartupChecks() {
  await markProductionDatabase();
  const demo = await User.find({ email: DEMO_EMAIL_PATTERN }, { email: 1 }).limit(10).lean();
  if (demo.length) {
    throw new DemoAccountsInProduction(
      `Refusing to start: demo accounts exist in this production database (${demo
        .map((u) => u.email)
        .join(", ")}). Remove them first, for example in mongosh: ` +
        "db.users.deleteMany({ email: /@(?:[^@]+\\.)?demo\\.test\\.?$/i })",
    );
  }
}

// ---- Provisioning real accounts (create-user) ------------------------------------------------------

/** Why an account with elevated access must not be created like this, or null. */
export function newAccountProblem({ email, password, role, production }) {
  if (production && isDemoEmail(email)) return "demo addresses cannot be used in production";
  if (role !== "buyer") {
    if (password === PUBLIC_DEMO_PASSWORD) return "that is the public demo password";
    if (String(password).length < 12)
      return `a ${role} account needs a password of 12 characters or more`;
  }
  return null;
}
