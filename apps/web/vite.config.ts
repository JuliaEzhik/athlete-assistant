import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  envDir: "../..",
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "chaos/*.jpg", "mascots/**/*.bexode"],
      manifest: {
        name: "Chief — AI Chief of Staff",
        short_name: "Chief",
        description: "One calendar, inbox triage, and meeting briefs — she decides.",
        theme_color: "#5176f9",
        background_color: "#f7f8fc",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        icons: [
          {
            src: "/icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,jpg,png,woff2,bexode}"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: "/index.html",
      },
    }),
  ],
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  server: { host: true, port: 5173 },
});
