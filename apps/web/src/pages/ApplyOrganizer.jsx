import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useApply, useMyApplication } from "../api/admin.js";
import { useMe, keys } from "../api/hooks.js";
import { refreshSession } from "../api/client.js";
import { ErrorBox, Field, Notice, Skeleton, StepCard } from "../components/ui.jsx";

/** A buyer asks to become an organizer; an admin approves or rejects it. */
export function ApplyOrganizer() {
  const { data: me } = useMe();
  const mine = useMyApplication();
  const apply = useApply();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [form, setForm] = useState({ organization: "", message: "" });
  const [switching, setSwitching] = useState(false);

  if (mine.isPending) return <Skeleton className="h-64" />;
  if (mine.error) return <ErrorBox error={mine.error} />;
  const app = mine.data.application;

  // Approved: the account is an organizer in the database. The session still carries the old role
  // until its next refresh, so offer to refresh it now.
  const switchNow = async () => {
    setSwitching(true);
    await refreshSession();
    await qc.invalidateQueries({ queryKey: keys.me });
    nav("/organizer");
  };

  return (
    <div className="mx-auto max-w-2xl">
      <p className="label-caps">For event organizers</p>
      <h1 className="headline mt-2 text-6xl">Sell your shows here</h1>
      <p className="mt-3 text-ink-soft">
        Organizer accounts create events, design seat maps and see their sales. Tell us who you are
        and an admin will review it.
      </p>
      <div className="mt-8">
        {app?.status === "PENDING" && (
          <Notice tone="info" title="Application received">
            {app.organization}: waiting for an admin to review it. You will see the answer here.
          </Notice>
        )}
        {app?.status === "APPROVED" && (
          <Notice tone="info" title="Approved: you are an organizer">
            {/* Always refresh first: the session may still carry the buyer role. */}
            <button
              className="btn btn-primary btn-sm mt-2"
              onClick={switchNow}
              disabled={switching}
            >
              {switching ? "Switching…" : "Go to your organizer account"}
            </button>
          </Notice>
        )}
        {app?.status === "REJECTED" && (
          <Notice tone="warning" title="Not approved this time">
            {app.decisionReason ? `The admin wrote: "${app.decisionReason}". ` : ""}You can apply
            again below.
          </Notice>
        )}
      </div>

      {me?.role === "buyer" && (!app || app.status === "REJECTED") && (
        <div className="mt-6">
          <StepCard title="Apply">
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                apply.mutate({
                  organization: form.organization.trim(),
                  message: form.message.trim(),
                });
              }}
            >
              <Field id="org-name" label="Organization or your name">
                <input
                  id="org-name"
                  className="input"
                  maxLength={120}
                  value={form.organization}
                  onChange={(e) => setForm((f) => ({ ...f, organization: e.target.value }))}
                />
              </Field>
              <Field id="org-message" label="What do you run?" hint="At least 10 characters.">
                <textarea
                  id="org-message"
                  className="input min-h-28"
                  maxLength={2000}
                  value={form.message}
                  onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))}
                />
              </Field>
              {apply.error && <ErrorBox error={apply.error} />}
              <button
                className="btn btn-primary"
                disabled={
                  apply.isPending ||
                  form.organization.trim().length < 2 ||
                  form.message.trim().length < 10
                }
              >
                {apply.isPending ? "Sending…" : "Send application"}
              </button>
            </form>
          </StepCard>
        </div>
      )}
    </div>
  );
}
