"use client";

import type { ApiEnvelope } from "@kiro-desk/shared";
import { useRef, useState } from "react";

import { boardHeaders } from "@/lib/board";

/**
 * App preview: the board opens an app served on its loopback (for example Vite on port 5173) in its
 * own headless Chromium and sends back one screenshot plus the page's console errors. Only ports the
 * board allows can be opened, and the page cannot reach anything but its own origin.
 */

interface Capture {
  url: string;
  title: string;
  width: number;
  height: number;
  image: string;
  errors: string[];
}

export function AppPreview() {
  const [port, setPort] = useState("5173");
  const [path, setPath] = useState("/");
  const [shot, setShot] = useState<Capture | null>(null);
  const [takenAt, setTakenAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  async function capture() {
    setLoading(true);
    setError(null);
    const query = new URLSearchParams({ port: port.trim(), path: path.trim() || "/", width: "1280", height: "800" });
    const res = await fetch(`/api/desk/edge/preview?${query}`, { cache: "no-store", headers: boardHeaders() }).catch(() => null);
    if (res?.status === 401) window.location.assign("/login");
    const json = (await res?.json().catch(() => null)) as ApiEnvelope<Capture> | null;
    setLoading(false);
    if (!json?.ok || !json.data) {
      setError(json?.error?.message ?? "The board could not open the app.");
      return;
    }
    setShot(json.data);
    setTakenAt(new Date().toLocaleTimeString());
  }

  const src = shot ? `data:image/jpeg;base64,${shot.image}` : null;

  return (
    <>
      <header>
        <h3>App preview</h3>
        <span>{takenAt ? `taken ${takenAt}` : "on the board"}</span>
      </header>

      <form
        className="kd-fx-toolbar kd-pv-form"
        onSubmit={(e) => {
          e.preventDefault();
          void capture();
        }}
      >
        <label>
          <span className="sr-only">Port</span>
          <span aria-hidden="true">127.0.0.1:</span>
          <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" aria-label="Port" />
        </label>
        <input value={path} onChange={(e) => setPath(e.target.value.slice(0, 200))} aria-label="Path" className="kd-pv-path" />
        <button type="submit" className="kd-btn kd-btn--primary" disabled={loading || !port}>
          {loading ? "Loading…" : shot ? "Refresh" : "Show app"}
        </button>
      </form>

      {error && (
        <p className="kd-error" role="alert">
          {error}
        </p>
      )}

      {loading && !shot && <p className="kd-empty-note">Opening the app on the board…</p>}

      {src && shot && (
        <div className="kd-pv-shot" data-loading={loading ? "true" : undefined}>
          <button type="button" className="kd-pv-image" onClick={() => dialogRef.current?.showModal()} aria-label="Expand the preview">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={`Screenshot of ${shot.title || shot.url}`} width={shot.width} height={shot.height} />
          </button>
          <div className="kd-pv-meta">
            <code>{shot.url}</code>
            <button type="button" className="kd-link-btn" onClick={() => dialogRef.current?.showModal()}>
              Expand
            </button>
          </div>
          {shot.errors.length > 0 && (
            <div className="kd-pv-errors" role="status">
              <strong>Console errors ({shot.errors.length})</strong>
              <ul>
                {shot.errors.map((line, i) => (
                  <li key={i}>
                    <code>{line}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <dialog ref={dialogRef} className="kd-pv-dialog" aria-label="App preview" onClick={(e) => e.target === dialogRef.current && dialogRef.current?.close()}>
        <div className="kd-pv-dialog-bar">
          <code>{shot?.url}</code>
          <span className="kd-fx-actions">
            <button type="button" className="kd-btn kd-btn--primary" disabled={loading} onClick={() => void capture()}>
              {loading ? "Loading…" : "Refresh"}
            </button>
            <button type="button" className="kd-btn" onClick={() => dialogRef.current?.close()}>
              Close
            </button>
          </span>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src && <img src={src} alt="App preview, large" />}
        {shot && shot.errors.length > 0 && (
          <ul className="kd-pv-errors">
            {shot.errors.map((line, i) => (
              <li key={i}>
                <code>{line}</code>
              </li>
            ))}
          </ul>
        )}
      </dialog>
    </>
  );
}
