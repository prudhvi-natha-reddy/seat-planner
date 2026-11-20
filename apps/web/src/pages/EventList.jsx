import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useEvents } from "../api/hooks.js";
import { Skeleton, ErrorBox, Empty, Perforation } from "../components/ui.jsx";
import { PosterArt } from "../components/PosterArt.jsx";
import { IconArrowLeft, IconArrowRight, IconClose, IconSearch } from "../components/icons.jsx";
import { dateParts } from "../lib/dates.js";

const TICKER = [
  "Now on sale",
  "Pick your exact seat",
  "Held for 5 minutes",
  "Zero double bookings",
  "Live seat map",
];

/** Decorative scrolling strip. Static when the user prefers reduced motion. */
function Ticker() {
  const items = [...TICKER, ...TICKER];
  return (
    <div
      className="relative left-1/2 my-8 w-screen -translate-x-1/2 -rotate-1 border-y-2 border-ink bg-ink py-2.5 text-paper"
      aria-hidden="true"
    >
      <div className="flex w-max animate-marquee gap-8 font-mono text-sm font-semibold tracking-[0.18em] uppercase">
        {items.map((t, i) => (
          <span key={i} className="flex items-center gap-8">
            {t}
            <span className="text-mustard">✶</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function EventCard({ event, index }) {
  const d = dateParts(event.startsAt);
  return (
    <li className="animate-rise" style={{ animationDelay: `${Math.min(index, 8) * 70}ms` }}>
      <Link
        to={`/events/${event._id}`}
        className="group card block shadow-print transition-[transform,box-shadow] duration-200 hover:-translate-y-1 hover:shadow-print-lg focus-visible:-translate-y-1"
      >
        <div className="overflow-hidden rounded-t-[14px] border-b-2 border-ink">
          <PosterArt
            title={event.title}
            className="block aspect-[16/10] w-full transition-transform duration-500 group-hover:scale-[1.04]"
          />
        </div>
        <div className="px-5 pt-4 pb-5">
          <h3 className="text-xl leading-tight font-bold">{event.title}</h3>
          <p className="mt-1 text-sm text-ink-soft">{event.venue}</p>
        </div>
        <Perforation />
        <div className="flex items-center justify-between gap-3 px-5 py-4">
          <div className="flex items-baseline gap-2 font-mono">
            <span className="text-3xl leading-none font-bold">{d.day}</span>
            <span className="text-sm leading-tight font-semibold">
              {d.month}
              <span className="block text-ink-muted">
                {d.weekday} · {d.time}
              </span>
            </span>
          </div>
          <span className="flex items-center gap-1.5 text-sm font-bold">
            Pick seats
            <IconArrowRight
              size={18}
              className="transition-transform duration-200 group-hover:translate-x-1"
            />
          </span>
        </div>
      </Link>
    </li>
  );
}

export function EventList() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [draft, setDraft] = useState(q);
  const { data, isPending, isFetching, error } = useEvents(q, page);

  // Live search: update the URL (and so the query) 300 ms after the last keystroke.
  useEffect(() => {
    if (draft.trim() === q) return undefined;
    const t = setTimeout(
      () => setParams(draft.trim() ? { q: draft.trim() } : {}, { replace: true }),
      300,
    );
    return () => clearTimeout(t);
  }, [draft, q, setParams]);

  const goTo = (p) => setParams({ ...(q ? { q } : {}), page: String(p) });

  return (
    <div>
      <section className="grid items-end gap-8 pt-2 md:grid-cols-[1.4fr_1fr]">
        <div>
          <p className="label-caps">Box office · open now</p>
          <h1 className="headline mt-3 text-[3.6rem] sm:text-8xl lg:text-[8.5rem]">
            Good seats
            <br />
            <span className="relative inline-block text-tomato">
              go fast.
              <svg
                className="absolute -bottom-2 left-0 h-3 w-full text-ink"
                viewBox="0 0 300 12"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  d="M2 8 Q 40 2 80 7 T 160 6 T 240 7 T 298 5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          </h1>
        </div>
        <div className="space-y-4 md:pb-3">
          <p className="max-w-md text-lg text-ink-soft">
            Choose the exact seat you want. We hold it for five minutes while you check out, and
            nobody else can take it.
          </p>
          <form role="search" onSubmit={(e) => e.preventDefault()} className="relative">
            <label htmlFor="event-search" className="sr-only">
              Search shows or venues
            </label>
            <IconSearch className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-ink-muted" />
            <input
              id="event-search"
              type="search"
              className="input pr-12 pl-12 shadow-print-sm"
              placeholder="Search shows or venues"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoComplete="off"
            />
            {draft && (
              <button
                type="button"
                className="btn btn-ghost btn-icon absolute top-1/2 right-1 -translate-y-1/2"
                aria-label="Clear search"
                onClick={() => setDraft("")}
              >
                <IconClose size={18} />
              </button>
            )}
          </form>
        </div>
      </section>

      <Ticker />

      <section aria-labelledby="shows-heading" aria-busy={isFetching}>
        <div className="mb-5 flex items-end justify-between gap-4">
          <h2 id="shows-heading" className="headline text-4xl sm:text-5xl">
            {q ? <>Results for “{q}”</> : "On sale now"}
          </h2>
          {data && (
            <span className="label-caps pb-1">
              {data.total} show{data.total === 1 ? "" : "s"}
            </span>
          )}
        </div>

        {error && <ErrorBox error={error} />}
        {isPending && (
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" aria-label="Loading shows">
            {[0, 1, 2].map((i) => (
              <li key={i}>
                <Skeleton className="h-[22rem]" />
              </li>
            ))}
          </ul>
        )}
        {data && data.items.length === 0 && (
          <Empty
            title={q ? "No shows match" : "Nothing on sale yet"}
            action={
              q && (
                <button className="btn btn-secondary" onClick={() => setDraft("")}>
                  Clear search
                </button>
              )
            }
          >
            {q ? `Nothing matches “${q}”. Try a venue name or a shorter word.` : "Check back soon."}
          </Empty>
        )}
        {data && data.items.length > 0 && (
          <ul
            className={`grid gap-6 transition-opacity sm:grid-cols-2 lg:grid-cols-3 ${isFetching ? "opacity-60" : ""}`}
          >
            {data.items.map((e, i) => (
              <EventCard key={e._id} event={e} index={i} />
            ))}
          </ul>
        )}

        {data && data.totalPages > 1 && (
          <nav className="mt-10 flex items-center justify-center gap-4" aria-label="Pagination">
            <button
              className="btn btn-secondary btn-sm"
              disabled={page <= 1}
              onClick={() => goTo(page - 1)}
            >
              <IconArrowLeft size={18} /> Prev
            </button>
            <span className="font-mono text-sm font-semibold">
              {page} / {data.totalPages}
            </span>
            <button
              className="btn btn-secondary btn-sm"
              disabled={page >= data.totalPages}
              onClick={() => goTo(page + 1)}
            >
              Next <IconArrowRight size={18} />
            </button>
          </nav>
        )}
      </section>
    </div>
  );
}
