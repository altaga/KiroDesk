/**
 * KiroDesk mark (Cockpit Grid): three modular workspace panes inside a flat cobalt blue tile —
 * a left sidebar rail, a pale-cobalt live edge-node status module, and a white command prompt pane.
 * Original artwork for this project; see docs/BRAND.md. Colours come from the --brand-* tokens.
 * Keep geometry in sync with public/brand/kirodesk-mark.svg and src/app/icon.svg.
 */
export function BrandMark({ size = 22, title = "KiroDesk" }: { size?: number; title?: string | null }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={title ? "img" : undefined}
      aria-label={title ?? undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <rect width="64" height="64" rx="18" style={{ fill: "var(--brand-tile)" }} />
      <rect x="13" y="14" width="10" height="36" rx="3.5" style={{ fill: "var(--brand-glyph)" }} />
      <rect x="27" y="14" width="24" height="16" rx="3.5" style={{ fill: "var(--brand-pane)" }} />
      <circle cx="44" cy="22" r="2.6" style={{ fill: "var(--brand-tile)" }} />
      <rect x="27" y="34" width="24" height="16" rx="3.5" style={{ fill: "var(--brand-glyph)" }} />
      <path
        d="M36 38.5 L42 42 L36 45.5"
        fill="none"
        style={{ stroke: "var(--brand-tile)" }}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
