import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const polyfill = (name: string) => path.resolve(root, "node_modules", name);

// Mesh's Cardano libraries import Node's crypto. Alias those modules so the
// production bundle can run in a browser. pbkdf2 is only used if a mnemonic
// wallet is created in the page.
export default defineConfig({
  plugins: [react()],
  server: { host: "0.0.0.0", port: 5173, proxy: { "/koios": { target: "https://preprod.koios.rest", changeOrigin: true, rewrite: (path: string) => path.replace(/^\/koios/, "/api/v1") } } },
  preview: { host: "0.0.0.0", port: 5173, proxy: { "/koios": { target: "https://preprod.koios.rest", changeOrigin: true, rewrite: (path: string) => path.replace(/^\/koios/, "/api/v1") } } },
  define: { global: "globalThis" },
  resolve: {
    alias: {
      crypto: polyfill("crypto-browserify"),
      stream: polyfill("stream-browserify"),
      buffer: polyfill("buffer"),
      events: polyfill("events"),
      process: polyfill("process/browser.js"),
    },
  },
});
