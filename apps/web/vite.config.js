import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { securityHeadersFor } from "./securityHeaders.js";

/**
 * The production build is served with the production security headers, chosen per path (the
 * order page's policy allows Razorpay's inline styles; every other page's does not). The dev server
 * gets none: React's hot reload needs inline scripts. Phase 10's proxy serves the same headers by
 * the same rule (securityHeaders.js).
 */
const securityHeaders = () => ({
  name: "security-headers",
  configurePreviewServer(server) {
    server.middlewares.use((req, res, next) => {
      const { pathname } = new URL(req.url, "http://localhost");
      for (const [name, value] of Object.entries(securityHeadersFor(pathname))) {
        res.setHeader(name, value);
      }
      next();
    });
  },
});

export default defineConfig(({ command, mode }) => {
  // Development-only text (the demo staff account in the event editor) is kept only in
  // development mode, so a bundle built in any other mode is never a production bundle.
  if (command === "build" && mode !== "production") {
    throw new Error(
      `Refusing to build in "${mode}" mode: only production builds are allowed (development-only ` +
        "text such as demo account names would be kept). Use the dev server for development.",
    );
  }
  return {
    plugins: [react(), tailwindcss(), securityHeaders()],
    // No source maps in production builds: they would publish the original source, including the
    // development-only text Vite strips from the bundle (checked by test/productionBuild.test.js).
    // Fonts are never inlined as data: URIs (Vite inlines small files by default), so the CSP can
    // keep font-src to 'self'.
    build: {
      sourcemap: false,
      assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    },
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
  };
});
