/**
 * The browser side of USB onboarding. The wizard talks straight to an unpaired board on the USB
 * link (a Jetson answers at 192.168.55.1) or on this machine (board-emu or a local agent). KiroDesk
 * servers are not involved until the owner confirms the Pair ID.
 */

export interface SetupStatus {
  ok: boolean;
  product: string;
  hostname: string;
  arch: string;
  name: string;
  paired: boolean;
  pair_status: "idle" | "pending" | "paired" | "expired";
  code: string | null;
  expires_in: number | null;
  error: string | null;
}

export interface FoundBoard {
  base: string;
  status: SetupStatus;
}

export const SETUP_TARGETS: string[] = (
  process.env.NEXT_PUBLIC_KIRODESK_SETUP_TARGETS || "http://192.168.55.1:8800,http://127.0.0.1:8800"
)
  .split(",")
  .map((t) => t.trim().replace(/\/$/, ""))
  .filter(Boolean);

const PROBE_MS = 2500;

/** From the HTTPS site, Chrome asks once for "local network access" before the page can reach a board. */
export function needsLocalNetworkPermission(): boolean {
  return typeof window !== "undefined" && window.location.protocol === "https:";
}

async function readSetup(base: string, init: RequestInit): Promise<SetupStatus> {
  // `targetAddressSpace` tells Chrome this is a local-network request (Local Network Access).
  const res = await fetch(`${base}/setup`, { ...init, mode: "cors", cache: "no-store", targetAddressSpace: "local" } as RequestInit);
  const body = (await res.json().catch(() => ({}))) as SetupStatus & { error?: string };
  if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `The board answered HTTP ${res.status}.`);
  return body;
}

export async function probeBoard(base: string): Promise<FoundBoard | null> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), PROBE_MS);
  try {
    const status = await readSetup(base, { method: "GET", signal: ctrl.signal });
    return status.product === "kirodesk" ? { base, status } : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Every unpaired KiroDesk board answering on the known local addresses. */
export async function findLocalBoards(): Promise<FoundBoard[]> {
  const found = await Promise.all(SETUP_TARGETS.map((base) => probeBoard(base)));
  return found.filter((row): row is FoundBoard => row !== null && !row.status.paired);
}

export async function nameBoard(base: string, name: string): Promise<SetupStatus> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 20_000);
  try {
    return await readSetup(base, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
  } finally {
    window.clearTimeout(timer);
  }
}

export function boardHost(base: string): string {
  return base.replace(/^https?:\/\//, "");
}
