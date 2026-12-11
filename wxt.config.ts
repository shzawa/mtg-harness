import { defineConfig } from 'wxt';
import { licensePlugin } from './scripts/licenses.ts';

export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: 'MTG Harness',
    description:
      'Google Meet の離脱を確認し、主催する会議の予定の説明をチャットに下書きします。自動送信も選べます。',
    permissions: ['storage'],
  },
  vite: () => ({
    plugins: [licensePlugin()],
    build: {
      license: { fileName: 'THIRD_PARTY_LICENSES.json' },
    },
  }),
});
