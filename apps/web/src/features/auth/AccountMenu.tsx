"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

import { ChevronIcon, LogoutIcon, UserIcon, UsersIcon } from "@/components/Icons";
import type { SessionUser } from "@/lib/auth-constants";

interface TeamUser {
  id: string;
  email: string;
  role: "owner" | "member";
  status: "active" | "disabled";
  created_at: string;
  last_login_at: string | null;
}

interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { message?: string };
}

const HEADERS = { "Content-Type": "application/json", "X-Requested-With": "KiroDesk-Cockpit" };

export function AccountMenu({ user }: { user: SessionUser }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const accountRef = useRef<HTMLDialogElement>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [accountNotice, setAccountNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const displayName = user.email.split("@")[0] || user.email;
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [invite, setInvite] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadUsers = useCallback(async () => {
    const res = await fetch("/api/auth/users", { cache: "no-store" });
    const json = (await res.json().catch(() => null)) as Envelope<{ users: TeamUser[] }> | null;
    if (json?.ok && json.data) setUsers(json.data.users);
    else setNotice(json?.error?.message ?? "Could not load the team.");
  }, []);

  async function openTeam() {
    setNotice(null);
    setInvite(null);
    dialogRef.current?.showModal();
    await loadUsers();
  }

  async function createInvite() {
    setBusy(true);
    setNotice(null);
    const res = await fetch("/api/auth/invites", { method: "POST", headers: HEADERS, body: "{}" });
    const json = (await res.json().catch(() => null)) as Envelope<{ code: string; expires_in_hours: number }> | null;
    setBusy(false);
    if (json?.ok && json.data) {
      setInvite(`${json.data.code}  (valid ${json.data.expires_in_hours} h, single use)`);
    } else {
      setNotice(json?.error?.message ?? "Could not create the invitation.");
    }
  }

  async function copyInvite() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.split(" ")[0]);
      setNotice("Invitation code copied.");
    } catch {
      setNotice("Copy failed — select the code and copy it manually.");
    }
  }

  async function setStatus(target: TeamUser) {
    setBusy(true);
    setNotice(null);
    const next = target.status === "active" ? "disabled" : "active";
    const res = await fetch("/api/auth/users", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ user_id: target.id, status: next }),
    });
    const json = (await res.json().catch(() => null)) as Envelope<unknown> | null;
    setBusy(false);
    if (!json?.ok) setNotice(json?.error?.message ?? "Could not update the user.");
    await loadUsers();
  }

  function openAccount() {
    setCurrentPassword("");
    setNewPassword("");
    setNewEmail("");
    setAccountNotice(null);
    accountRef.current?.showModal();
  }

  async function saveAccount(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setAccountNotice(null);
    const res = await fetch("/api/auth/account", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        current_password: currentPassword,
        ...(newPassword ? { new_password: newPassword } : {}),
        ...(newEmail.trim() ? { new_email: newEmail.trim() } : {}),
      }),
    });
    const json = (await res.json().catch(() => null)) as Envelope<{ user: { email: string } }> | null;
    setBusy(false);
    if (!json?.ok) {
      setAccountNotice({ ok: false, text: json?.error?.message ?? "Could not update the account." });
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setNewEmail("");
    setAccountNotice({
      ok: true,
      text: newPassword ? "Saved. Your other sessions were signed out." : "Saved.",
    });
    if (newEmail.trim()) window.setTimeout(() => window.location.reload(), 900);
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST", headers: HEADERS, body: "{}" }).catch(() => null);
    window.location.assign("/login");
  }

  return (
    <>
      <div className="kd-user" ref={menuRef}>
        <button
          type="button"
          className="kd-user-chip"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={`Signed in as ${user.email}`}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span className="kd-avatar" aria-hidden="true">
            {displayName.slice(0, 1).toUpperCase()}
          </span>
          <span className="kd-user-text">
            <strong>{displayName}</strong>
            <span>{user.role === "owner" ? "Owner" : "Member"}</span>
          </span>
          <span className="kd-user-chevron" data-open={menuOpen} aria-hidden="true">
            <ChevronIcon />
          </span>
        </button>
        {menuOpen && (
          <div className="kd-menu" role="menu" aria-label="Account">
            <p className="kd-menu-head">{user.email}</p>
            {user.role === "owner" && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void openTeam();
                }}
              >
                <UsersIcon />
                Team and invitations
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                openAccount();
              }}
            >
              <UserIcon />
              Account settings
            </button>
            <button type="button" role="menuitem" className="kd-menu-danger" onClick={() => void signOut()}>
              <LogoutIcon />
              Sign out
            </button>
          </div>
        )}
      </div>

      <dialog ref={accountRef} className="team-dialog" aria-labelledby="account-title">
        <div className="mode-bar">
          <h2 id="account-title" className="panel-heading" style={{ margin: 0 }}>
            Account
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => accountRef.current?.close()}>
            Close
          </button>
        </div>
        <form method="post" action="/" className="auth-form" onSubmit={(e) => void saveAccount(e)}>
          <p className="kv-label">Signed in as {user.email}. Enter current password to save.</p>
          <div className="field-group">
            <label htmlFor="acct-current" className="kv-label">
              Current password
            </label>
            <input
              id="acct-current"
              className="input"
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label htmlFor="acct-new-password" className="kv-label">
              New password (12 characters or more, optional)
            </label>
            <input
              id="acct-new-password"
              className="input"
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label htmlFor="acct-new-email" className="kv-label">
              New email (optional)
            </label>
            <input
              id="acct-new-email"
              className="input"
              type="email"
              autoComplete="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
            />
          </div>
          {accountNotice && (
            <div role={accountNotice.ok ? "status" : "alert"} className="alert-inline">
              {accountNotice.text}
            </div>
          )}
          <button type="submit" className="btn btn--primary" disabled={busy || !currentPassword || (!newPassword && !newEmail.trim())}>
            Save changes
          </button>
        </form>
      </dialog>

      <dialog ref={dialogRef} className="team-dialog" aria-labelledby="team-title">
        <div className="mode-bar">
          <h2 id="team-title" className="panel-heading" style={{ margin: 0 }}>
            Team
          </h2>
          <button type="button" className="btn btn--subtle" onClick={() => dialogRef.current?.close()}>
            Close
          </button>
        </div>

        <p className="kv-label">Single-use invite codes. Owners manage boards and project files.</p>

        <div className="team-actions">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void createInvite()}>
            Create invitation
          </button>
          {invite && (
            <div className="invite-box">
              <code className="mono">{invite}</code>
              <button type="button" className="btn btn--subtle" onClick={() => void copyInvite()}>
                Copy code
              </button>
            </div>
          )}
        </div>

        {notice && (
          <div role="status" className="alert-inline">
            {notice}
          </div>
        )}

        <ul className="team-list">
          {users.map((member) => (
            <li key={member.id} className="team-row">
              <div>
                <div className="mono">{member.email}</div>
                <div className="kv-label">
                  {member.role} · {member.status}
                  {member.last_login_at ? ` · last sign-in ${member.last_login_at} UTC` : " · never signed in"}
                </div>
              </div>
              {member.role !== "owner" && (
                <button type="button" className="btn btn--subtle" disabled={busy} onClick={() => void setStatus(member)}>
                  {member.status === "active" ? "Disable" : "Enable"}
                </button>
              )}
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
