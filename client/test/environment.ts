import { builtinEnvironments, type Environment } from 'vitest/runtime';

/** A browser page for React, with modules loaded as Node loads them, so tests can run the real API beside it. */
export default {
  ...builtinEnvironments.jsdom,
  name: 'jsdom-with-server',
  viteEnvironment: 'ssr',
} satisfies Environment;
