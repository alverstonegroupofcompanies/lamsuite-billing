import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiTarget = env.VITE_API_BASE_URL || "http://127.0.0.1:8000";

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    // Oldest supported WebViews: WebView2 109 (Windows 7/8/8.1) and Safari 15
    // (macOS 10.15+). Keep in step with "browserslist" in package.json and with
    // src/lib/platform/polyfills.ts.
    build: {
      target: ["chrome109", "safari15"],
      cssTarget: ["chrome109", "safari15"],
    },
    clearScreen: false,
    test: {
      environment: "node",
      environmentMatchGlobs: [
        ["**/*.test.tsx", "jsdom"],
        ["**/*.dom.test.ts", "jsdom"],
      ],
      setupFiles: ["./src/test/setup.ts"],
      restoreMocks: true,
      testTimeout: 20000,
      hookTimeout: 30000,
      // Beyond four workers the jsdom suites starve on a many-core host: a click
      // lands on a row React is about to replace, and the add is silently lost.
      maxWorkers: 4,
    },
  };
});
