import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { SECURITY_HEADERS } from "./securityHeaders.js";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // No source maps in production builds: they would publish the original source, including the
  // development-only text Vite strips from the bundle (checked by test/productionBuild.test.js).
  // Fonts are never inlined as data: URIs (Vite inlines small files by default), so the CSP can keep
  // font-src to 'self'.
  build: {
    sourcemap: false,
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
  // The production build is served with the production security headers, CSP included. The dev server
  // is not: React's hot reload needs inline scripts. Phase 10's proxy serves the same headers.
  preview: { headers: SECURITY_HEADERS },
  server: {
    port: 5173,
    // Same-origin in dev: cookies and CSRF work without any CORS configuration.
    proxy: {
      "/api": { target: process.env.VITE_API_URL || "http://localhost:4000", changeOrigin: true },
      // Live seat updates. ws: true also forwards the WebSocket upgrade, not just HTTP polling.
      "/socket.io": {
        target: process.env.VITE_API_URL || "http://localhost:4000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  test: { environment: "node" },
});
