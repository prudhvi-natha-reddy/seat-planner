import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMyAssignments } from "../../api/organizer.js";
import { useScan, useScanHistory } from "../../api/scan.js";
import { QrScanner } from "../../components/QrScanner.jsx";
import { Empty, ErrorBox, Field, Notice, Skeleton } from "../../components/ui.jsx";
import { createRepeatFilter, scanView } from "../../lib/scan.js";

const TONE = {
  go: "bg-moss text-paper",
  stop: "bg-tomato text-paper",
  wrong: "bg-mustard text-ink",
};

function Verdict({ answer, error }) {
  if (!answer && !error) {
    return (
      <div className="rounded-2xl border-2 border-dashed border-ink/40 p-6 text-center text-ink-soft">
        Point the camera at a ticket&apos;s QR code.
      </div>
    );
  }
  const view = error
    ? { tone: "wrong", headline: "Could not check", detail: error.message }
    : scanView(answer);
  return (
    // aria-live: the verdict is read out, so staff can keep their eyes on the queue.
    <div
      role="status"
      aria-live="assertive"
      className={`animate-pop rounded-2xl border-2 border-ink p-6 text-center shadow-print ${TONE[view.tone]}`}
    >
      <p className="headline text-5xl">{view.headline}</p>
      {view.detail && <p className="mt-2 text-lg font-semibold">{view.detail}</p>}
    </div>
  );
}

export function ScannerPage() {
  const { id: eventId } = useParams();
  const assignments = useMyAssignments();
  const scan = useScan(eventId);
  const history = useScanHistory(eventId);
  const [manual, setManual] = useState("");
  const [cameraProblem, setCameraProblem] = useState(null);
  const repeat = useMemo(() => createRepeatFilter(), []);
  const busy = useRef(false);

  const check = useCallback(
    (text, { fromCamera }) => {
      const payload = text.trim();
      if (!payload || busy.current) return;
      if (fromCamera && !repeat(payload)) return;
      busy.current = true;
      scan.mutate(payload, {
        onSuccess: (answer) => navigator.vibrate?.(answer.result === "VALID" ? 80 : [60, 60, 60]),
        onSettled: () => (busy.current = false),
      });
    },
    [repeat, scan],
  );

  if (assignments.isPending) return <Skeleton className="h-96" />;
  if (assignments.error) return <ErrorBox error={assignments.error} />;
  const event = assignments.data.events.find((e) => e._id === eventId);
  if (!event) {
    return (
      <Empty
        title="Not your gate"
        action={
          <Link to="/staff" className="btn btn-secondary">
            Your gates
          </Link>
        }
      >
        You are not on this event&apos;s staff list.
      </Empty>
    );
  }

  return (
    <div className="mx-auto max-w-lg">
      <Link to="/staff" className="text-sm font-bold underline">
        ← Your gates
      </Link>
      <p className="label-caps mt-4">Scanning</p>
      <h1 className="headline mt-1 text-4xl sm:text-5xl">{event.title}</h1>

      <div className="mt-5 space-y-4">
        <Verdict answer={scan.data} error={scan.error} />
        {cameraProblem ? (
          <Notice tone="warning" title="Camera unavailable">
            {cameraProblem}
          </Notice>
        ) : (
          <QrScanner
            onCode={(text) => check(text, { fromCamera: true })}
            onUnavailable={setCameraProblem}
          />
        )}

        <form
          className="card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            check(manual, { fromCamera: false });
            setManual("");
          }}
        >
          <Field
            id="manual-code"
            label="Type or paste a code"
            hint="If the camera here will not start, read the QR code with any QR reader app and paste the text it shows."
          >
            <div className="flex gap-2">
              <input
                id="manual-code"
                className="input font-mono"
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={200}
              />
              <button className="btn btn-primary" disabled={!manual.trim() || scan.isPending}>
                {scan.isPending ? "Checking…" : "Check"}
              </button>
            </div>
          </Field>
        </form>

        <section>
          <h2 className="text-lg font-bold">Your recent scans</h2>
          {history.isPending && <Skeleton className="mt-2 h-24" />}
          {history.data?.scans.length === 0 && (
            <p className="mt-2 text-sm text-ink-soft">None yet.</p>
          )}
          <ul className="mt-2 divide-y-2 divide-ink/10">
            {history.data?.scans.map((s) => {
              const view = scanView({
                result: s.result,
                reason: s.reason,
                ticket: s.seat ? s : null,
              });
              return (
                <li key={s._id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                  <span>
                    <span className="font-bold">{view.headline}</span>
                    {s.seat && (
                      <span className="text-ink-soft">
                        {" "}
                        · Row {s.seat.rowLabel} · Seat {s.seat.seatNumber}
                      </span>
                    )}
                  </span>
                  <time
                    className="shrink-0 font-mono text-xs text-ink-muted"
                    dateTime={s.scannedAt}
                  >
                    {new Date(s.scannedAt).toLocaleTimeString("en-IN", {
                      timeZone: "Asia/Kolkata",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
