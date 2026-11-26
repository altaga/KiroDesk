// Renders KiroDesk's raster brand assets from the SVG sources in apps/web/public/brand.
//   node scripts/render-brand.mjs
// Outputs (committed, regenerate after changing the SVGs):
//   apps/web/src/app/apple-icon.png              180x180, full-bleed tile (iOS applies its own corner mask)
//   apps/web/src/app/opengraph-image.png         1200x630 link preview
//   apps/web/public/brand/icon-192.png           PWA icon
//   apps/web/public/brand/icon-512.png           PWA icon
//   apps/web/public/brand/icon-512-maskable.png  PWA maskable icon (glyph kept inside the 80% safe zone)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "apps", "web");
const sharp = createRequire(path.join(web, "package.json"))("sharp");

const TILE = "#1d4ed8"; // --brand-tile (cobalt blue 600)
const CANVAS = "#0b0d12"; // near-black obsidian-slate canvas
const mark = readFileSync(path.join(web, "public", "brand", "kirodesk-mark.svg"), "utf8");
// Strip ONLY the full-bleed background tile so inner cockpit <rect> panes stay intact.
const glyph = mark.replace(
  /<svg[^>]*>|<\/svg>|<title>[\s\S]*?<\/title>|<!--[\s\S]*?-->|<rect\s+width="64"\s+height="64"[^>]*\/>/g,
  "",
);

const squareMark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${TILE}"/>${glyph}</svg>`;
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${TILE}"/><g transform="translate(6.4 6.4) scale(0.8)">${glyph}</g></svg>`;

async function png(svg, out, size, density = 600) {
  const info = await sharp(Buffer.from(svg), { density }).resize(size, size).png({ compressionLevel: 9 }).toFile(out);
  console.log(`wrote ${path.relative(root, out)}  ${info.width}x${info.height}  ${info.size} bytes`);
}

await png(squareMark, path.join(web, "src", "app", "apple-icon.png"), 180);
await png(mark, path.join(web, "public", "brand", "icon-192.png"), 192);
await png(mark, path.join(web, "public", "brand", "icon-512.png"), 512);
await png(maskable, path.join(web, "public", "brand", "icon-512-maskable.png"), 512);

// Link preview: mark, headline and the two ideas the product stands for.
const font = "Segoe UI, Helvetica, Arial, sans-serif";
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="aura" cx="0.16" cy="0" r="0.9">
      <stop offset="0" stop-color="#1d4ed8" stop-opacity="0.34"/>
      <stop offset="1" stop-color="#1d4ed8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="${CANVAS}"/>
  <rect width="1200" height="630" fill="url(#aura)"/>
  <g transform="translate(80 84) scale(1.5)">${mark.replace(/<svg[^>]*>|<\/svg>|<title>[\s\S]*?<\/title>|<!--[\s\S]*?-->/g, "")}</g>
  <text x="196" y="150" font-family="${font}" font-size="40" fill="#cfcad6">Kiro<tspan font-weight="700" fill="#f5f3f8">Desk</tspan></text>
  <text x="80" y="320" font-family="${font}" font-size="76" font-weight="700" fill="#f5f3f8">Sovereign Kiro.</text>
  <text x="80" y="410" font-family="${font}" font-size="76" font-weight="700" fill="#9ec5ff">Controlled from anywhere.</text>
  <text x="80" y="500" font-family="${font}" font-size="30" fill="#b9b3c4">Data sovereignty for Kiro. Your code and data stay on an edge board you control.</text>
  <text x="80" y="566" font-family="${font}" font-size="24" fill="#8f8a99">Built on the Kiro CLI · MIT license</text>
</svg>`;
const info = await sharp(Buffer.from(og), { density: 144 }).resize(1200, 630).png({ compressionLevel: 9 }).toFile(path.join(web, "src", "app", "opengraph-image.png"));
console.log(`wrote apps/web/src/app/opengraph-image.png  ${info.width}x${info.height}  ${info.size} bytes`);
