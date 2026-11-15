import Redis from "ioredis";

/** maxRetriesPerRequest: null is only needed by BullMQ (Phase 4); the API keeps the default. */
export function createRedis(url) {
  return new Redis(url, { lazyConnect: true });
}
