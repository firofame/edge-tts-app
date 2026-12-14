// Separate from vite.config.ts so tests run in plain Node, without the Cloudflare plugin.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
