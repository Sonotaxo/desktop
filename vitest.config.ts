import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["node_modules", "cli-tool", "out", "dist", "src/services/openExternalValidation.test.ts"],
  },
});
