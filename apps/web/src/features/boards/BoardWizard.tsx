"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { BrandMark } from "@/components/BrandMark";

import { boardHost, findLocalBoards, nameBoard, needsLocalNetworkPermission, probeBoard, type FoundBoard, type SetupStatus } from "./localBoard";

/**
 * Add-a-board onboarding.
 *
 * Main path (USB): the wizard finds an unpaired board on the USB cable, names it, shows the Pair ID
 * the board asked KiroDesk for, and the owner confirms it. The board receives its token, connects
 * on its own, and the wizard continues with its Kiro sign-in. Nobody types on the board.
 *
 * Fallback (remote board): create the board here and run one command on it.
 */

type Mode = "usb" | "manual";
type Step = "discover" | "name" | "confirm" | "pair" | "kiro" | "done";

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

/** An unpaired board that announced itself to KiroDesk from the owner's network. */
interface NearbyBoard {
  code: string;
  name: string;
  hostname: string | null;
  arch: string | null;
  expires_in: number;
}

/** A board the owner can pick in Discover, found on the network, on the USB cable, or both. */
interface Candidate {
  key: string;
  hostname: string;
  arch: string;
  where: string;
  cloud?: NearbyBoard;
  usb?: FoundBoard;
}

const USB_STEPS: Array<{ id: Step; label: string; detail: string }> = [
  { id: "discover", label: "Discover", detail: "Find the unpaired board on the USB cable." },
  { id: "name", label: "Name", detail: "Give it the name your team will see." },
  { id: "confirm", label: "Pair ID", detail: "The board asks KiroDesk for a code. Confirm it here and the board connects." },
  { id: "kiro", label: "Connect Kiro", detail: "Sign the board in to Kiro. Every run on it uses that account's credits." },
  { id: "done", label: "Ready", detail: "Start a chat on the board." },
];

