"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { boardCall, CodeBoxes, CopyButton, ErrorLine, mmss, useCountdown } from "./parts";

/**
 * Sign a board's kiro-cli in to Kiro, and show which account and plan it uses.
 *
 * Used by the add-a-board wizard and by the board's Details panel, so an owner can always see and
 * change the account from the dashboard. One button opens Kiro's own sign-in page, where the account
 * is chosen once. AWS Builder ID and organisation (IAM Identity Center) accounts can instead use the
 * device flow, which needs no address to be pasted back. Right after the sign-in the plan and credits
 * are shown, so a wrong account is obvious at once.
 */

export interface KiroAccount {
  signed_in: boolean;
  email: string | null;
  provider: string | null;
  account_type: string | null;
  start_url?: string | null;
  region?: string | null;
}

interface KiroLogin {
  state: "idle" | "pending" | "succeeded" | "failed" | "expired" | "cancelled";
  /** device: code to approve; social: Kiro's sign-in page, then paste the localhost address. */
  kind?: "device" | "social";
  callback_port?: number | null;
  code: string | null;
  verification_url: string | null;
  expires_in: number | null;
  error: string | null;
}

interface KiroPlan {
  available: boolean;
  reason?: string;
  plan?: string | null;
  used?: number;
  limit?: number;
  remaining?: number;
  resets_on?: string | null;
}

type Method = "builder_id" | "identity_center" | "google";
// kiro-cli's social sign-in link is Kiro's general sign-in page: the provider is chosen there, whichever
// one the board was asked for. The API name stays "google" so boards already deployed keep working.
const KIRO_PAGE: Method = "google";

// Same rules as the board API (apps/api/app/kiro/kiro_login.py).
const START_URL_RE = /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/#-]*)?$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const ORG_STORE = "kd.kiro.org";

function isKiroPage(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && (hostname === "kiro.dev" || hostname.endsWith(".kiro.dev"));
  } catch {
    return false;
  }
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function isOrgAccount(account: KiroAccount | null): boolean {
  return Boolean(account?.start_url) || /identity|idc|sso|enterprise/i.test(account?.account_type ?? "");
}

export function accountKind(account: KiroAccount): string {
  if (isOrgAccount(account)) {
    const host = hostOf(account.start_url);
    return host ? `Organization · ${host}` : "Organization (IAM Identity Center)";
  }
  if (/builder/i.test(account.account_type ?? account.provider ?? "")) return "AWS Builder ID (personal)";
  return account.provider ?? account.account_type ?? "Kiro account";
}

function fmt(n: number): string {
  return n >= 1 ? n.toFixed(2) : n.toFixed(3);
}

