"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { type KiroAccount, KiroConnect } from "./KiroConnect";
import { boardCall } from "./parts";

/**
 * Shown above the conversation when the selected board has no Kiro account signed in: one button
 * opens the sign-in card. Hidden as soon as the board reports an account (or while it is unknown).
 */
export function KiroSignInBanner({ boardId, boardName, onChanged }: { boardId: string; boardName: string; onChanged?: () => void }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const check = useCallback(async () => {
    const res = await boardCall<{ account: KiroAccount }>(boardId, "kiro/auth", { method: "GET" });
    setSignedIn(res?.ok && res.data ? Boolean(res.data.account?.signed_in) : null);
  }, [boardId]);

  useEffect(() => {
    setSignedIn(null);
    void check();
  }, [check]);

  if (signedIn !== false) return null;

  return (
    <>
      <div className="kd-kiro-banner" role="status">
        <span>
          <strong>Kiro is not signed in on {boardName}.</strong> Connect a Kiro account to run Kiro here.
        </span>
        <button type="button" className="kd-btn kd-btn--primary" onClick={() => dialogRef.current?.showModal()}>
          Sign in to Kiro
        </button>
      </div>
      <dialog
        ref={dialogRef}
        className="team-dialog agents-dialog"
        aria-label={`Sign in to Kiro on ${boardName}`}
        onClose={() => void check()}
      >
        <div className="mode-bar">
          <h2 className="panel-heading">Sign in to Kiro</h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>
        <KiroConnect
          key={boardId}
          boardId={boardId}
          boardName={boardName}
          variant="panel"
          onChanged={() => {
            void check();
            onChanged?.();
          }}
        />
      </dialog>
    </>
  );
}
