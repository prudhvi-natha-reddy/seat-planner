// Upgrade U1: the migrate-roles command, run as a separate process exactly as an operator runs it,
// against a database shaped like one from before U1. The dry run must change nothing at all (no
// index builds, no new collections, no dropped indexes): it is run against real databases before
// anyone decides to migrate.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

const { MongoClient, ObjectId } = mongoose.mongo;

let replSet;
let client;
let uri;
beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  client = await MongoClient.connect(replSet.getUri());
});
afterAll(async () => {
  await client.close();
  await replSet.stop();
});
afterEach(async () => {
  await client.db(dbName).dropDatabase();
});

let dbName;
/** A fresh database shaped like a pre-U1 one: legacy roles, an old index, no rolemigrations. */
async function preU1Database() {
  dbName = `preu1_${new ObjectId()}`;
  uri = replSet.getUri(dbName);
  const db = client.db(dbName);
  await db.collection("users").insertMany([
    { email: "b@example.com", name: "B", role: "buyer", passwordHash: "x" },
    { email: "s@example.com", name: "S", role: "staff", passwordHash: "x" },
    { email: "o@example.com", name: "O", role: "organizer", passwordHash: "x" },
  ]);
  // An index the API's start-up sync drops (SUPERSEDED_INDEXES): the dry run must leave it.
  await db.collection("events").createIndex({ status: 1, startsAt: 1 });
  return db;
}

/** Every collection with its indexes and documents. */
async function snapshot(db) {
  const out = {};
  const names = (await db.listCollections().toArray()).map((c) => c.name).sort();
  for (const name of names) {
    out[name] = {
      indexes: (await db.collection(name).indexes()).map((i) => i.name).sort(),
      docs: await db.collection(name).find().sort({ _id: 1 }).toArray(),
    };
  }
  return out;
}

const API_DIR = fileURLToPath(new URL("..", import.meta.url));
/** `node src/scripts/migrate-roles.js <args>` with MONGO_URI set, as docs/migrations.md says. */
const run = (args) =>
  promisify(execFile)(process.execPath, ["src/scripts/migrate-roles.js", ...args], {
    cwd: API_DIR,
    env: { ...process.env, MONGO_URI: uri },
  });

describe("migrate-roles command", () => {
  it("--dry-run reports and changes nothing: no index, collection or document", async () => {
    const db = await preU1Database();
    const before = await snapshot(db);
    const { stdout } = await run(["--dry-run"]);
    expect(stdout).toMatch(/"willChange": \{\s*"buyer": 1,\s*"staff": 1\s*\}/);
    expect(stdout).toMatch(/Dry run: nothing was changed/);
    expect(await snapshot(db)).toEqual(before);
    expect(Object.keys(before)).toEqual(["events", "users"]);
    // No arguments is a dry run too.
    await run([]);
    expect(await snapshot(db)).toEqual(before);
  });

  it("--apply migrates, writing only users and rolemigrations", async () => {
    const db = await preU1Database();
    const before = await snapshot(db);
    await run(["--apply"]);
    const roles = (await db.collection("users").find().sort({ email: 1 }).toArray()).map(
      (u) => u.role,
    );
    expect(roles).toEqual(["user", "organizer", "user"]);
    expect(await db.collection("rolemigrations").countDocuments()).toBe(2);
    // Indexes are the API's job when it starts: the migration builds and drops none.
    const after = await snapshot(db);
    expect(Object.keys(after)).toEqual(["events", "rolemigrations", "users"]);
    expect(after.events).toEqual(before.events);
    expect(after.users.indexes).toEqual(before.users.indexes);
    // Running it again changes nothing.
    await run(["--apply"]);
    expect(await snapshot(db)).toEqual(after);
  });

  it("refuses unknown arguments without connecting", async () => {
    const db = await preU1Database();
    const before = await snapshot(db);
    const err = await run(["--aply"]).catch((e) => e);
    expect(err.code).toBe(1);
    expect(err.stderr).toMatch(/Usage: migrate-roles/);
    expect(await snapshot(db)).toEqual(before);
  });
});
