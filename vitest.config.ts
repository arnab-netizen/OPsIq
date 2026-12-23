import { defineConfig } from "vitest/config";
import path from "path";

const testWithDb = process.env.TEST_WITH_DB === "true";

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    globalSetup: ["./vitest-global-setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tests/owner-mode/**/*.test.ts"],
    exclude: [
      "**/node_modules/**",
      "**/.next/**",
      "**/*.integration.test.ts",
      "**/*.placeholder.test.ts",
      "**/__ignored_tests__/**",
      ...(testWithDb ? [] : [
        "**/runtime-proof/**",
        "**/phase-*.test.ts", // Exclude phase tests (have implicit DB dependencies via enforceRequest)
      ]),
    ],
    // DB-enabled runs share ONE database whose suites reset process-wide singletons (platform_settings "global", capacity
    // usage counted across all external-beta workspaces, global funnel counters). They are designed to run one file at a
    // time: every CI lane that runs them passes `--maxWorkers 1`. Files in the default (non-DB) run are DB-free and stay parallel.
    // Concurrency itself is still exercised inside the tests (Promise.all races against real Postgres locks).
    ...(testWithDb ? { fileParallelism: false } : {}),
    testTimeout: 60000,
    hookTimeout: 60000,
    // Filter tests: exclude DB-dependent tests unless TEST_WITH_DB=true
    ...(testWithDb ? {} : {
      testNamePattern: /^(?!.*\[db\]).*$/
    }),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
