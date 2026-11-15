import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { loadEnv } from "../src/lib/env.js";
import { createApp } from "../src/app.js";

export const env = loadEnv({
  NODE_ENV: "test",
  MONGO_URI: "unused",
  REDIS_URL: "unused",
  JWT_ACCESS_SECRET: "test-secret-test-secret-test-secret-123",
});

let replSet;

/** Replica set (not standalone) so transaction code in later phases behaves like production. */
export async function startDb() {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replSet.getUri());
}

export async function stopDb() {
  await mongoose.disconnect();
  await replSet.stop();
}

export async function clearDb() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

export const buildApp = (redis = { ping: async () => "PONG" }) => createApp({ env, redis });

/** Creates a user directly in the DB and returns an Authorization header for them. */
export async function userWithAuth(
  role,
  email = `${role}-${Math.random().toString(36).slice(2)}@example.com`,
) {
  const { User } = await import("../src/modules/auth/user.model.js");
  const jwt = (await import("jsonwebtoken")).default;
  const user = await User.create({ email, name: role, role, passwordHash: "unused" });
  const token = jwt.sign({ role }, env.JWT_ACCESS_SECRET, {
    subject: String(user._id),
    expiresIn: "10m",
  });
  return { user, headers: { Authorization: `Bearer ${token}` } };
}
