import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  APPLICATION_STATUSES,
  AUDIT_ACTIONS,
  EVENT_STATUSES,
  ORDER_STATUSES,
  REFUND_STATUSES,
  ROLES,
} from "@ticketing/shared";
import {
  useAdminList,
  useAdminStats,
  useChangeRole,
  useDecideApplication,
} from "../../api/admin.js";
import { useMe } from "../../api/hooks.js";
import { ReasonAction } from "../../components/ReasonAction.jsx";
import { Empty, ErrorBox, Notice, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { formatCents } from "../../lib/money.js";
import {
  ACTION_LABELS,
  REFUND_STATE_LABELS,
  describeAudit,
  pagerText,
  roleChangeWarning,
  salesLine,
} from "../../lib/admin.js";

const TABS = [
  ["overview", "Overview"],
  ["applications", "Applications"],
  ["users", "Users"],
  ["events", "Events"],
  ["orders", "Orders"],
  ["audit", "Audit log"],
];
const when = (d) =>
  new Date(d).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Search box + one filter select, all kept in the URL (back button and shared links work). */
function Filters({ params, set, placeholder, filter }) {
  const [q, setQ] = useState(params.get("q") ?? "");
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        set({ q, page: "" });
      }}
    >
      <label className="min-w-56 flex-1">
        <span className="mb-1 block text-sm font-bold">Search</span>
        <input
          className="input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
        />
      </label>
      {filter && (
        <label>
          <span className="mb-1 block text-sm font-bold">{filter.label}</span>
          <select
            className="input"
            value={params.get(filter.name) ?? ""}
            onChange={(e) => set({ [filter.name]: e.target.value, page: "" })}
          >
            <option value={filter.allValue ?? ""}>All</option>
            {filter.options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="btn btn-secondary">Search</button>
    </form>
  );
}

function Pager({ data, set }) {
  if (!data || data.total === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
      <span className="font-mono text-ink-muted">{pagerText(data)}</span>
      <span className="flex gap-2">
        <button
          className="btn btn-ghost btn-sm"
          disabled={data.page <= 1}
          onClick={() => set({ page: data.page - 1 })}
        >
          ← Previous
        </button>
        <button
          className="btn btn-ghost btn-sm"
          disabled={data.page >= data.pages}
          onClick={() => set({ page: data.page + 1 })}
        >
          Next →
        </button>
      </span>
    </div>
  );
}

/** Loading / error / empty around a list. */
function ListState({ query, empty, children }) {
  if (query.isPending) return <Skeleton className="mt-4 h-48" />;
  if (query.error)
    return (
      <div className="mt-4">
        <ErrorBox error={query.error} />
      </div>
    );
  if (!query.data.items.length)
    return (
      <div className="mt-4">
        <Empty title="Nothing here">{empty}</Empty>
      </div>
    );
  return <div className={`mt-4 ${query.isFetching ? "opacity-60" : ""}`}>{children}</div>;
}

function Overview() {
  const { data, isPending, error } = useAdminStats();
  if (isPending) return <Skeleton className="h-48" />;
  if (error) return <ErrorBox error={error} />;
  const s = data.stats;
  const tiles = [
    ["Revenue kept", formatCents(s.revenueCents), "Paid orders, refunds excluded"],
    ["Live tickets", s.liveTickets.toLocaleString("en-IN"), ""],
    [
      "Pending applications",
      s.pendingApplications,
      s.pendingApplications ? "Waiting for review" : "",
    ],
    ["Failed refunds", s.failedRefunds, s.failedRefunds ? "Need a human: see Orders" : ""],
  ];
  const line = (obj) =>
    Object.entries(obj)
      .map(([k, n]) => `${k.toLowerCase()} ${n}`)
      .join(" · ") || "none";
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {tiles.map(([label, value, note]) => (
          <div key={label} className="card p-4">
            <p className="label-caps">{label}</p>
            <p className="mt-1 font-mono text-3xl font-bold">{value}</p>
            {note && <p className="mt-1 text-xs text-ink-muted">{note}</p>}
          </div>
        ))}
      </div>
      <div className="card space-y-1 p-4 text-sm">
        <p>
          <b>Accounts:</b> {line(s.usersByRole)}
        </p>
        <p>
          <b>Events:</b> {line(s.eventsByStatus)}
        </p>
        <p>
          <b>Orders:</b> {line(s.ordersByStatus)}
        </p>
      </div>
    </div>
  );
}

