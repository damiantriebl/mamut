/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { realpathSync } from "fs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// VS Code abre la carpeta como "c:" y Node la resuelve como "C:": con las dos
// formas a la vez, Vitest se carga dos veces y no encuentra los tests.
const root = realpathSync.native(__dirname);

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  root,
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.join(root, "src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 5173,
    // Si el puerto está ocupado, Tauri abriría otra aplicación en su lugar.
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },

  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
}));