const MANUAL_STEPS: Array<{ id: Step; label: string; detail: string }> = [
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

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="kd-wz-error" role="alert">
      {error}
    </p>
  ) : null;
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
  const [mode, setMode] = useState<Mode>("usb");
  const [step, setStep] = useState<Step>("discover");
  const [scanning, setScanning] = useState(true);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [name, setName] = useState("");
  const [board, setBoard] = useState<{ id: string; name: string } | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [codeDeadline, setCodeDeadline] = useState<number | null>(null);
  const [claimed, setClaimed] = useState(false);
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

  const steps = mode === "usb" ? USB_STEPS : MANUAL_STEPS;
  const stepIndex = Math.max(0, steps.findIndex((s) => s.id === step));
  const candidate = candidates.find((row) => row.key === picked) ?? null;
  // The USB board behind the choice, when the browser can reach it directly.
  const selected = candidate?.usb ?? null;
  const codeLeft = useCountdown(codeDeadline);
  const loginLeft = useCountdown(loginDeadline);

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

  // ---------- Discover ----------
  // Two ways to find a board: it announced itself to KiroDesk from this network, or the browser
  // reaches its setup page on the USB cable. Either is enough; one entry per board.
  const scan = useCallback(async (quiet = false) => {
    if (!quiet) setScanning(true);
    setError(null);
    const [usb, near] = await Promise.all([
      findLocalBoards(),
      call<{ boards: NearbyBoard[] }>("/api/boards/nearby", { method: "GET" }),
    ]);
    const cloud: Candidate[] = (near?.ok && near.data ? near.data.boards : []).map((row) => ({
      key: `cloud:${row.code}`,
      hostname: row.hostname ?? row.name,
      arch: row.arch ?? "",
      where: "On your network",
      cloud: row,
    }));
    const local: Candidate[] = usb
      .filter((row) => !cloud.some((c) => c.hostname === row.status.hostname))
      .map((row) => ({ key: `usb:${row.base}`, hostname: row.status.hostname, arch: row.status.arch, where: `USB · ${boardHost(row.base)}`, usb: row }));
    const next = [...cloud, ...local];
    setCandidates(next);
    setPicked((prev) => (prev && next.some((c) => c.key === prev) ? prev : (next[0]?.key ?? null)));
    setScanning(false);
  }, []);

  useEffect(() => {
    if (mode !== "usb" || step !== "discover") return;
    void scan();
    // A board can announce itself a few seconds after boot: keep looking while this step is open.
    const timer = window.setInterval(() => void scan(true), 5000);
    return () => window.clearInterval(timer);
  }, [mode, step, scan]);

  function switchToManual() {
    setMode("manual");
    setStep("name");
    setError(null);
  }

  // ---------- Name ----------
  async function submitName(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy || (mode === "usb" && !candidate)) return;
    setBusy(true);
    setError(null);
    if (mode === "usb" && candidate?.cloud) {
      // The board already asked KiroDesk for this code; the name is applied when it is confirmed.
      setSetup(null);
      setCode(candidate.cloud.code);
      setCodeDeadline(Date.now() + Math.max(0, candidate.cloud.expires_in) * 1000);
      setClaimed(false);
      setBusy(false);
      setStep("confirm");
      return;
    }
    if (mode === "usb" && selected) {
      try {
        const status = await nameBoard(selected.base, name.trim());
        if (!status.code) throw new Error(status.error ?? "The board did not return a Pair ID.");
        setSetup(status);
        setCode(status.code);
        setCodeDeadline(Date.now() + (status.expires_in ?? 600) * 1000);
        setClaimed(false);
        setStep("confirm");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not set up the board.");
      } finally {
        setBusy(false);
      }
      return;
    }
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

  // ---------- Confirm (USB) ----------
  async function confirmCode() {
    if (!code || busy) return;
    setBusy(true);
    setError(null);
    const res = await call<{ board: { id: string; name: string } }>("/api/boards/claim", {
      method: "POST",
      body: JSON.stringify({ code, name: name.trim() }),
    });
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "The Pair ID could not be confirmed.");
      return;
    }
    setBoard(res.data.board);
    setClaimed(true);
  }

  // The board's own page says when its code expired, so the owner can name it again for a new one.
  useEffect(() => {
    if (step !== "confirm" || claimed || !selected) return;
    const timer = window.setInterval(async () => {
      const row = await probeBoard(selected.base);
      if (row?.status.pair_status === "expired") {
        setError("The Pair ID expired. Go back and continue again for a new one.");
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [step, claimed, selected]);

  // ---------- Wait for the board to come online (both modes) ----------
  useEffect(() => {
    const waiting = (step === "confirm" && claimed) || step === "pair";
    if (!waiting || !board || online) return;
    const timer = window.setInterval(async () => {
      const res = await call<{ boards: Array<{ id: string; online: boolean }> }>("/api/boards", { method: "GET" });
      if (res?.ok && res.data?.boards.some((b) => b.id === board.id && b.online)) setOnline(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [step, claimed, board, online]);

  useEffect(() => {
    if (!online || (step !== "confirm" && step !== "pair")) return;
    const timer = window.setTimeout(() => setStep("kiro"), 1200);
    return () => window.clearTimeout(timer);
  }, [online, step]);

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

  // ---------- Connect Kiro ----------
  const loadKiro = useCallback(async () => {
    if (!board) return;
    const res = await boardCall<{ account: KiroAccount; login: KiroLogin }>(board.id, "kiro/auth", { method: "GET" });
    if (!res?.ok || !res.data) {
      setKiroUnsupported(true);
      setError(res?.error?.message ?? "The board did not answer. You can connect Kiro later from the board's details.");
      return;
    }
    setKiroUnsupported(false);
    setError(null);
    setAccount(res.data.account);
    const pending = res.data.login.state === "pending" ? res.data.login : null;
    setLogin(pending);
    setLoginDeadline(pending ? Date.now() + (pending.expires_in ?? 600) * 1000 : null);
  }, [board]);

  useEffect(() => {
    if (step === "kiro") void loadKiro();
  }, [step, loadKiro]);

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
  const pendingKiro = login?.state === "pending" && Boolean(login.code);
  const kiroConnected = Boolean(account?.signed_in) && !replacing;
  const stepLabel = `Step ${stepIndex + 1} of ${steps.length}`;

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
          {steps.map((s, i) => (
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
        <section className="kd-wz-card" aria-busy={busy || scanning}>
          {step === "discover" && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">{stepLabel}</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                Discover your board
              </h1>
              <p className="kd-wz-sub">Plug the board into this computer with its USB cable. KiroDesk looks for a board that is not paired yet.</p>

              {scanning && (
                <p className="kd-wz-wait" aria-live="polite">
                  <span className="kd-wz-pulse" aria-hidden="true" />
                  Looking for boards on the USB cable…
                </p>
              )}

              {!scanning && candidates.length > 0 && (
                <fieldset className="kd-wz-found">
                  <legend className="sr-only">Boards found</legend>
                  {candidates.map((row) => (
                    <label key={row.key} className="kd-wz-choice" data-on={picked === row.key}>
                      <input type="radio" name="board" checked={picked === row.key} onChange={() => setPicked(row.key)} />
                      <span>
                        <strong>{row.hostname}</strong>
                        <small>
                          {row.arch ? `${row.arch} · ` : ""}
                          {row.where}
                        </small>
                      </span>
                      <span className="kd-wz-chip">Unpaired</span>
                    </label>
                  ))}
                </fieldset>
              )}

              {!scanning && candidates.length === 0 && (
                <div className="kd-wz-empty">
                  <strong>No unpaired board found</strong>
                  <ul>
                    {needsLocalNetworkPermission() && (
                      <li>
                        If the browser asks to <strong>access devices on your local network</strong>, choose Allow. If you blocked it,
                        turn it back on in this site&apos;s settings (the icon left of the address), then scan again.
                      </li>
                    )}
                    <li>The board is online. It announces itself to KiroDesk, so it shows up here even without the browser permission.</li>
                    <li>The USB cable is plugged into this computer, not only into power.</li>
                    <li>The board finished booting (give it a minute after power-on).</li>
                    <li>The board is not paired yet. A paired board stops answering here and only dials out.</li>
                  </ul>
                </div>
              )}

              <ErrorLine error={error} />
              <div className="kd-wz-actions">
                <button type="button" className="kd-link-btn" onClick={switchToManual}>
                  Board not on this computer? Pair it with a command
                </button>
                <span className="kd-wz-inline">
                  <button type="button" className="kd-btn" onClick={() => void scan()} disabled={scanning}>
                    Scan again
                  </button>
                  <button
                    type="button"
                    className="kd-btn kd-btn--primary"
                    disabled={scanning || !candidate}
                    onClick={() => {
                      setName((prev) => prev || candidate?.hostname || "");
                      setStep("name");
                    }}
                  >
                    Continue
                  </button>
                </span>
              </div>
            </>
          )}

          {step === "name" && (
            <form onSubmit={(e) => void submitName(e)} noValidate>
              <p className="kd-eyebrow kd-eyebrow--accent">{stepLabel}</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                Name your board
              </h1>
              <p className="kd-wz-sub">
                {mode === "usb" && candidate
                  ? `This is how ${candidate.hostname} appears in the sidebar and in every chat that runs on it.`
                  : "This is how it appears in the sidebar and in every chat that runs on it."}
              </p>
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
              <ErrorLine error={error} />
              <div className="kd-wz-actions">
                <button
                  type="button"
                  className="kd-btn"
                  onClick={() => {
                    setError(null);
                    if (mode === "manual") {
                      setMode("usb");
                      setStep("discover");
                    } else setStep("discover");
                  }}
                  disabled={busy}
                >
                  Back
                </button>
                <button type="submit" className="kd-btn kd-btn--primary" disabled={busy || !name.trim()}>
                  {busy ? (mode === "usb" ? "Asking the board…" : "Creating…") : "Continue"}
                </button>
              </div>
            </form>
          )}

          {step === "confirm" && code && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">{stepLabel}</p>
              <h1 id="kd-wz-title" ref={headingRef} tabIndex={-1}>
                {online ? `${setup?.name ?? name} is online` : claimed ? "Confirmed" : "Confirm the Pair ID"}
              </h1>
              <p className="kd-wz-sub">
                {online
                  ? "The board received its credentials and connected. Next, connect its Kiro account."
                  : claimed
                    ? "Waiting for the board to pick up its credentials and connect…"
                    : "This is the code the board asked KiroDesk for. Confirm it to make the board part of this workspace."}
              </p>

              {online ? (
                <div className="kd-wz-success">
                  <span className="kd-wz-success-icon" aria-hidden="true">
                    ✓
                  </span>
                  <strong>{setup?.name ?? name} connected</strong>
                  <span>{selected ? boardHost(selected.base) : ""}</span>
                </div>
              ) : (
                <>
                  <CodeBoxes code={code} label="Pair ID" />
                  <p className="kd-wz-meta" aria-live="polite">
                    {setup?.name ?? name}
                    {selected ? ` · ${boardHost(selected.base)}` : ""}
                    {!claimed && codeLeft !== null ? ` · expires in ${mmss(codeLeft)}` : ""}
                  </p>
                  {claimed && (
                    <p className="kd-wz-wait" aria-live="polite">
                      <span className="kd-wz-pulse" aria-hidden="true" />
                      Waiting for the board to connect…
                    </p>
                  )}
                </>
              )}

              <ErrorLine error={error} />
              <div className="kd-wz-actions">
                <button type="button" className="kd-btn" onClick={() => setStep("name")} disabled={busy || claimed}>
                  Back
                </button>
                {!claimed ? (
                  <button type="button" className="kd-btn kd-btn--primary" onClick={() => void confirmCode()} disabled={busy || codeLeft === 0}>
                    {busy ? "Confirming…" : "Confirm"}
                  </button>
                ) : (
                  <button type="button" className="kd-btn kd-btn--primary" disabled={!online} onClick={() => setStep("kiro")}>
                    Continue
                  </button>
                )}
              </div>
            </>
          )}

          {step === "pair" && board && code && (
            <>
              <p className="kd-eyebrow kd-eyebrow--accent">{stepLabel}</p>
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
                    <small>The EnvironmentFile of your kirodesk-agent service. The command writes the board&apos;s credentials there.</small>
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

              <ErrorLine error={error} />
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
              <p className="kd-eyebrow kd-eyebrow--accent">{stepLabel}</p>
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
                  Checking the board&apos;s Kiro account…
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
                        <small>Your organisation&apos;s Kiro Pro sign-in.</small>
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
                  <ErrorLine error={error} />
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
                  <ErrorLine error={error} />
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
            {steps.map((s, i) => (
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
            {mode === "usb" && <p>The board answers setup only on the USB cable and on itself, and stops once it is paired.</p>}
            <p>After pairing it only dials out. It opens no ports and needs no VPN.</p>
            <p>Code, specs and the Kiro sign-in stay on the board. KiroDesk never sees the Kiro tokens.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
