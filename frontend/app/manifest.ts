import type { MetadataRoute } from "next";
import small from "./artwork/tolleh-192.png";
import large from "./artwork/tolleh-512.png";
import maskable from "./artwork/tolleh-maskable-512.png";

// Next gives the imported PNGs content-hashed URLs. Safari uses the
// separate 180px app/apple-icon.png linked in the page metadata.

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tolleh — Backgammon for Beginners",
    short_name: "Tolleh",
    description:
      "Backgammon trainer with engine analysis, mistake review, and performance ratings.",
    start_url: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#102f2c",
    theme_color: "#102f2c",
    icons: [
      { src: small.src, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: large.src, sizes: "512x512", type: "image/png", purpose: "any" },
      // Extra space around the pieces allows circular and squircle crops.
      { src: maskable.src, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