function Applications({ params, set }) {
  // Pending first by default; "all" is an explicit choice (an empty value would mean the default).
  const statusParam = params.get("status") ?? "PENDING";
  const query = useAdminList("applications", {
    q: params.get("q"),
    status: statusParam === "all" ? undefined : statusParam,
    page: params.get("page"),
  });
  const decide = useDecideApplication();
  return (
    <>
      <Filters
        params={new URLSearchParams({ ...Object.fromEntries(params), status: statusParam })}
        set={set}
        placeholder="Organization, name or email"
        filter={{
          name: "status",
          label: "Status",
          allValue: "all",
          options: APPLICATION_STATUSES.map((s) => [s, s.toLowerCase()]),
        }}
      />
      <ListState query={query} empty="No applications match.">
        <ul className="space-y-3">
          {query.data?.items.map((a) => (
            <li key={a._id} className="card space-y-2 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-lg font-bold">{a.organization}</p>
                <span className="font-mono text-xs text-ink-muted">
                  {a.status} · {when(a.createdAt)}
                </span>
              </div>
              <p className="text-sm text-ink-soft">
                {a.applicant
                  ? `${a.applicant.name} · ${a.applicant.email} · now ${a.applicant.role}`
                  : "Deleted account"}
              </p>
              <p className="text-sm whitespace-pre-line">{a.message}</p>
              {a.decisionReason && (
                <p className="text-sm text-ink-muted">Decision: {a.decisionReason}</p>
              )}
              {a.status === "PENDING" && (
                <div className="flex flex-wrap gap-2">
                  <ReasonAction
                    label="Approve"
                    tone="primary"
                    onSubmit={(reason) => decide.mutateAsync({ id: a._id, approve: true, reason })}
                  />
                  <ReasonAction
                    label="Reject"
                    onSubmit={(reason) => decide.mutateAsync({ id: a._id, approve: false, reason })}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      </ListState>
      <Pager data={query.data} set={set} />
    </>
  );
}

function RoleChanger({ user, isMe }) {
  const change = useChangeRole();
  const [role, setRole] = useState(user.role);
  if (isMe) return <span className="text-xs text-ink-muted">This is you</span>;
  return (
    <div className="flex flex-wrap items-start gap-2">
      <select
        className="input w-36"
        value={role}
        onChange={(e) => setRole(e.target.value)}
        aria-label={`New role for ${user.email}`}
      >
        {ROLES.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      {role !== user.role && (
        <ReasonAction
          label={`Make ${role}`}
          tone="primary"
          warning={roleChangeWarning(user.role, role)}
          onSubmit={(reason) => change.mutateAsync({ userId: user._id, role, reason })}
        />
      )}
    </div>
  );
}

function Users({ params, set }) {
  const { data: me } = useMe();
  const query = useAdminList("users", {
    q: params.get("q"),
    role: params.get("role"),
    page: params.get("page"),
  });
  return (
    <>
      <Notice tone="info">
        Gate staff are not a role: an organizer adds a `user` account to their event by email. A new
        role reaches the person&apos;s session within 15 minutes.
      </Notice>
      <div className="mt-4">
        <Filters
          params={params}
          set={set}
          placeholder="Email or name"
          filter={{ name: "role", label: "Role", options: ROLES.map((r) => [r, r]) }}
        />
      </div>
      <ListState query={query} empty="No accounts match.">
        <ul className="divide-y-2 divide-ink/10 rounded-xl border-2 border-ink bg-paper-light">
          {query.data?.items.map((u) => (
            <li key={u._id} className="flex flex-wrap items-start justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="font-bold">{u.name}</p>
                <p className="truncate text-sm text-ink-soft">{u.email}</p>
                <p className="font-mono text-xs text-ink-muted">
                  {u.role} · joined {when(u.createdAt)}
                </p>
              </div>
              <RoleChanger key={`${u._id}-${u.role}`} user={u} isMe={me?.id === u._id} />
            </li>
          ))}
        </ul>
      </ListState>
      <Pager data={query.data} set={set} />
    </>
  );
}

/** Upgrade U2 (D10): every event, read-only, latest date first, with organizer and paid sales. */
function Events({ params, set }) {
  const status = params.get("status") ?? "";
  const query = useAdminList("events", { status, page: params.get("page") });
  return (
    <>
      <p className="max-w-2xl text-sm text-ink-soft">
        Every event on the platform, latest date first. Read-only. Sales count paid orders only:
        refunded orders are left out.
      </p>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        <span className="font-bold">Status:</span>
        {["", ...EVENT_STATUSES].map((s) => (
          <button
            key={s || "all"}
            className={`chip ${status === s ? "bg-ink text-paper" : ""}`}
            aria-pressed={status === s}
            onClick={() => set({ status: s, page: "" })}
          >
            {s || "All"}
          </button>
        ))}
      </div>
      <ListState query={query} empty="No events match.">
        <ul className="divide-y-2 divide-ink/10 rounded-xl border-2 border-ink bg-paper-light">
          {query.data?.items.map((e) => (
            <li key={e._id} className="flex flex-wrap items-start justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  {e.status === "published" ? (
                    <Link to={`/events/${e._id}`} className="font-bold underline">
                      {e.title}
                    </Link>
                  ) : (
                    <span className="font-bold">{e.title}</span>
                  )}
                  <StatusBadge status={e.status} />
                </p>
                <p className="text-sm text-ink-soft">
                  {e.venue} · {when(e.startsAt)}
                </p>
                <p className="truncate text-sm text-ink-soft">
                  {e.organizer ? `${e.organizer.name} · ${e.organizer.email}` : "Deleted account"}
                </p>
              </div>
              <span className="text-right font-mono text-sm">{salesLine(e.sales)}</span>
            </li>
          ))}
        </ul>
      </ListState>
      <Pager data={query.data} set={set} />
    </>
  );
}

function Orders({ params, set }) {
  const query = useAdminList("orders", {
    q: params.get("q"),
    status: params.get("status"),
    refundStatus: params.get("refundStatus"),
    page: params.get("page"),
  });
  return (
    <>
      <Filters
        params={params}
        set={set}
        placeholder="Order id, buyer email or name, order_… or pay_…"
        filter={{
          name: "status",
          label: "Status",
          options: ORDER_STATUSES.map((s) => [s, s.toLowerCase()]),
        }}
      />
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        <span className="font-bold">Refund:</span>
        {["", ...REFUND_STATUSES].map((r) => (
          <button
            key={r || "any"}
            className={`chip ${(params.get("refundStatus") ?? "") === r ? "bg-ink text-paper" : ""}`}
            onClick={() => set({ refundStatus: r, page: "" })}
          >
            {r ? REFUND_STATE_LABELS[r] : "Any"}
          </button>
        ))}
      </div>
      <ListState query={query} empty="No orders match.">
        <ul className="divide-y-2 divide-ink/10 rounded-xl border-2 border-ink bg-paper-light">
          {query.data?.items.map((o) => (
            <li key={o._id}>
              <Link
                to={`/admin/orders/${o._id}`}
                className="flex flex-wrap items-baseline justify-between gap-2 p-3 hover:bg-mustard-light"
              >
                <span className="min-w-0">
                  <span className="font-mono text-sm font-bold">
                    #{o._id.slice(-6).toUpperCase()}
                  </span>{" "}
                  <span className="font-semibold">{o.event?.title ?? "Event"}</span>
                  <span className="block truncate text-sm text-ink-soft">
                    {o.buyer ? `${o.buyer.name} · ${o.buyer.email}` : "Deleted account"} · {o.seats}{" "}
                    seat{o.seats === 1 ? "" : "s"}
                  </span>
                </span>
                <span className="text-right font-mono text-sm">
                  {formatCents(o.totalCents)} · {o.status.toLowerCase()}
                  {o.refund && (
                    <span className="block text-xs">{REFUND_STATE_LABELS[o.refund.status]}</span>
                  )}
                  {o.extraRefunds?.map((s, i) => (
                    <span key={i} className="block text-xs">
                      Extra payment: {REFUND_STATE_LABELS[s]}
                    </span>
                  ))}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </ListState>
      <Pager data={query.data} set={set} />
    </>
  );
}

function Audit({ params, set }) {
  const query = useAdminList("audit", {
    action: params.get("action"),
    targetId: params.get("targetId"),
    from: params.get("from"),
    to: params.get("to"),
    page: params.get("page"),
  });
  return (
    <>
      <div className="flex flex-wrap items-end gap-3">
        <label>
          <span className="mb-1 block text-sm font-bold">Action</span>
          <select
            className="input"
            value={params.get("action") ?? ""}
            onChange={(e) => set({ action: e.target.value, page: "" })}
          >
            <option value="">All</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
        {["from", "to"].map((k) => (
          <label key={k}>
            <span className="mb-1 block text-sm font-bold">{k === "from" ? "From" : "To"}</span>
            <input
              type="date"
              className="input"
              value={params.get(k) ?? ""}
              // Whole IST days: from the start of "from" to the end of "to".
              onChange={(e) =>
                set({
                  [k]: e.target.value
                    ? `${e.target.value}T${k === "from" ? "00:00:00" : "23:59:59"}+05:30`
                    : "",
                  page: "",
                })
              }
            />
          </label>
        ))}
      </div>
      <ListState query={query} empty="No audit records match.">
        <ol className="space-y-2">
          {query.data?.items.map((a) => (
            <li key={a._id} className="card p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-bold">{ACTION_LABELS[a.action] ?? a.action}</span>
                <time className="font-mono text-xs text-ink-muted" dateTime={a.at}>
                  {when(a.at)}
                </time>
              </div>
              <p>{describeAudit(a)}</p>
              <p className="text-ink-soft">
                By {a.actor.name} ({a.actor.email}) · “{a.reason}”
                {a.targetType === "order" && (
                  <>
                    {" · "}
                    <Link to={`/admin/orders/${a.targetId}`} className="font-bold underline">
                      Open order
                    </Link>
                  </>
                )}
              </p>
            </li>
          ))}
        </ol>
      </ListState>
      <Pager data={query.data} set={set} />
    </>
  );
}

export function AdminPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([t]) => t === params.get("tab")) ? params.get("tab") : "overview";
  /** Merge changes into the URL; empty values are removed. */
  const set = (changes) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(changes)) {
        if (v === "" || v === undefined || v === null) next.delete(k);
        else next.set(k, String(v));
      }
      return next;
    });
  const Tab = {
    overview: Overview,
    applications: Applications,
    users: Users,
    events: Events,
    orders: Orders,
    audit: Audit,
  }[tab];
  return (
    <div>
      <p className="label-caps">Admin</p>
      <h1 className="headline mt-2 text-6xl">Support desk</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-soft">
        Every change here needs a written reason and is recorded in the audit log.
      </p>
      <nav className="mt-6 flex flex-wrap gap-2" aria-label="Admin sections">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            className="chip aria-[current=page]:bg-ink aria-[current=page]:text-paper"
            aria-current={id === tab ? "page" : undefined}
            onClick={() => setParams({ tab: id })}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="mt-6">
        <Tab key={tab} params={params} set={set} />
      </div>
    </div>
  );
}
