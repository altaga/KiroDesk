# KiroDesk brand guide

KiroDesk is an upgrade of Kiro for data sovereignty: Sovereign Kiro, controlled from anywhere. Its
identity is deliberately its own: a cobalt-blue-on-obsidian visual language built around the Cockpit Grid
mark, wordmark and typography below — all original to this project.

> KiroDesk is an independent project and is not affiliated with, endorsed by, or sponsored by
> Amazon or the Kiro team. "Kiro" is referenced only to describe compatibility. The official Kiro
> logo and the proprietary typefaces on kiro.dev are Amazon's property and are **not** used here.
> Kiro publishes no brand or press-kit guidance, so ask them before using their marks.

## Logo

The mark (**Cockpit Grid**) is three modular workspace panes inside one flat cobalt blue tile (`#1d4ed8` / `--brand-tile`):
a solid white left sidebar rail, a pale-cobalt (`#d8e6ff` / `--brand-pane`) top-right edge-node status module
with a live indicator dot, and a white bottom-right operator command pane with a prompt chevron. Together
they read as a control desk at a glance down to favicon size. Flat colour only: no gradient, sheen, or blur.

| Asset | Use |
|---|---|
| `apps/web/public/brand/kirodesk-mark.svg` | Primary mark (cobalt blue tile). App icon, avatars, social. |
| `apps/web/public/brand/kirodesk-mark-mono.svg` | Single colour via `currentColor` with transparent cutouts. Print, embossing, tinted UI. |
| `apps/web/public/brand/kirodesk-mark-3d.svg` | CAD / 3D-print two-layer badge in `mm` (4 closed paths, 41 vertices, zero strokes). |
| `apps/web/public/brand/kirodesk-mark-3d-relief.svg` | Flush `38×36 mm` case-lid emboss/deboss/inlay panes only (3 closed paths, 33 vertices). |
| `apps/web/public/brand/kirodesk-lockup-dark.svg` | Mark + wordmark for dark backgrounds. |
| `apps/web/public/brand/kirodesk-lockup-light.svg` | Mark + wordmark for light backgrounds. |
| `apps/web/src/components/BrandMark.tsx` | The same mark as a React component. |
| `apps/web/src/app/icon.svg` | Favicon (served automatically by Next.js). |
| `apps/web/src/app/apple-icon.png` | iOS home-screen icon (full-bleed tile; iOS applies its own corner mask). |
| `apps/web/public/brand/icon-192.png`, `icon-512.png`, `icon-512-maskable.png` | Installable web app icons (`app/manifest.ts`). The maskable one keeps the panes inside the 80 % safe zone. |
| `apps/web/src/app/opengraph-image.png` | 1200×630 link preview used when the address is shared. |
| `scripts/render-brand.mjs` | Regenerates every PNG above from the SVGs: `node scripts/render-brand.mjs`. |

Keep the geometry identical across these files. If you change one, change them all.

### Clear space and size
- Keep clear space of at least **one rail width** (10 units on the 64-unit grid, ~16 % of the tile) on every side.
- Minimum size: **16 px** for the tile, **88 px** wide for the lockup.

### Do
- Use the cobalt blue tile on dark or light surfaces; use the mono mark when colour is not possible.
- Set the wordmark in **DM Mono Medium**, sentence-case product name `KiroDesk`, tracking `-0.01em`.

### Don't
- Recolour the tile, add outlines or shadows, rotate, stretch, or rearrange the cockpit panes.
- Place the mark on busy imagery or on a background close to its own cobalt blue.
- Combine it with, or imitate, any third-party logo.

## Colour

Authored in OKLCH, mirrored into `tokens.css` and `design-tokens.json` (W3C DTCG). Never use primitives
directly in components: use the semantic or `--brand-*` aliases.

| Token | OKLCH | Role |
|---|---|---|
| `--p-blue-600` (`--brand-tile`) | `oklch(0.488 0.217 264)` | Cobalt brand mark tile and CTA hover (6.7:1 with white) |
| `--p-blue-500` (`--accent`) | `oklch(0.515 0.215 263)` | Primary UI accent and buttons (~5.9:1 with white) |
| `--p-blue-400` (`--focus-ring`) | `oklch(0.66 0.185 259)` | Links and focus ring on dark surfaces |
| `--p-blue-100` (`--brand-pane`) | `oklch(0.92 0.04 258)` | Pale cobalt edge-node status pane inside the mark |
| `--p-neutral-1000` | `oklch(0.13 0.008 258)` | Canvas (near-black obsidian-slate) |
| `--p-neutral-900` | `oklch(0.207 0.015 258)` | Rails, topbar, cards |
| `--p-green-400` | `oklch(0.771 0.174 155)` | Success, online |
| `--p-amber-400` | `oklch(0.86 0.165 97)` | Needs your attention (approvals) |
| `--p-crimson-400` | `oklch(0.656 0.217 19)` | Failure, destructive actions |

Rules of use: one accent (cobalt blue). Green means "working", never decoration. Amber is reserved for
human-in-the-loop moments. Contrast must stay at WCAG 2.2 AA or better.

## Typography

- **Interface:** Inter (self-hosted via `next/font`).
- **Brand, headings, telemetry labels:** DM Mono (self-hosted via `next/font`).
- **Code and paths:** the system monospace stack.

## Shape

Concentric radii: inner 4 px, base 6 px, outer 10 px. Hairline 1 px borders tinted slate-blue; depth comes
from layered surfaces, not heavy shadows. Motion uses `transform` and `opacity` only and respects
`prefers-reduced-motion`.

## Voice

Plain, precise and calm. Say what happened, what it cost, and what the operator decides next.
Never imply an action is safe without saying who approved it.
