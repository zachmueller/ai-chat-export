import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/support/setup.ts'],
    // Rendered dates must not depend on the machine running the tests.
    env: { TZ: 'UTC', LANG: 'en_US.UTF-8' },
  },
});
