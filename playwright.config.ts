import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chrome = process.env.GITTREE_CHROME_EXECUTABLE ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
// Playwright 1.65.1 otherwise writes a full-page ARIA snapshot on failures,
// independently of the screenshot/trace settings below.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

export default defineConfig({
  testDir: "./tests/ui",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: [["line"]],
  outputDir: process.env.GITTREE_UI_OUTPUT_DIR ?? join(tmpdir(), `paseo-gittree-ui-unmanaged-${process.pid}`),
  use: {
    browserName: "chromium",
    headless: true,
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
    viewport: { width: 1440, height: 1100 },
    launchOptions: { ...(chrome && existsSync(chrome) ? { executablePath: chrome } : {}) },
    // The real host can show private provider labels outside the plugin.
    // Take explicit cropped plugin screenshots only, even on failure.
    screenshot: "off", video: "off", trace: "off",
  },
});