export function KiroConnect({
  boardId,
  boardName,
  variant,
  onAccount,
  onChanged,
  onContinue,
  onSkip,
}: {
  boardId: string;
  boardName: string;
  variant: "wizard" | "panel";
  /** Every account the card learns about, for the wizard's summary. */
  onAccount?: (account: KiroAccount | null) => void;
  /** A sign-in finished: the board's account (and its credits) changed. */
  onChanged?: () => void;
  /** Wizard only: go on once the account is right. */
  onContinue?: () => void;
  /** Wizard only: leave Kiro for later. */
  onSkip?: () => void;
}) {
  const [account, setAccount] = useState<KiroAccount | null>(null);
  const [plan, setPlan] = useState<KiroPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [login, setLogin] = useState<KiroLogin | null>(null);
  const [loginDeadline, setLoginDeadline] = useState<number | null>(null);
  const [method, setMethod] = useState<Method | null>(null);
  const [deviceForm, setDeviceForm] = useState(false);
  const [startUrl, setStartUrl] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [replacing, setReplacing] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [unreachable, setUnreachable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loginLeft = useCountdown(loginDeadline);
  // Parents pass inline callbacks; keep them out of effect dependencies so loads do not repeat.
  const onAccountRef = useRef(onAccount);
  const onChangedRef = useRef(onChanged);
  useEffect(() => {
    onAccountRef.current = onAccount;
    onChangedRef.current = onChanged;
  });

  const remember = useCallback(
    (next: KiroAccount | null) => {
      setAccount(next);
      onAccountRef.current?.(next);
      // Offer the organisation this board (or the last board) used, so changing accounts is quick.
      if (next && isOrgAccount(next) && next.start_url) {
        setStartUrl(next.start_url);
        if (next.region) setRegion(next.region);
      }
    },
    [],
  );

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(ORG_STORE) ?? "null") as { start_url?: string; region?: string } | null;
      if (saved?.start_url && START_URL_RE.test(saved.start_url)) setStartUrl(saved.start_url);
      if (saved?.region && REGION_RE.test(saved.region)) setRegion(saved.region);
    } catch {
      // Nothing saved.
    }
  }, []);

  const loadPlan = useCallback(
    async (refresh = false) => {
      setPlanLoading(true);
      const res = await boardCall<{ usage: KiroPlan }>(boardId, `kiro/auth/usage${refresh ? "?refresh=true" : ""}`, { method: "GET" });
      setPlan(res?.ok && res.data ? res.data.usage : null);
      setPlanLoading(false);
    },
    [boardId],
  );

  const load = useCallback(async () => {
    const res = await boardCall<{ account: KiroAccount; login: KiroLogin }>(boardId, "kiro/auth", { method: "GET" });
    if (!res?.ok || !res.data) {
      setUnreachable(true);
      setError(res?.error?.message ?? "The board did not answer.");
      return;
    }
    setUnreachable(false);
    setError(null);
    remember(res.data.account);
    const pending = res.data.login.state === "pending" ? res.data.login : null;
    setLogin(pending);
    setLoginDeadline(pending ? Date.now() + (pending.expires_in ?? 600) * 1000 : null);
    if (res.data.account.signed_in) void loadPlan();
  }, [boardId, remember, loadPlan]);

  useEffect(() => {
    setAccount(null);
    setPlan(null);
    setReplacing(false);
    setMethod(null);
    setDeviceForm(false);
    void load();
  }, [load]);

  // While a sign-in waits for approval, follow it until it ends.
  useEffect(() => {
    if (login?.state !== "pending") return;
    const timer = window.setInterval(async () => {
      const res = await boardCall<{ account: KiroAccount; login: KiroLogin }>(boardId, "kiro/auth", { method: "GET" });
      if (!res?.ok || !res.data) return;
      const next = res.data.login;
      if (next.state === "pending") return;
      setLogin(next);
      setLoginDeadline(null);
      remember(res.data.account);
      if (next.state === "succeeded" && res.data.account.signed_in) {
        setReplacing(false);
        setMethod(null);
        setError(null);
        setPlan(null);
        void loadPlan(true);
        onChangedRef.current?.();
      } else {
        setError(next.error ?? "The sign-in did not complete. Start again.");
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [boardId, login?.state, remember, loadPlan]);

  const orgUrlOk = START_URL_RE.test(startUrl.trim());
  const orgRegionOk = REGION_RE.test(region.trim());
  const canSubmit = !busy && (method === "builder_id" || (method === "identity_center" && orgUrlOk && orgRegionOk));

  /** Ask the board to start a sign-in. Returns the login, or null after showing the error. */
  async function begin(chosen: Method): Promise<KiroLogin | null> {
    setBusy(true);
    setError(null);
    setMethod(chosen);
    const replace = Boolean(account?.signed_in);
    const body =
      chosen === "identity_center"
        ? { method: chosen, start_url: startUrl.trim(), region: region.trim(), replace }
        : { method: chosen, replace };
    if (chosen === "identity_center") {
      try {
        window.localStorage.setItem(ORG_STORE, JSON.stringify({ start_url: startUrl.trim(), region: region.trim() }));
      } catch {
        // Storage unavailable: nothing to remember.
      }
    }
    const res = await boardCall<{ login: KiroLogin }>(boardId, "kiro/auth/login", { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "Could not start the Kiro sign-in.");
      return null;
    }
    setLogin(res.data.login);
    setLoginDeadline(Date.now() + (res.data.login.expires_in ?? 600) * 1000);
    return res.data.login;
  }

  /** One click: start the sign-in and take the user to Kiro's page. */
  async function signInWithKiro() {
    if (busy) return;
    // The tab must open during the click or the browser blocks it; it gets its address once the board answers.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    const url = (await begin(KIRO_PAGE))?.verification_url;
    if (url && isKiroPage(url)) tab?.location.replace(url);
    else tab?.close();
  }

  async function startDevice(e: React.FormEvent) {
    e.preventDefault();
    if (canSubmit && method) await begin(method);
  }

  async function finishSocial(e: React.FormEvent) {
    e.preventDefault();
    if (!callbackUrl.trim()) return;
    setBusy(true);
    setError(null);
    const res = await boardCall<{ login: KiroLogin }>(boardId, "kiro/auth/login/callback", {
      method: "POST",
      body: JSON.stringify({ url: callbackUrl.trim() }),
    });
    setBusy(false);
    if (!res?.ok || !res.data) {
      setError(res?.error?.message ?? "The sign-in could not be finished.");
      return;
    }
    setCallbackUrl("");
    const next = res.data.login;
    if (next.state !== "pending") {
      setLogin(next);
      setLoginDeadline(null);
      void load();
      if (next.state === "succeeded") onChangedRef.current?.();
      else setError(next.error ?? "Kiro did not complete the sign-in. Start again.");
    }
  }

  async function cancel() {
    await boardCall(boardId, "kiro/auth/login/cancel", { method: "POST", body: "{}" });
    setLogin(null);
    setLoginDeadline(null);
    void load();
  }

  const loginUrl = login?.verification_url && /^https:\/\//.test(login.verification_url) ? login.verification_url : null;
  const social = login?.state === "pending" && login.kind === "social";
  const pending = login?.state === "pending" && (Boolean(login.code) || social);
  const connected = Boolean(account?.signed_in) && !replacing && !pending;
  const showForm = Boolean(account) && !pending && (!account?.signed_in || replacing);
  const freePlan = Boolean(plan?.available && /free/i.test(plan.plan ?? ""));

  if (unreachable) {
    return (
      <div className={`kd-kiro kd-kiro--${variant}`}>
        <ErrorLine error={error} />
        <div className="kd-wz-actions">
          <button type="button" className="kd-btn" onClick={() => void load()}>
            Try again
          </button>
          {onSkip ? (
            <button type="button" className="kd-btn kd-btn--primary" onClick={onSkip}>
              Skip for now
            </button>
          ) : (
            <span />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`kd-kiro kd-kiro--${variant}`}>
      {!account && (
        <p className="kd-wz-wait" aria-live="polite">
          <span className="kd-wz-pulse" aria-hidden="true" />
          Checking {boardName}&apos;s Kiro account…
        </p>
      )}

      {connected && account && (
        <>
          <div className="kd-wz-success">
            <span className="kd-wz-success-icon" aria-hidden="true">
              ✓
            </span>
            <strong>{account.email}</strong>
            <span>{accountKind(account)}</span>
          </div>
          <p className="kd-kiro-plan" aria-live="polite">
            {planLoading && !plan
              ? "Reading the plan and credits from Kiro…"
              : plan?.available && plan.limit != null && plan.remaining != null
                ? `${plan.plan ?? "Kiro"} plan · ${fmt(plan.remaining)} of ${plan.limit} credits left${plan.resets_on ? ` · resets ${plan.resets_on}` : ""}`
                : "Kiro did not report a plan for this account."}
          </p>
          {freePlan && (
            <p className="kd-kiro-warn" role="status">
              This account is on Kiro&apos;s free plan. If you pay for Kiro Pro through your organization, that is a different
              account: choose <strong>Use another account</strong>, then <strong>Use AWS Builder ID or an organization</strong>.
            </p>
          )}
        </>
      )}

      {showForm && !deviceForm && (
        <div className="kd-kiro-form">
          <p className="kd-wz-fine">
            {account?.signed_in
              ? `Signing in again replaces ${account.email} on ${boardName}.`
              : `Sign ${boardName} in on Kiro's own page and choose your account there.`}
          </p>
          <div className="kd-wz-inline">
            <button type="button" className="kd-btn kd-btn--primary" onClick={() => void signInWithKiro()} disabled={busy}>
              {busy ? "Opening Kiro…" : "Sign in with Kiro"}
            </button>
          </div>
          <div className="kd-wz-inline">
            <button
              type="button"
              className="kd-link-btn"
              onClick={() => {
                setDeviceForm(true);
                setMethod(null);
                setError(null);
              }}
              disabled={busy}
            >
              Use AWS Builder ID or an organization
            </button>
          </div>
          <ErrorLine error={error} />
          <div className="kd-wz-actions">
            {replacing ? (
              <button
                type="button"
                className="kd-btn"
                onClick={() => {
                  setReplacing(false);
                  setError(null);
                }}
              >
                Keep current account
              </button>
            ) : onSkip ? (
              <button type="button" className="kd-btn" onClick={onSkip}>
                Skip for now
              </button>
            ) : (
              <span />
            )}
            <span />
          </div>
        </div>
      )}

      {showForm && deviceForm && (
        <form onSubmit={(e) => void startDevice(e)} noValidate className="kd-kiro-form">
          <fieldset className="kd-wz-choices">
            <legend className="kd-kiro-legend">Which account should {boardName} use?</legend>
            <label className="kd-wz-choice" data-on={method === "identity_center"}>
              <input type="radio" name={`kiro-method-${variant}`} checked={method === "identity_center"} onChange={() => setMethod("identity_center")} />
              <span>
                <strong>Organization</strong>
                <small>Kiro Pro through your company&apos;s IAM Identity Center. You need its start URL.</small>
              </span>
            </label>
            <label className="kd-wz-choice" data-on={method === "builder_id"}>
              <input type="radio" name={`kiro-method-${variant}`} checked={method === "builder_id"} onChange={() => setMethod("builder_id")} />
              <span>
                <strong>AWS Builder ID</strong>
                <small>A personal account. Free plan unless you bought Kiro Pro with this Builder ID.</small>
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
                  autoComplete="url"
                  aria-invalid={startUrl.trim() !== "" && !orgUrlOk}
                />
                {startUrl.trim() !== "" && !orgUrlOk && <small>Use the https:// start URL your organization gave you.</small>}
              </label>
              <label className="kd-wz-field">
                <span>Region</span>
                <input
                  className="input mono"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  spellCheck={false}
                  aria-invalid={!orgRegionOk}
                />
                {!orgRegionOk && <small>For example us-east-1.</small>}
              </label>
            </div>
          )}

          <ErrorLine error={error} />
          <div className="kd-wz-actions">
            <button
              type="button"
              className="kd-btn"
              onClick={() => {
                setDeviceForm(false);
                setMethod(null);
                setError(null);
              }}
            >
              Back
            </button>
            <button type="submit" className="kd-btn kd-btn--primary" disabled={!canSubmit}>
              {busy ? "Starting…" : method ? "Connect Kiro" : "Choose an account type"}
            </button>
          </div>
        </form>
      )}

      {social && (
        <form onSubmit={(e) => void finishSocial(e)} noValidate className="kd-kiro-form">
          <p className="kd-wz-meta" aria-live="polite">
            {loginLeft !== null && loginLeft > 0 ? `Finish within ${mmss(loginLeft)}` : "Waiting for the sign-in"}
          </p>
          <ol className="kd-wz-howto">
            <li>On Kiro&apos;s sign-in page, choose Google or GitHub and sign in.</li>
            <li>
              Your browser then goes to a page that does not load (
              <code>http://localhost:{login?.callback_port ?? "…"}/…</code>). That is expected.
            </li>
            <li>Copy the whole address from the address bar and paste it below.</li>
          </ol>
          <div className="kd-wz-inline">
            {loginUrl && (
              <a className="kd-btn kd-btn--primary" href={loginUrl} target="_blank" rel="noopener noreferrer">
                Open sign-in page
              </a>
            )}
          </div>
          <label className="kd-wz-field">
            <span>Address your browser ended on</span>
            <input
              className="input mono"
              value={callbackUrl}
              placeholder={`http://localhost:${login?.callback_port ?? 3128}/?code=…`}
              onChange={(e) => setCallbackUrl(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <ErrorLine error={error} />
          <div className="kd-wz-actions">
            <button type="button" className="kd-btn" onClick={() => void cancel()}>
              Cancel sign-in
            </button>
            <button type="submit" className="kd-btn kd-btn--primary" disabled={busy || !callbackUrl.trim()}>
              {busy ? "Finishing…" : "Finish sign-in"}
            </button>
          </div>
        </form>
      )}

      {pending && !social && login?.code && (
        <>
          <CodeBoxes code={login.code} label="Kiro sign-in code" />
          <p className="kd-wz-meta" aria-live="polite">
            {loginLeft !== null && loginLeft > 0 ? `Approve within ${mmss(loginLeft)}` : "Waiting for approval"}
          </p>
          <ol className="kd-wz-howto">
            <li>Open the sign-in page{hostOf(loginUrl) ? ` (${hostOf(loginUrl)})` : ""}.</li>
            <li>Check that it shows the same code.</li>
            <li>
              {method === "builder_id" || (!method && !isOrgAccount(account))
                ? "Sign in with your AWS Builder ID and approve."
                : "Sign in with your organization account and approve."}{" "}
              This page continues on its own.
            </li>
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
            <button type="button" className="kd-btn" onClick={() => void cancel()}>
              Cancel sign-in
            </button>
            <span />
          </div>
        </>
      )}

      {connected && (
        <div className="kd-wz-actions">
          <button
            type="button"
            className="kd-btn"
            onClick={() => {
              setReplacing(true);
              setDeviceForm(false);
              setMethod(null);
              setLogin(null);
              setError(null);
            }}
          >
            Use another account
          </button>
          {onContinue ? (
            <button type="button" className="kd-btn kd-btn--primary" onClick={onContinue}>
              Continue
            </button>
          ) : (
            <button type="button" className="kd-btn" onClick={() => void loadPlan(true)} disabled={planLoading}>
              {planLoading ? "Checking…" : "Refresh credits"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
