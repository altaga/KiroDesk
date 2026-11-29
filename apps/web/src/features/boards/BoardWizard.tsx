"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { BrandMark } from "@/components/BrandMark";

/**
 * Add-a-board onboarding: name the board, pair it, connect its Kiro account, done.
 * Each step says what happens and waits on the real state (the board coming online,
 * the Kiro sign-in being approved) instead of asking the owner to click "next".
 */

type Step = "name" | "pair" | "kiro" | "done";

interface KiroAccount {
  signed_in: boolean;
  email: string | null;
  provider: string | null;
  account_type: string | null;
}

interface KiroLogin {
  state: "idle" | "pending" | "succeeded" | "failed" | "expired" | "cancelled";
  code: string | null;
  verification_url: string | null;
  expires_in: number | null;
  error: string | null;
}

const STEPS: Array<{ id: Step; label: string; detail: string }> = [
  { id: "name", label: "Name", detail: "Give the board the name your team will see." },
  { id: "pair", label: "Pair", detail: "Run one command on the board. It dials out to KiroDesk and shows up online." },
  { id: "kiro", label: "Connect Kiro", detail: "Sign the board in to Kiro. Every run on it uses that account's credits." },
  { id: "done", label: "Ready", detail: "Start a chat on the board." },
];

const COCKPIT = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

