"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { useEffect, useState } from "react";

/** Small pieces shared by the add-a-board wizard and the board's Kiro account card. */

const COCKPIT = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

export async function call<T>(url: string, init: RequestInit = {}): Promise<ApiEnvelope<T> | null> {
  try {
    const res = await fetch(url, { ...init, headers: { ...COCKPIT, ...(init.headers ?? {}) }, cache: "no-store" });
    return (await res.json().catch(() => null)) as ApiEnvelope<T> | null;
  } catch {
    return null;
  }
}

/** A call to one board's edge API through the BFF and the cloud relay. */
export function boardCall<T>(boardId: string, path: string, init: RequestInit = {}) {
  return call<T>(`/api/desk/${path}`, { ...init, headers: { "X-KD-Board": boardId, ...(init.headers ?? {}) } });
}

export function useCountdown(deadline: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline ? Math.max(0, Math.round((deadline - now) / 1000)) : null;
}

export function mmss(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function CodeBoxes({ code, label }: { code: string; label: string }) {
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

export function CopyButton({ text, label }: { text: string; label: string }) {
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

export function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="kd-wz-error" role="alert">
      {error}
    </p>
  ) : null;
}
