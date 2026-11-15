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
