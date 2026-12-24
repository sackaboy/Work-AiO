import { defineConfig } from "vitest/config";

export default defineConfig({
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true
  },
  build: {
    rollupOptions: { input: ["index.html", "cli.html", "notes.html"] }
  },
  test: {
    include: ["src/**/*.test.ts"],
    // Fixed zone (UTC+07:00, no DST) so local <-> UTC conversions are deterministic.
    env: { TZ: "Asia/Ho_Chi_Minh" }
  }
});
