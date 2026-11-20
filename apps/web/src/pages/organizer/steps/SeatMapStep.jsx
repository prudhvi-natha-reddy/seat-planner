import { useDeferredValue, useMemo, useState } from "react";
import { SEAT_LIMITS } from "@ticketing/shared";
import { useSeats } from "../../../api/hooks.js";
import { useGenerateSeatMap } from "../../../api/organizer.js";
import { SeatMap } from "../../../components/seatmap/SeatMap.jsx";
import { buildStatusMap } from "../../../components/seatmap/seatStatus.js";
import {
  Empty,
  ErrorBox,
  Field,
  Notice,
  NumberStepper,
  Skeleton,
  StepCard,
} from "../../../components/ui.jsx";
import { IconArrowRight } from "../../../components/icons.jsx";
import { deriveMapConfig, previewSeats, sameConfig, totalSeats } from "../../../lib/forms.js";

const MAX = SEAT_LIMITS.MAX_SEATS_PER_EVENT;
const NOTHING = new Set();
const ignore = () => {};
const DEFAULT_SHAPE = { rows: 5, seatsPerRow: 10 };

/** Editor for rows x seats per tier, with a live preview drawn by the real seat map. */
function MapEditor({ eventId, sections, saved, onNext }) {
  const [config, setConfig] = useState(() =>
    saved.map((c) => (c.rows && c.seatsPerRow ? c : { ...c, ...DEFAULT_SHAPE })),
  );
  // The preview can be thousands of SVG elements: React renders it at low priority, so typing in
  // the steppers never waits for it.
  const deferred = useDeferredValue(config);
  const total = totalSeats(config);
  const over = total > MAX;
  const preview = useMemo(
    () => (totalSeats(deferred) > MAX ? [] : previewSeats(deferred)),
    [deferred],
  );
  const statusMap = useMemo(() => buildStatusMap(preview), [preview]);
  const dirty = !sameConfig(config, saved);
  const generate = useGenerateSeatMap(eventId);
  const byId = new Map(sections.map((s) => [s._id, s]));

  const setTier = (i, key, value) =>
    setConfig((cfg) => cfg.map((c, j) => (j === i ? { ...c, [key]: value } : c)));

  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-4">
        {config.map((c, i) => {
          const tier = byId.get(c.sectionId);
          return (
            <div key={c.sectionId} className="rounded-xl border-2 border-ink bg-paper p-4">
              <div className="flex items-center gap-2 font-bold">
                <span
                  className="h-4 w-4 rounded-full border-2 border-ink"
                  style={{ background: tier.color }}
                />
                {tier.name}
                <span className="ml-auto font-mono text-sm">
                  {(c.rows * c.seatsPerRow).toLocaleString("en-IN")} seats
                </span>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Field id={`rows-${c.sectionId}`} label="Rows">
                  <NumberStepper
                    id={`rows-${c.sectionId}`}
                    label={`rows in ${tier.name}`}
                    value={c.rows}
                    min={1}
                    max={SEAT_LIMITS.MAX_ROWS}
                    onChange={(v) => setTier(i, "rows", v)}
                  />
                </Field>
                <Field id={`cols-${c.sectionId}`} label="Seats per row">
                  <NumberStepper
                    id={`cols-${c.sectionId}`}
                    label={`seats per row in ${tier.name}`}
                    value={c.seatsPerRow}
                    min={1}
                    max={SEAT_LIMITS.MAX_SEATS_PER_ROW}
                    onChange={(v) => setTier(i, "seatsPerRow", v)}
                  />
                </Field>
              </div>
            </div>
          );
        })}

        <div
          className={`rounded-xl border-2 border-ink p-4 font-mono shadow-print-sm ${over ? "bg-tomato" : "bg-mustard"}`}
          aria-live="polite"
        >
          <div className="flex items-baseline justify-between font-bold">
            <span>Total</span>
            <span className="text-xl">
              {total.toLocaleString("en-IN")} / {MAX.toLocaleString("en-IN")}
            </span>
          </div>
          {over && (
            <p className="mt-1 text-sm">
              {(total - MAX).toLocaleString("en-IN")} seats over the limit. Make a tier smaller.
            </p>
          )}
        </div>

        {generate.error && <ErrorBox error={generate.error} />}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!dirty || over || generate.isPending}
            onClick={() => generate.mutate(config)}
          >
            {generate.isPending ? "Saving…" : dirty ? "Save seat map" : "Seat map saved"}
          </button>
          <button type="button" className="btn btn-secondary" disabled={dirty} onClick={onNext}>
            Next: staff <IconArrowRight size={18} />
          </button>
        </div>
        {dirty && (
          <p className="text-sm text-ink-soft">
            Unsaved. Saving replaces the whole map with this one.
          </p>
        )}
      </div>

      <div className="min-w-0">
        <p className="label-caps mb-2">Live preview · what buyers will see</p>
        {preview.length > 0 ? (
          <SeatMap
            seats={preview}
            sections={sections}
            statusMap={statusMap}
            selected={NOTHING}
            rejected={NOTHING}
            focusSectionId={null}
            onToggle={ignore}
            readOnly
          />
        ) : (
          <Empty title="Too big to preview">
            Bring the total under {MAX.toLocaleString("en-IN")} seats.
          </Empty>
        )}
      </div>
    </div>
  );
}

export function SeatMapStep({ event, sections, locked, onNext }) {
  const seatsQ = useSeats(event._id);
  const seats = useMemo(() => seatsQ.data?.seats ?? [], [seatsQ.data]);
  const saved = useMemo(() => deriveMapConfig(sections, seats), [sections, seats]);

  return (
    <StepCard
      title="Seat map"
      intro="Choose rows and seats per row for each tier. The first tier sits nearest the stage. The preview is drawn by the same code that saves the map."
    >
      {seatsQ.error && <ErrorBox error={seatsQ.error} />}
      {seatsQ.isPending && <Skeleton className="h-96" />}
      {seatsQ.data && sections.length === 0 && (
        <Empty title="Add a tier first">
          Seats belong to price tiers, so start with at least one tier.
        </Empty>
      )}
      {seatsQ.data && sections.length > 0 && locked && (
        <>
          <Notice tone="info" title="Locked while on sale">
            The seat map cannot change after publishing, because buyers may already hold these
            seats.
          </Notice>
          <SeatMap
            seats={seats}
            sections={sections}
            statusMap={buildStatusMap(seats)}
            selected={NOTHING}
            rejected={NOTHING}
            focusSectionId={null}
            onToggle={ignore}
            readOnly
          />
        </>
      )}
      {seatsQ.data && sections.length > 0 && !locked && (
        // Remount the editor whenever the saved map changes, so it starts from what is stored.
        <MapEditor
          key={JSON.stringify(saved)}
          eventId={event._id}
          sections={sections}
          saved={saved}
          onNext={onNext}
        />
      )}
    </StepCard>
  );
}
