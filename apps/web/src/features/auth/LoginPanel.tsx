"use client";

import { FormEvent, useEffect, useState } from "react";

import { BrandMark } from "@/components/BrandMark";
import { LockIcon, PhoneIcon, ShieldIcon } from "@/components/Icons";

const PILLARS = [
  {
    Icon: LockIcon,
    title: "Data sovereignty",
    text: "Code, specs and keys stay on your board. Chat history stays in your own Cloudflare account.",
  },
  {
    Icon: PhoneIcon,
    title: "Control anywhere",
    text: "Outbound relay. No VPN or open ports.",
  },
  {
    Icon: ShieldIcon,
    title: "Human-in-the-loop",
    text: "Per-action approvals and a guard hook in every project. Optional command sandbox.",
  },
];

type Mode = "signin" | "invite" | "setup";

interface Props {
  /** null when the account service could not be reached. */
  bootstrapped: boolean | null;
}

const COPY: Record<Mode, { title: string; cta: string; hint: string }> = {
  signin: {
    title: "Sign in",
    cta: "Sign in",
    hint: "",
  },
  invite: {
    title: "Join with an invitation",
    cta: "Create account",
    hint: "Enter your workspace invitation code.",
  },
  setup: {
    title: "Set up workspace",
    cta: "Create owner account",
    hint: "First run: enter your setup code.",
  },
};

export function LoginPanel({ bootstrapped }: Props) {
  const [mode, setMode] = useState<Mode>(bootstrapped === false ? "setup" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(
    bootstrapped === null ? "The account service is unavailable. Try again shortly." : null,
  );
  const [busy, setBusy] = useState(false);
  // Until React attaches the handler, a native submit must never put credentials in the URL.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);

    const endpoint = mode === "signin" ? "login" : "register";
    const body: Record<string, string> = { email, password };
    if (mode === "invite") body.invite_code = code;
    if (mode === "setup") body.bootstrap_code = code;

    try {
      const res = await fetch(`/api/auth/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;
      if (!res.ok || !json?.ok) {
        setError(json?.error?.message ?? `Request failed (HTTP ${res.status}).`);
        return;
      }
      window.location.assign("/");
    } catch {
      setError("Could not reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  const copy = COPY[mode];
  const creating = mode !== "signin";

  return (
    <main className="auth-shell">
      <section className="auth-hero" aria-labelledby="landing-title">
        <p className="auth-lockup">
          <BrandMark size={40} title={null} />
          <span>
            Kiro<strong>Desk</strong>
          </span>
        </p>
        <h1 id="landing-title">
          Sovereign Kiro.
          <br />
          <span>Controlled from anywhere.</span>
        </h1>
        <p className="auth-lede">
          Your board runs Kiro locally. Control it from any browser.
        </p>
        <a className="auth-jump" href="#auth-card">
          Sign in
        </a>
        <ul className="auth-pillars">
          {PILLARS.map(({ Icon, title, text }) => (
            <li key={title}>
              <span className="auth-pillar-icon" aria-hidden="true">
                <Icon />
              </span>
              <span>
                <strong>{title}</strong>
                <span>{text}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="auth-foot">MIT open source · Powered by Kiro CLI</p>
      </section>

      <section className="auth-card" id="auth-card" aria-labelledby="auth-title">

        <h2 id="auth-title" className="auth-title">
          {copy.title}
        </h2>
        {copy.hint ? <p className="kv-label">{copy.hint}</p> : null}

        <form method="post" action="/login" onSubmit={(e) => void onSubmit(e)} className="auth-form">
          <div className="field-group">
            <label htmlFor="auth-email" className="kv-label">
              Email
            </label>
            <input
              id="auth-email"
              className="input"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label htmlFor="auth-password" className="kv-label">
              Password{creating ? " (12 characters or more)" : ""}
            </label>
            <div className="auth-password-row">
              <input
                id="auth-password"
                className="input"
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete={creating ? "new-password" : "current-password"}
                required
                minLength={creating ? 12 : undefined}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="btn btn--subtle"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          {creating && (
            <div className="field-group">
              <label htmlFor="auth-code" className="kv-label">
                {mode === "setup" ? "Setup code" : "Invitation code"}
              </label>
              <input
                id="auth-code"
                className="input mono"
                name="code"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
          )}

          {error && (
            <div role="alert" className="alert-inline">
              {error}
            </div>
          )}

          <button type="submit" className="btn btn--primary auth-submit" disabled={busy || !ready}>
            {busy ? "Working…" : copy.cta}
          </button>
        </form>

        {bootstrapped !== false && (
          <p className="auth-switch kv-label">
            {mode === "signin" ? (
              <>
                Have an invitation?{" "}
                <button type="button" className="link-btn" onClick={() => setMode("invite")}>
                  Join your team
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button type="button" className="link-btn" onClick={() => setMode("signin")}>
                  Sign in
                </button>
              </>
            )}
          </p>
        )}
      </section>
    </main>
  );
}
