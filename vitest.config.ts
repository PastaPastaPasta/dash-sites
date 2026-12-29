import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    // A backstop for a test that hangs. A loaded machine must not reach it.
    testTimeout: 60000,
  },
});
