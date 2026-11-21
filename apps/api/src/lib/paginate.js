import mongoose from "mongoose";
import { AppError } from "./errors.js";

/** Escapes user text for use inside a RegExp (search boxes must not inject patterns). */
export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A route's :id must be an ObjectId; anything else is simply "not found". */
export function objectIdOr404(id, what = "Not found") {
  if (!mongoose.isValidObjectId(id) || !/^[a-f\d]{24}$/i.test(String(id))) {
    throw new AppError(404, "NOT_FOUND", what);
  }
  return id;
}

/**
 * One page of `Model.find(filter)`, plus the total for the pager. Page sizes are bounded by the
 * query schemas (MAX_PAGE_SIZE), so a request can never ask for the whole collection.
 */
export async function paginate(Model, filter, { page, limit, sort, projection }) {
  const [items, total] = await Promise.all([
    Model.find(filter, projection)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    // Unfiltered (the admin lists' first page): the collection's own document count, O(1), instead
    // of countDocuments({}), which reads the whole collection to count it.
    Object.keys(filter).length ? Model.countDocuments(filter) : Model.estimatedDocumentCount(),
  ]);
  return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}
