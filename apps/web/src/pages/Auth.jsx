import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuthMutation } from "../api/hooks.js";
import { ErrorBox } from "../components/ui.jsx";

export function AuthPage({ mode }) {
  const isRegister = mode === "register";
  const m = useAuthMutation(isRegister ? "/auth/register" : "/auth/login");
  const nav = useNavigate();
  const loc = useLocation();
  const [form, setForm] = useState({ email: "", password: "", name: "" });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = (e) => {
    e.preventDefault();
    const body = isRegister ? form : { email: form.email, password: form.password };
    m.mutate(body, { onSuccess: () => nav(loc.state?.from ?? "/", { replace: true }) });
  };

  return (
    <form
      onSubmit={submit}
      className="mx-auto max-w-sm space-y-3 rounded-lg border border-gray-200 bg-white p-6"
    >
      <h1 className="text-xl font-semibold">{isRegister ? "Create account" : "Log in"}</h1>
      {isRegister && (
        <input
          className="input w-full"
          placeholder="Name"
          required
          value={form.name}
          onChange={set("name")}
        />
      )}
      <input
        className="input w-full"
        type="email"
        placeholder="Email"
        required
        value={form.email}
        onChange={set("email")}
      />
      <input
        className="input w-full"
        type="password"
        placeholder="Password (min 8 characters)"
        required
        minLength={isRegister ? 8 : 1}
        value={form.password}
        onChange={set("password")}
      />
      {m.error && <ErrorBox error={m.error} />}
      <button className="btn w-full" disabled={m.isPending}>
        {m.isPending ? "Please wait…" : isRegister ? "Register" : "Log in"}
      </button>
      <p className="text-center text-sm text-gray-600">
        {isRegister ? (
          <>
            Have an account?{" "}
            <Link to="/login" className="underline">
              Log in
            </Link>
          </>
        ) : (
          <>
            New here?{" "}
            <Link to="/register" className="underline">
              Register
            </Link>
          </>
        )}
      </p>
    </form>
  );
}
