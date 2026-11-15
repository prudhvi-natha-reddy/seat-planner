import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useEvents } from "../api/hooks.js";
import { Skeleton, ErrorBox, Empty } from "../components/ui.jsx";

export function EventList() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const page = Number(params.get("page") ?? 1);
  const [draft, setDraft] = useState(q);
  const { data, isPending, error } = useEvents(q, page);

  return (
    <div>
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ q: draft, page: "1" });
        }}
      >
        <input
          className="input flex-1"
          placeholder="Search events or venues"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Search"
        />
        <button className="btn">Search</button>
      </form>
      {error && <ErrorBox error={error} />}
      {isPending && (
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      )}
      {data && data.items.length === 0 && <Empty>No events found{q ? ` for “${q}”` : ""}.</Empty>}
      {data && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {data.items.map((e) => (
            <li key={e._id}>
              <Link
                to={`/events/${e._id}`}
                className="block rounded-lg border border-gray-200 bg-white p-4 hover:border-blue-400"
              >
                <h2 className="font-semibold">{e.title}</h2>
                <p className="text-sm text-gray-600">
                  {e.venue} · {new Date(e.startsAt).toLocaleString()}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data && data.totalPages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <button
            className="btn-sm"
            disabled={page <= 1}
            onClick={() => setParams({ q, page: String(page - 1) })}
          >
            Previous
          </button>
          <span>
            Page {page} of {data.totalPages}
          </span>
          <button
            className="btn-sm"
            disabled={page >= data.totalPages}
            onClick={() => setParams({ q, page: String(page + 1) })}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
