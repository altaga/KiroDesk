/**
 * Client-side holder for the board (edge node) and project the operator is working in.
 * Proxied requests send the board as `X-KD-Board` (validated by the BFF) and the project as a
 * `project` query/body field (validated by the edge API against what exists on that board).
 */
let activeBoard: string | null = null;
let activeProject = "default";

export function setActiveBoard(id: string | null): void {
  activeBoard = id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

export function setActiveProject(id: string | null): void {
  activeProject = id && /^(default|[a-z0-9][a-z0-9-]{1,39})$/.test(id) ? id : "default";
}

export function getActiveProject(): string {
  return activeProject;
}

export function boardHeaders(): Record<string, string> {
  return activeBoard ? { "X-KD-Board": activeBoard } : {};
}

/** Append the active project to endpoints that are project-scoped on the edge API. */
export function withProject(path: string): string {
  if (activeProject === "default") return path;
  return `${path}${path.includes("?") ? "&" : "?"}project=${encodeURIComponent(activeProject)}`;
}
