import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The workspace's @telflo/client from its source, unbuilt, as tsconfig.json's `@telflo/source` condition has it.
  resolve: { alias: { "@telflo/client": fileURLToPath(new URL("../../packages/client/src/index.ts", import.meta.url)) } },
  test: {
    name: "api",
    include: ["src/**/*.test.ts", "src/**/*.integration.test.ts"],
    fileParallelism: false,
    // Creates and migrates the test database before any worker starts; see
    // vitest.global-setup.ts for why each database-using package declares it.
    globalSetup: ["../../vitest.global-setup.ts"],
    setupFiles: ["../../vitest.setup.ts"],
  },
});
