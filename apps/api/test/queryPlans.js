// Query-plan helpers: record the queries the app really runs, then ask MongoDB how it would run
// them. Shared by test/queryPlans.test.js and the audit tool (test/queryAudit.run.js).
//
// Deliberately NOT tied to one plan shape: MongoDB may answer with a FETCH over an IXSCAN, an
// EXPRESS_IXSCAN, an IDHACK, an SBE plan nested under `queryPlan`, an OR of index scans, a
// SORT_MERGE... The checks below walk the whole winning plan and only ask two questions: does any
// stage scan the collection, and does any stage sort in memory.
import mongoose from "mongoose";

const { EJSON } = mongoose.mongo.BSON;

/** Stages that read through an index (or the _id index). */
const INDEX_STAGES = new Set([
  "IXSCAN",
  "EXPRESS_IXSCAN",
  "IDHACK",
  "EXPRESS_IDHACK",
  "COUNT_SCAN",
  "DISTINCT_SCAN",
]);

/** Every `stage` (and every index read) in the winning plan(s) of an explain result, at any depth. */
export function planStages(explain) {
  return walkPlan(explain).stages;
}

function walkPlan(explain) {
  const stages = [];
  const indexNames = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "rejectedPlans") continue; // only the plan MongoDB chose matters
      if (key === "stage" && typeof value === "string") stages.push(value);
      else if (key === "indexName" && typeof value === "string") indexNames.push(value);
      else walk(value);
    }
  };
  walk(explain);
  return { stages, indexNames };
}

/**
 * @returns {{ stages: string[], indexNames: string[], indexed: boolean, collscan: boolean,
 *            blockingSort: boolean }}
 */
export function summarize(explain) {
  const { stages, indexNames } = walkPlan(explain);
  return {
    stages,
    indexNames: [...new Set(indexNames)],
    indexed: stages.some((s) => INDEX_STAGES.has(s)),
    collscan: stages.includes("COLLSCAN"),
    // A SORT stage sorts in memory (an index that already provides the order needs none).
    blockingSort: stages.includes("SORT"),
  };
}

const stripSession = (options) => {
  if (!options || typeof options !== "object") return {};
  const rest = { ...options };
  delete rest.session; // a ClientSession: not part of the query, and not serializable
  return rest;
};

/**
 * Turns one Mongoose debug call into the read part MongoDB would plan, or null for writes that
 * plan nothing (inserts, index builds). Updates and deletes are planned by their filter, exactly
 * like a find with the same filter and sort.
 */
export function toPlannable(collection, method, args) {
  const [first, second, third] = args;
  switch (method) {
    case "find":
    case "findOne":
      return { collection, kind: "find", filter: first ?? {}, ...pick(second) };
    case "countDocuments":
      return { collection, kind: "find", filter: first ?? {}, hint: stripSession(second).hint };
    case "distinct":
      return { collection, kind: "find", filter: second ?? {} };
    case "updateOne":
    case "updateMany":
    case "deleteOne":
    case "deleteMany":
    case "replaceOne":
      return { collection, kind: "find", filter: first ?? {} };
    case "findOneAndUpdate":
    case "findOneAndDelete":
    case "findOneAndReplace": {
      const options = method === "findOneAndDelete" ? second : third;
      return { collection, kind: "find", filter: first ?? {}, sort: stripSession(options).sort };
    }
    case "aggregate":
      return { collection, kind: "aggregate", pipeline: first ?? [] };
    default:
      return null; // insertOne, insertMany, createIndex, bulkWrite (inserts here), ...
  }
}

function pick(options) {
  const o = stripSession(options);
  return { sort: o.sort, limit: o.limit, hint: o.hint };
}

/** Value-free description of a query, so the same query with other ids is planned once. */
export function shapeOf(q) {
  const shape = (v) => {
    if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
    if (v instanceof Date) return "<date>";
    if (v && typeof v === "object" && v._bsontype) return `<${v._bsontype}>`;
    if (v instanceof RegExp) return "<regex>";
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, shape(v[k])]),
      );
    }
    return typeof v;
  };
  return JSON.stringify([
    q.collection,
    q.kind,
    shape(q.filter ?? q.pipeline),
    q.sort ? Object.keys(q.sort) : null,
  ]);
}

/**
 * Records every query Mongoose sends while `fn` runs.
 * @returns {Promise<object[]>} plannable queries, de-duplicated by shape
 */
export async function recordQueries(fn) {
  const seen = new Map();
  mongoose.set("debug", (collection, method, ...args) => {
    const q = toPlannable(collection, method, args);
    if (!q || seen.has(shapeOf(q))) return;
    const from = issuedFrom();
    if (from) seen.set(shapeOf(q), { ...deserialize(serialize(q)), from });
  });
  try {
    await fn();
  } finally {
    mongoose.set("debug", false);
  }
  return [...seen.values()];
}

/** Asks MongoDB for the plan of one recorded query (no documents are read or written). */
export async function explainQuery(q) {
  const coll = mongoose.connection.db.collection(q.collection);
  if (q.kind === "aggregate") return coll.aggregate(q.pipeline).explain("queryPlanner");
  let cursor = coll.find(q.filter);
  if (q.sort) cursor = cursor.sort(q.sort);
  if (q.limit) cursor = cursor.limit(q.limit);
  if (q.hint) cursor = cursor.hint(q.hint);
  return cursor.explain("queryPlanner");
}

export const serialize = (q) => EJSON.stringify(q, { relaxed: false });
// Relaxed on the way back: numbers become plain numbers (a cursor limit must be one); ObjectIds,
// dates and regexes keep their types.
export const deserialize = (line) => EJSON.parse(line, { relaxed: true });

/**
 * Where in the API's own code a query was issued ("src/modules/...:42"), or null when it came from
 * test code (cleanup, assertions). Read from the stack at the moment Mongoose sends it; async stack
 * traces include the awaiting caller.
 */
export function issuedFrom(stack = new Error().stack) {
  const frames = stack.split("\n").map((l) => l.replaceAll("\\", "/"));
  const src = frames.find((l) => /\/apps\/api\/src\//.test(l));
  const m = src?.match(/\/apps\/api\/(src\/[^:)]+:\d+)/);
  return m ? m[1] : null;
}
