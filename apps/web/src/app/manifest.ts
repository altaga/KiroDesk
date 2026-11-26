import type { MetadataRoute } from "next";

import tokens from "../styles/design-tokens.json";

/** Lets a phone install KiroDesk to the home screen and open it like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "KiroDesk",
    short_name: "KiroDesk",
    description: "Sovereign Kiro, controlled from anywhere. Run Kiro on your own edge boards from any browser.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: tokens.brand.chrome.$value,
    theme_color: tokens.brand.chrome.$value,
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
