import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
    plugins: [react(), tailwindcss()],
    build: { target: "es2022" },
    worker: { format: "es" },
    // `pnpm dev` here plus `pnpm dev` in ../worker
    server: { proxy: { "/api": "http://localhost:8787" } },
});
