import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The workspace's @telflo/client and @telflo/login from their source, unbuilt, as tsconfig.json's `@telflo/source` condition has them.
  resolve: {
    alias: {
      "@telflo/client": fileURLToPath(new URL("../../packages/client/src/index.ts", import.meta.url)),
      "@telflo/login": fileURLToPath(new URL("../../packages/login/src/index.ts", import.meta.url)),
    },
  },
  test: {
    name: "mcp",
    // Unit tests beside their modules; the integration tests in tests/, on the CLI's harness (the real API on the test database).
    include: ["src/**/*.test.ts", "tests/**/*.integration.test.ts"],
    fileParallelism: false,
    globalSetup: ["../../vitest.global-setup.ts"],
    // The login package's setup: no TELFLO_* variable of the shell, a temporary config folder and HOME.
    setupFiles: ["../../vitest.setup.ts", "../../packages/login/src/testing/setup.ts"],
  },
});
