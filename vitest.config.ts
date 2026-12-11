import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'release',
          environment: 'node',
          include: [
            'tests/release.test.ts',
            'tests/licenses.test.ts',
            'tests/check-actions.test.ts',
            'tests/pr-preview.test.ts',
            'tests/build-plan.test.ts',
            'tests/calendar-agenda.test.ts',
            'tests/calendar-auth.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['tests/e2e.test.ts', 'tests/host-agenda.e2e.test.ts'],
          fileParallelism: false,
          expect: { poll: { timeout: 5_000 } },
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
