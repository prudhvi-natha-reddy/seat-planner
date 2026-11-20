import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuthMutation } from "../api/hooks.js";
import { ErrorBox } from "../components/ui.jsx";
import { IconArrowRight, IconEye, IconEyeOff } from "../components/icons.jsx";

function Field({ id, label, hint, children }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-bold">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}

export function AuthPage({ mode }) {
  const isRegister = mode === "register";
  const m = useAuthMutation(isRegister ? "/auth/register" : "/auth/login");
  const nav = useNavigate();
  const loc = useLocation();
  const [form, setForm] = useState({ email: "", password: "", name: "" });
  const [showPassword, setShowPassword] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = (e) => {
    e.preventDefault();
    const body = isRegister ? form : { email: form.email, password: form.password };
    m.mutate(body, { onSuccess: () => nav(loc.state?.from ?? "/", { replace: true }) });
  };

  const err = m.error;
  const errorText =
    err?.code === "RATE_LIMITED"
      ? `Too many attempts. Try again in ${err.body?.error?.retryAfterSeconds ?? 60} seconds.`
      : err?.message;

  return (
    <div className="mx-auto max-w-5xl">
      <div className="card grid overflow-hidden shadow-print-lg md:grid-cols-[1.05fr_1fr]">
        <div className="relative overflow-hidden border-b-2 border-ink bg-tomato p-6 sm:p-10 md:border-r-2 md:border-b-0">
          <svg
            className="absolute -right-24 -bottom-28 h-56 w-56 sm:h-72 sm:w-72 md:-right-20 md:-bottom-24 md:h-96 md:w-96"
            viewBox="0 0 100 100"
            aria-hidden="true"
          >
            <circle cx="50" cy="50" r="50" className="fill-mustard" />
            <circle cx="50" cy="50" r="34" fill="none" className="stroke-ink" strokeWidth="3" />
            <circle cx="50" cy="50" r="20" fill="none" className="stroke-ink" strokeWidth="3" />
          </svg>
          <div className="relative">
            <p className="label-caps !text-ink">Admit one</p>
            <h1 className="headline mt-4 text-6xl sm:text-8xl">
              {isRegister ? (
                <>
                  Get in
                  <br />
                  line.
                </>
              ) : (
                <>
                  Welcome
                  <br />
                  back.
                </>
              )}
            </h1>
            {/* Narrow on phones so the text never runs over the decorative rings. */}
            <p className="mt-5 max-w-[13rem] font-medium sm:max-w-xs">
              {isRegister
                ? "Make a buyer account, pick your seats, and they are yours for five minutes."
                : "Log in to pick your seats and hold them."}
            </p>
          </div>
        </div>

        <form onSubmit={submit} className="space-y-5 p-6 sm:p-10">
          <h2 className="text-2xl font-bold">{isRegister ? "Create your account" : "Log in"}</h2>
          {isRegister && (
            <Field id="name" label="Your name">
              <input
                id="name"
                className="input"
                autoComplete="name"
                required
                maxLength={80}
                value={form.name}
                onChange={set("name")}
              />
            </Field>
          )}
          <Field id="email" label="Email">
            <input
              id="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              className="input"
              required
              value={form.email}
              onChange={set("email")}
            />
          </Field>
          <Field
            id="password"
            label="Password"
            hint={isRegister ? "At least 8 characters." : undefined}
          >
            <div className="relative">
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                autoComplete={isRegister ? "new-password" : "current-password"}
                className="input pr-14"
                required
                minLength={isRegister ? 8 : 1}
                value={form.password}
                onChange={set("password")}
              />
              <button
                type="button"
                className="btn btn-ghost btn-icon absolute top-1/2 right-1 -translate-y-1/2"
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((s) => !s)}
              >
                {showPassword ? <IconEyeOff /> : <IconEye />}
              </button>
            </div>
          </Field>
          {err && <ErrorBox>{errorText}</ErrorBox>}
          <button className="btn btn-primary w-full text-lg" disabled={m.isPending}>
            {m.isPending ? "One moment…" : isRegister ? "Create account" : "Log in"}
            {!m.isPending && <IconArrowRight />}
          </button>
          <p className="text-center text-sm text-ink-soft">
            {isRegister ? "Already have an account? " : "New here? "}
            <Link
              to={isRegister ? "/login" : "/register"}
              state={loc.state}
              className="font-bold text-ink underline"
            >
              {isRegister ? "Log in" : "Create an account"}
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