async function call<T>(url: string, init: RequestInit = {}): Promise<ApiEnvelope<T> | null> {
  try {
    const res = await fetch(url, { ...init, headers: { ...COCKPIT, ...(init.headers ?? {}) }, cache: "no-store" });
    return (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
  } catch {
    return null;
  }
}

function boardCall<T>(boardId: string, path: string, init: RequestInit = {}) {
  return call<T>(`/api/desk/${path}`, { ...init, headers: { "X-KD-Board": boardId, ...(init.headers ?? {}) } });
}

function useCountdown(deadline: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline ? Math.max(0, Math.round((deadline - now) / 1000)) : null;
}

function mmss(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function CodeBoxes({ code, label }: { code: string; label: string }) {
  return (
    <div className="kd-wz-code" role="img" aria-label={`${label}: ${code.split("").join(" ")}`}>
      {code.split("").map((char, index) =>
        char === "-" ? (
          <span key={index} className="kd-wz-dash" aria-hidden="true">
            –
          </span>
        ) : (
          <span key={index} className="kd-wz-char" aria-hidden="true">
            {char}
          </span>
        ),
      )}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="kd-btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

export function BoardWizard({
  cloudUrl,
  onClose,
  onFinish,
}: {
  cloudUrl: string | null;
  /** Closed before the end; `changed` is true when a board was created. */
  onClose: (changed: boolean) => void;
  /** Finished: open the new board. */
  onFinish: (boardId: string) => void;
}) {
  const [step, setStep] = useState<Step>("name");
  const [name, setName] = useState("");
  const [board, setBoard] = useState<{ id: string; name: string } | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [codeDeadline, setCodeDeadline] = useState<number | null>(null);
  const [envFile, setEnvFile] = useState("/etc/kiro-desk/agent.env");
  const [online, setOnline] = useState(false);
  const [account, setAccount] = useState<KiroAccount | null>(null);
  const [login, setLogin] = useState<KiroLogin | null>(null);
  const [loginDeadline, setLoginDeadline] = useState<number | null>(null);
  const [method, setMethod] = useState<"builder_id" | "identity_center">("builder_id");
  const [startUrl, setStartUrl] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [replacing, setReplacing] = useState(false);
  const [kiroUnsupported, setKiroUnsupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const codeLeft = useCountdown(codeDeadline);
  const loginLeft = useCountdown(loginDeadline);
  const stepIndex = STEPS.findIndex((s) => s.id === step);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose(Boolean(board));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, board, onClose]);

  // Pair: watch the board list until this board's agent connects.
  useEffect(() => {
    if (step !== "pair" || !board || online) return;
    const timer = window.setInterval(async () => {
      const res = await call<{ boards: Array<{ id: string; online: boolean }> }>("/api/boards", { method: "GET" });
      if (res?.ok && res.data?.boards.some((b) => b.id === board.id && b.online)) setOnline(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [step, board, online]);

  // Once online, move on to Kiro after a short beat so the owner sees it happened.
  useEffect(() => {
    if (step !== "pair" || !online) return;
    const timer = window.setTimeout(() => setStep("kiro"), 1200);
    return () => window.clearTimeout(timer);
  }, [step, online]);

  const loadKiro = useCallback(async () => {
    if (!board) return;
    const res = await boardCall<{ account: KiroAccount; login: KiroLogin }>(board.id, "kiro/auth", { method: "GET" });
    if (!res?.ok || !res.data) {
      // Older edge API without the sign-in routes, or the board is unreachable.
      setKiroUnsupported(true);
      setError(res?.error?.message ?? "The board did not answer. You can connect Kiro later from the board's details.");
      return;
    }
    setKiroUnsupported(false);
    setAccount(res.data.account);
    const pending = res.data.login.state === "pending" ? res.data.login : null;
    setLogin(pending);
    setLoginDeadline(pending ? Date.now() + (pending.expires_in ?? 600) * 1000 : null);
  }, [board]);

  useEffect(() => {
    if (step === "kiro") void loadKiro();
  }, [step, loadKiro]);

  // Kiro: while a sign-in is pending, watch for the approval.
  useEffect(() => {
    if (step !== "kiro" || !board || login?.state !== "pending") return;
    const timer = window.setInterval(async () => {
      const res = await boardCall<{ account: KiroAccount; login: KiroLogin }>(board.id, "kiro/auth", { method: "GET" });
      if (!res?.ok || !res.data) return;
      const next = res.data.login;
      if (next.state === "pending") return;
      setLogin(next);
      setAccount(res.data.account);
      if (next.state === "succeeded") {
        setReplacing(false);
        setError(null);
      } else {
        setError(next.error ?? "The sign-in did not complete. Start again.");
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [step, board, login?.state]);

  async function createBoard(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const res = await call<{ board: { id: string; name: string }; pairing: { code: string; expires_in_minutes: number } }>(
      "/api/boards",
      { method: "POST", body: JSON.stringify({ name: name.trim() }) },
    );
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "Could not add the board.");
      return;
    }
    setBoard(res.data.board);
    setCode(res.data.pairing.code);
    setCodeDeadline(Date.now() + res.data.pairing.expires_in_minutes * 60_000);
    setStep("pair");
  }

  async function newCode() {
    if (!board || busy) return;
    setBusy(true);
    setError(null);
    const res = await call<{ pairing: { code: string; expires_in_minutes: number } }>(`/api/boards/${board.id}/code`, {
      method: "POST",
      body: "{}",
    });
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "Could not create a new code.");
      return;
    }
    setCode(res.data.pairing.code);
    setCodeDeadline(Date.now() + res.data.pairing.expires_in_minutes * 60_000);
  }

  async function startKiro(e: React.FormEvent) {
    e.preventDefault();
    if (!board || busy) return;
    setBusy(true);
    setError(null);
    const body =
      method === "builder_id"
        ? { method, replace: replacing }
        : { method, start_url: startUrl.trim(), region: region.trim(), replace: replacing };
    const res = await boardCall<{ login: KiroLogin }>(board.id, "kiro/auth/login", { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "Could not start the Kiro sign-in.");
      return;
    }
    setLogin(res.data.login);
    setLoginDeadline(Date.now() + (res.data.login.expires_in ?? 600) * 1000);
  }

  async function cancelKiro() {
    if (!board) return;
    await boardCall(board.id, "kiro/auth/login/cancel", { method: "POST", body: "{}" });
    setLogin(null);
    setLoginDeadline(null);
  }

  const command = [
    "cd <KiroDesk folder on the board>",
    `.venv/bin/python apps/board-agent/desk_agent.py --pair ${code ?? "KD-XXXX-XXXX"} --cloud-url ${cloudUrl ?? "<control-plane-url>"} --name "${board?.name ?? name}" --env-file ${envFile}`,
    "sudo systemctl restart kirodesk-agent",
  ].join("\n");

  const loginUrl = login?.verification_url && /^https:\/\//.test(login.verification_url) ? login.verification_url : null;
  const pendingKiro = login?.state === "pending" && login.code;
  const kiroConnected = Boolean(account?.signed_in) && !replacing;

  return (
    <div className="kd-wz" role="dialog" aria-modal="true" aria-labelledby="kd-wz-title">
      <header className="kd-wz-top">
        <span className="kd-brand">
          <BrandMark size={26} />
          <span className="kd-brand-name">
            Kiro<strong>Desk</strong>
          </span>
        </span>
        <ol className="kd-wz-steps" aria-label="Setup steps">
          {STEPS.map((s, i) => (
            <li key={s.id} data-state={i < stepIndex ? "done" : i === stepIndex ? "on" : "todo"} aria-current={i === stepIndex ? "step" : undefined}>
              <span className="kd-wz-dot">{i < stepIndex ? "✓" : i + 1}</span>
              <span>{s.label}</span>
            </li>
          ))}
        </ol>
        <button type="button" className="kd-btn" onClick={() => onClose(Boolean(board))} disabled={busy}>
          {step === "done" ? "Close" : "Cancel"}
        </button>
      </header>

      <div className="kd-wz-grid">
        <section className="kd-wz-card">
          {step === "name" && (
            <form onSubmit={(e) => void createBoard(e)} noValidate>
              <p className="kd-eyebrow kd-eyebrow--accent">Step 1 of 4</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                Name your board
              </h1>
              <p className="kd-wz-sub">This is how it appears in the sidebar and in every chat that runs on it.</p>
              <label className="kd-wz-field">
                <span>Board name</span>
                <input
                  className="input"
                  autoFocus
                  maxLength={64}
                  value={name}
                  placeholder="edge-node-01"
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  disabled={busy}
                />
              </label>
              {error && (
                <p className="kd-wz-error" role="alert">
                  {error}
                </p>
              )}
              <div className="kd-wz-actions">
                <span />
                <button type="submit" className="kd-btn kd-btn--primary" disabled={busy || !name.trim()}>
                  {busy ? "Creating…" : "Continue"}
                </button>
              </div>
            </form>
          )}

          {step === "pair" && board && code && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">Step 2 of 4</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                {online ? `${board.name} is online` : `Pair ${board.name}`}
              </h1>
              <p className="kd-wz-sub">
                {online
                  ? "The board dialled out and connected. Next, connect its Kiro account."
                  : "On the board, run the command below. It redeems this one-time code and connects the board to KiroDesk."}
              </p>

              {online ? (
                <div className="kd-wz-success">
                  <span className="kd-wz-success-icon" aria-hidden="true">
                    ✓
                  </span>
                  <strong>{board.name} connected</strong>
                </div>
              ) : (
                <>
                  <CodeBoxes code={code} label="Pairing code" />
                  <p className="kd-wz-meta" aria-live="polite">
                    {codeLeft === 0 ? "This code expired." : codeLeft !== null ? `Expires in ${mmss(codeLeft)} · single use` : null}
                    {codeLeft === 0 && (
                      <button type="button" className="kd-link-btn" onClick={() => void newCode()} disabled={busy}>
                        New code
                      </button>
                    )}
                  </p>

                  <label className="kd-wz-field">
                    <span>Agent env file on the board</span>
                    <input className="input mono" value={envFile} onChange={(e) => setEnvFile(e.target.value)} spellCheck={false} />
                    <small>The EnvironmentFile of your kirodesk-agent service. The command writes the board's credentials there.</small>
                  </label>
                  <pre className="kd-wz-cmd">{command}</pre>
                  <div className="kd-wz-inline">
                    <CopyButton text={command} label="Copy command" />
                    <CopyButton text={code} label="Copy code" />
                  </div>

                  <p className="kd-wz-wait" aria-live="polite">
                    <span className="kd-wz-pulse" aria-hidden="true" />
                    Waiting for {board.name} to connect…
                  </p>
                </>
              )}

              {error && (
                <p className="kd-wz-error" role="alert">
                  {error}
                </p>
              )}
              <div className="kd-wz-actions">
                <button type="button" className="kd-btn" onClick={() => onClose(true)}>
                  Finish later
                </button>
                <button type="button" className="kd-btn kd-btn--primary" disabled={!online} onClick={() => setStep("kiro")}>
                  Continue
                </button>
              </div>
            </>
          )}

          {step === "kiro" && board && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">Step 3 of 4</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                {kiroConnected ? "Kiro is connected" : "Connect Kiro"}
              </h1>
              <p className="kd-wz-sub">
                {kiroConnected
                  ? `Runs on ${board.name} use this Kiro account and its credits.`
                  : `${board.name} runs Kiro with its own sign-in. Every run on it, by anyone you give access, uses that account's credits. The sign-in stays on the board.`}
              </p>

              {!account && !kiroUnsupported && (
                <p className="kd-wz-wait" aria-live="polite">
                  <span className="kd-wz-pulse" aria-hidden="true" />
                  Checking the board's Kiro account…
                </p>
              )}

              {kiroConnected && account && (
                <div className="kd-wz-success">
                  <span className="kd-wz-success-icon" aria-hidden="true">
                    ✓
                  </span>
                  <strong>{account.email}</strong>
                  <span>{account.provider ?? account.account_type ?? "Kiro account"}</span>
                </div>
              )}

              {account && !kiroConnected && !pendingKiro && (
                <form onSubmit={(e) => void startKiro(e)} noValidate>
                  <fieldset className="kd-wz-choices">
                    <legend className="sr-only">How this Kiro account signs in</legend>
                    <label className="kd-wz-choice" data-on={method === "builder_id"}>
                      <input type="radio" name="kiro-method" checked={method === "builder_id"} onChange={() => setMethod("builder_id")} />
                      <span>
                        <strong>Builder ID</strong>
                        <small>An AWS Builder ID account.</small>
                      </span>
                    </label>
                    <label className="kd-wz-choice" data-on={method === "identity_center"}>
                      <input
                        type="radio"
                        name="kiro-method"
                        checked={method === "identity_center"}
                        onChange={() => setMethod("identity_center")}
                      />
                      <span>
                        <strong>IAM Identity Center</strong>
                        <small>Your organisation's Kiro Pro sign-in.</small>
                      </span>
                    </label>
                  </fieldset>
                  {method === "identity_center" && (
                    <div className="kd-wz-pair-fields">
                      <label className="kd-wz-field">
                        <span>Start URL</span>
                        <input
                          className="input mono"
                          value={startUrl}
                          placeholder="https://d-xxxxxxxxxx.awsapps.com/start"
                          onChange={(e) => setStartUrl(e.target.value)}
                          spellCheck={false}
                        />
                      </label>
                      <label className="kd-wz-field">
                        <span>Region</span>
                        <input className="input mono" value={region} onChange={(e) => setRegion(e.target.value)} spellCheck={false} />
                      </label>
                    </div>
                  )}
                  <p className="kd-wz-fine">
                    Kiro accounts that sign in with Google or GitHub cannot be connected from here. See “Signing in over SSH” in
                    docs/EDGE_SETUP.md.
                  </p>
                  {error && (
                    <p className="kd-wz-error" role="alert">
                      {error}
                    </p>
                  )}
                  <div className="kd-wz-actions">
                    <button type="button" className="kd-btn" onClick={() => setStep("done")}>
                      Skip for now
                    </button>
                    <button
                      type="submit"
                      className="kd-btn kd-btn--primary"
                      disabled={busy || (method === "identity_center" && (!startUrl.trim() || !region.trim()))}
                    >
                      {busy ? "Starting…" : "Connect Kiro"}
                    </button>
                  </div>
                </form>
              )}

              {pendingKiro && login?.code && (
                <>
                  <CodeBoxes code={login.code} label="Kiro sign-in code" />
                  <p className="kd-wz-meta" aria-live="polite">
                    {loginLeft !== null && loginLeft > 0 ? `Approve within ${mmss(loginLeft)}` : "Waiting for approval"}
                  </p>
                  <ol className="kd-wz-howto">
                    <li>Open the sign-in page.</li>
                    <li>Check that it shows the same code, then sign in with the Kiro account the board should use.</li>
                    <li>Approve. This page continues on its own.</li>
                  </ol>
                  <div className="kd-wz-inline">
                    {loginUrl && (
                      <a className="kd-btn kd-btn--primary" href={loginUrl} target="_blank" rel="noopener noreferrer">
                        Open sign-in page
                      </a>
                    )}
                    <CopyButton text={login.code} label="Copy code" />
                  </div>
                  <p className="kd-wz-wait" aria-live="polite">
                    <span className="kd-wz-pulse" aria-hidden="true" />
                    Waiting for you to approve the sign-in…
                  </p>
                  <div className="kd-wz-actions">
                    <button type="button" className="kd-btn" onClick={() => void cancelKiro()}>
                      Cancel sign-in
                    </button>
                    <span />
                  </div>
                </>
              )}

              {kiroUnsupported && (
                <>
                  {error && (
                    <p className="kd-wz-error" role="alert">
                      {error}
                    </p>
                  )}
                  <div className="kd-wz-actions">
                    <button type="button" className="kd-btn" onClick={() => void loadKiro()}>
                      Try again
                    </button>
                    <button type="button" className="kd-btn kd-btn--primary" onClick={() => setStep("done")}>
                      Skip for now
                    </button>
                  </div>
                </>
              )}

              {kiroConnected && (
                <div className="kd-wz-actions">
                  <button
                    type="button"
                    className="kd-btn"
                    onClick={() => {
                      setReplacing(true);
                      setLogin(null);
                      setError(null);
                    }}
                  >
                    Use another account
                  </button>
                  <button type="button" className="kd-btn kd-btn--primary" onClick={() => setStep("done")}>
                    Continue
                  </button>
                </div>
              )}
            </>
          )}

          {step === "done" && board && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">Ready</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                {board.name} is ready
              </h1>
              <ul className="kd-wz-summary">
                <li data-ok={online}>
                  <strong>Board</strong>
                  <span>{online ? "Online" : "Not connected yet"}</span>
                </li>
                <li data-ok={Boolean(account?.signed_in)}>
                  <strong>Kiro</strong>
                  <span>{account?.signed_in ? account.email : "Not connected. Runs that need Kiro will be refused until you connect it."}</span>
                </li>
              </ul>
              <div className="kd-wz-actions">
                <span />
                <button type="button" className="kd-btn kd-btn--primary" onClick={() => onFinish(board.id)}>
                  Start a chat
                </button>
              </div>
            </>
          )}
        </section>

        <aside className="kd-wz-aside" aria-label="How it works">
          <h2>How it works</h2>
          <ol className="kd-wz-timeline">
            {STEPS.map((s, i) => (
              <li key={s.id} data-state={i < stepIndex ? "done" : i === stepIndex ? "on" : "todo"}>
                <span className="kd-wz-dot">{i < stepIndex ? "✓" : i + 1}</span>
                <div>
                  <strong>{s.label}</strong>
                  <p>{s.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="kd-wz-facts">
            <p>The board only dials out. It opens no ports and needs no VPN.</p>
            <p>Code, specs and the Kiro sign-in stay on the board. KiroDesk never sees the Kiro tokens.</p>
            <p>Owners can give members access to this board later, under the board's Details.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
