import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'server', include: ['shared/test/**/*.test.ts', 'server/test/**/*.test.ts'] } },
      { test: { name: 'client', include: ['client/test/**/*.test.{ts,tsx}'], environment: './client/test/environment.ts', testTimeout: 20_000 } },
    ],
    coverage: { include: ['shared/src/**', 'server/src/**', 'client/src/**'], reporter: ['text'] },
  },
});
