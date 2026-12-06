/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// The Pekko server. VESPER_API_ORIGIN points the dev and preview proxies elsewhere.
const pekko = process.env.VESPER_API_ORIGIN ?? "http://127.0.0.1:8080";

// The browser reaches LiveKit directly. The dev default matches LIVEKIT_URL's default on the server.
// A deployment that previews against another LiveKit host sets VESPER_LIVEKIT_ORIGINS.
const liveKitOrigins =
  process.env.VESPER_LIVEKIT_ORIGINS ??
  "ws://127.0.0.1:7880 http://127.0.0.1:7880 ws://localhost:7880 http://localhost:7880";

// Set when VESPER_STORAGE=s3 so images, media, and uploads can use the bucket origin.
function storageSource(): string {
  const origin = (process.env.VESPER_STORAGE_ORIGIN ?? "").trim();
  if (!/^https?:\/\/[A-Za-z0-9._:-]+(?::\d+)?$/.test(origin)) return "";
  return ` ${origin}`;
}

// The React refresh preamble is an inline module script in dev only, so dev allows it by nonce.
const devNonce = "vesper-dev-refresh";

function securityHeaders(dev: boolean): Record<string, string> {
  const scriptSource = dev ? `script-src 'self' 'nonce-${devNonce}'` : "script-src 'self'";
  const devSockets = dev ? " ws://127.0.0.1:5173 ws://localhost:5173" : "";
  const storage = storageSource();
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      scriptSource,
      // LiveKit and React set inline style attributes on video and layout elements.
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob:${storage}`,
      `media-src 'self' blob:${storage}`,
      "font-src 'self'",
      `connect-src 'self'${devSockets} ${liveKitOrigins}${storage}`,
      // The service worker runs from this origin; LiveKit runs its audio worklets from blob: URLs.
      "worker-src 'self' blob:",
      "manifest-src 'self'",
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
  };
}

/**
 * The installable app. Workbox precaches the built files and serves index.html for navigations, so
 * the app starts offline and paints from IndexedDB. Nothing is cached at runtime: /api (files and
 * avatars included) and /ws always go to the network, and navigations to them are never answered
 * with the page. The worker waits for the person to accept an update (src/lib/pwa/pwa.ts).
 */
const pwa = VitePWA({
  registerType: "prompt",
  injectRegister: false,
  manifest: {
    name: "Vesper",
    short_name: "Vesper",
    description: "Rooms, messages, and calls with your contacts.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#07080d",
    theme_color: "#07080d",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  },
  workbox: {
    globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
    navigateFallback: "/index.html",
    navigateFallbackDenylist: [/^\/api(\/|$)/, /^\/ws(\/|$)/],
    runtimeCaching: [],
    cleanupOutdatedCaches: true,
    // The LiveKit chunk is about 600 kB; precache it so a call opens without a download.
    maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
  },
  devOptions: { enabled: false },
});

export default defineConfig(({ command }) => {
  const dev = command === "serve";
  return {
    plugins: [react(), tailwindcss(), pwa],
    html: dev ? { cspNonce: devNonce } : {},
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      headers: securityHeaders(true),
      proxy: {
        "/api": pekko,
        "/ws": { target: pekko, ws: true },
      },
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      headers: securityHeaders(false),
      proxy: {
        "/api": pekko,
        "/ws": { target: pekko, ws: true },
      },
    },
    build: {
      target: "es2022",
      // No source maps in the build: the server serves dist/ publicly and nothing uploads maps to
      // an error tracker. Turn on "hidden" maps together with such an upload step.
      sourcemap: false,
      // The LiveKit chunk is about 600 kB minified (170 kB gzip). It loads on demand when a call
      // needs it, or when the browser is idle after sign-in, never before the first render.
      chunkSizeWarningLimit: 700,
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.{ts,tsx}"],
    },
  };
});
