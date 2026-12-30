import { defineConfig } from "vitest/config";

// Each write waits for the disk, which takes tens of milliseconds on a
// Windows CI machine, so what a test or a hook does there in many writes
// (starting a test server is dozens) needs more than Vitest's 5 and 10 s.
const slowDisk = process.platform === "win32";

export default defineConfig({
  test: slowDisk ? { testTimeout: 60_000, hookTimeout: 60_000 } : {},
});
