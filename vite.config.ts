import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [react(), cloudflare()],
  build: {
    // Support older Android phones (Chrome 64+, e.g. Android 5–7 that no longer get updates).
    target: ["chrome64", "safari12"],
  },
});
