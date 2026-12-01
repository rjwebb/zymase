// The zymase ui app (ui/src/), built to ui/dist/ by `pnpm run build:ui` and
// served by `zymase ui` (lib/ui-server.mjs). `pnpm run dev:ui` serves it with
// Vite and proxies /api to a running `zymase ui` on ZYMASE_UI_PORT (4747).
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  build: { outDir: path.join(root, "dist"), emptyOutDir: true },
  server: {
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.ZYMASE_UI_PORT ?? "4747"}`,
        changeOrigin: true,
      },
    },
  },
});
