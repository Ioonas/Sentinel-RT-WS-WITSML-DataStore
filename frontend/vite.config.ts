import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// La API se sirve desde el mismo origen que la interfaz (nginx en producción).
// En desarrollo y en vista previa, Vite reenvía estas rutas a la API.
const backend = process.env.SENTINEL_API_URL ?? "http://localhost:8000";
const proxy = {
  "/admin-api": { target: backend, changeOrigin: false },
  "/health": { target: backend, changeOrigin: false },
};

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  server: { port: 3000, proxy },
  preview: { port: 4173, proxy },
  build: { outDir: "dist", sourcemap: false },
});
