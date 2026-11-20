import { Link } from "react-router-dom";
import { useMyAssignments } from "../api/organizer.js";
import { Empty, ErrorBox, Notice, Skeleton, StatusBadge } from "../components/ui.jsx";
import { dateParts } from "../lib/dates.js";

export function StaffHome() {
  const { data, isPending, error } = useMyAssignments();
  return (
    <div>
      <p className="label-caps">Gate staff</p>
      <h1 className="headline mt-2 text-6xl sm:text-7xl">Your gates</h1>
      <p className="mt-3 max-w-xl text-ink-soft">
        The shows you can scan tickets for. An organizer adds you to their event&apos;s staff list.
      </p>
      <div className="mt-6">
        <Notice tone="info" title="Scanner coming soon">
          The ticket scanner arrives in a later phase. This list is where you will open it.
        </Notice>
      </div>
      <div className="mt-8">
        {error && <ErrorBox error={error} />}
        {isPending && <Skeleton className="h-40" />}
        {data && data.events.length === 0 && (
          <Empty title="No gates yet">
            When an organizer adds you to an event, it shows up here.
          </Empty>
        )}
        {data && data.events.length > 0 && (
          <ul className="space-y-4">
            {data.events.map((e, i) => {
              const d = dateParts(e.startsAt);
              return (
                <li
                  key={e._id}
                  className="card flex animate-rise items-stretch overflow-hidden shadow-print"
                  style={{ animationDelay: `${Math.min(i, 8) * 60}ms` }}
                >
                  <div className="grid w-24 shrink-0 place-items-center border-r-2 border-dashed border-ink bg-mustard py-4 text-center font-mono">
                    <span>
                      <span className="block text-3xl leading-none font-bold">{d.day}</span>
                      <span className="text-xs font-semibold">{d.month}</span>
                    </span>
                  </div>
                  <div className="min-w-0 flex-1 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg leading-tight font-bold">{e.title}</h2>
                      <StatusBadge status={e.status} />
                    </div>
                    <p className="mt-1 text-sm text-ink-soft">
                      {e.venue} · {d.weekday} {d.time}
                    </p>
                    {e.status === "published" && (
                      <Link
                        to={`/events/${e._id}`}
                        className="mt-2 inline-block text-sm font-bold underline"
                      >
                        View the seat map
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
