import { useState } from "react";
import { Link } from "react-router-dom";
import { useMyTickets } from "../api/hooks.js";
import { groupByEvent, seatLabel } from "../lib/tickets.js";
import { dateParts } from "../lib/dates.js";
import { Empty, ErrorBox, Perforation, Skeleton } from "../components/ui.jsx";

/** The QR image comes from the API (owner-only, never cached), so it needs the session cookie. */
function QrCode({ ticket }) {
  const [failed, setFailed] = useState(false);
  const label = `QR code for ${seatLabel(ticket)}`;
  if (failed) {
    return (
      <p className="grid h-40 w-40 place-items-center rounded-lg border-2 border-dashed border-ink/40 p-3 text-center text-xs text-ink-muted">
        QR code did not load. Reload the page.
      </p>
    );
  }
  return (
    <img
      src={`/api/v1/tickets/${ticket._id}/qr`}
      alt={label}
      width={160}
      height={160}
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-40 w-40 rounded-lg border-2 border-ink bg-white p-1.5 [image-rendering:pixelated]"
    />
  );
}

function TicketStub({ ticket }) {
  const used = ticket.status === "USED";
  return (
    <li className={`flex flex-col items-center gap-3 p-4 ${used ? "opacity-60" : ""}`}>
      <QrCode ticket={ticket} />
      <div className="text-center">
        <p className="font-bold">{seatLabel(ticket)}</p>
        {ticket.section && (
          <p className="label-caps mt-1 inline-flex items-center gap-1.5">
            <span
              className="h-3 w-3 rounded-full border-2 border-ink"
              style={{ background: ticket.section.color }}
            />
            {ticket.section.name}
          </p>
        )}
        {ticket.status !== "VALID" && (
          <p className="label-caps mt-1 text-tomato">{used ? "Scanned" : ticket.status}</p>
        )}
      </div>
    </li>
  );
}

function EventTickets({ group, past }) {
  const ev = group.event;
  const d = ev ? dateParts(ev.startsAt) : null;
  return (
    <article className={`card overflow-visible shadow-print ${past ? "opacity-75" : ""}`}>
      <header className="flex items-start gap-4 p-5 sm:p-6">
        {d && (
          <div className="shrink-0 rounded-lg border-2 border-ink bg-mustard px-3 py-2 text-center font-mono leading-tight">
            <p className="text-xs font-bold">{d.month}</p>
            <p className="text-2xl font-extrabold">{d.day}</p>
          </div>
        )}
        <div className="min-w-0">
          <h2 className="text-xl leading-tight font-bold sm:text-2xl">
            {ev ? <Link to={`/events/${ev._id}`}>{ev.title}</Link> : "Event"}
          </h2>
          {ev && (
            <p className="mt-1 font-mono text-sm text-ink-soft">
              {ev.venue} · {d.weekday} {d.time}
            </p>
          )}
          <p className="label-caps mt-2">
            {group.tickets.length} ticket{group.tickets.length === 1 ? "" : "s"}
          </p>
        </div>
      </header>
      <Perforation />
      <ul className="grid grid-cols-1 gap-2 p-2 min-[420px]:grid-cols-2 md:grid-cols-3">
        {group.tickets.map((t) => (
          <TicketStub key={t._id} ticket={t} />
        ))}
      </ul>
    </article>
  );
}

export function MyTickets() {
  const { data: tickets, isPending, error } = useMyTickets();

  if (error) return <ErrorBox error={error} />;
  if (isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-1/2" />
        <Skeleton className="h-72" />
      </div>
    );
  }
  const { upcoming, past } = groupByEvent(tickets);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="headline text-5xl sm:text-7xl">My tickets</h1>
      <p className="mt-2 text-lg text-ink-soft">
        Show these at the gate. Each QR code lets one person in, once.
      </p>
      {tickets.length === 0 ? (
        <div className="mt-8">
          <Empty
            title="No tickets yet"
            action={
              <Link to="/" className="btn btn-primary">
                Find a show
              </Link>
            }
          >
            Pick seats, pay, and your tickets will appear here (and in your inbox).
          </Empty>
        </div>
      ) : (
        <div className="mt-8 space-y-8">
          {upcoming.map((g) => (
            <EventTickets key={g.event?._id ?? "unknown"} group={g} />
          ))}
          {past.length > 0 && (
            <>
              <h2 className="label-caps pt-4">Past shows</h2>
              {past.map((g) => (
                <EventTickets key={g.event?._id ?? "unknown"} group={g} past />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
