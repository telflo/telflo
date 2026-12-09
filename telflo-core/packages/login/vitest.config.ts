import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "login",
    include: ["src/**/*.test.ts"],
    // src/testing/setup.ts keeps every run away from a real login: no TELFLO_* variable of the shell, and a temporary config folder and HOME.
    setupFiles: ["../../vitest.setup.ts", "./src/testing/setup.ts"],
  },
});
