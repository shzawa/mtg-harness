import { defineConfig } from 'wxt';
import { licensePlugin } from './scripts/licenses.ts';

export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: 'MTG Harness',
    description:
      'Google Meet の離脱を確認し、自分が主催する会議にカレンダーの説明を自動投稿できます。',
    permissions: ['storage', 'identity'],
    host_permissions: ['https://www.googleapis.com/*'],
  },
  vite: () => ({
    plugins: [licensePlugin()],
    build: {
      license: { fileName: 'THIRD_PARTY_LICENSES.json' },
    },
  }),
});
