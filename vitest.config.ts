import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      { test: { name: "db", include: ["tests/{integration,agent,mcp}/**/*.test.ts"], globalSetup: ["tests/support/global.ts"], testTimeout: 20_000, hookTimeout: 40_000 } },
    ],
    maxWorkers: 4,
  },
});
