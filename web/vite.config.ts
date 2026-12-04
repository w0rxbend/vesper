/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// The Pekko server. VESPER_API_ORIGIN points the dev and preview proxies elsewhere.
const pekko = process.env.VESPER_API_ORIGIN ?? "http://127.0.0.1:8080";

// The browser reaches LiveKit directly. The dev default matches LIVEKIT_URL's default on the server.
// A deployment that previews against another LiveKit host sets VESPER_LIVEKIT_ORIGINS.
const liveKitOrigins =
  process.env.VESPER_LIVEKIT_ORIGINS ??
  "ws://127.0.0.1:7880 http://127.0.0.1:7880 ws://localhost:7880 http://localhost:7880";

// The React refresh preamble is an inline module script in dev only, so dev allows it by nonce.
const devNonce = "vesper-dev-refresh";

function securityHeaders(dev: boolean): Record<string, string> {
  const scriptSource = dev ? `script-src 'self' 'nonce-${devNonce}'` : "script-src 'self'";
  const devSockets = dev ? " ws://127.0.0.1:5173 ws://localhost:5173" : "";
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
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "font-src 'self'",
      `connect-src 'self'${devSockets} ${liveKitOrigins}`,
    ].join("; "),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
  };
}

export default defineConfig(({ command }) => {
  const dev = command === "serve";
  return {
    plugins: [react(), tailwindcss()],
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
