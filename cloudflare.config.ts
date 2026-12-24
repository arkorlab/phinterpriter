import { defineConfig } from 'cf/config';

import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'discord-translator',
    entrypoint,
    // From this date an open outbound connection keeps a Durable Object in memory.
    compatibilityDate: '2026-10-01',
    env: {
      BOT: { type: 'durable-object', worker: 'discord-translator', exportName: 'Bot' },
    },
    exports: {
      Bot: { type: 'durable-object', storage: 'sqlite' },
    },
    // Starts the bot after a deployment, and brings it back if it ever stops.
    triggers: [{ type: 'scheduled', schedule: '* * * * *' }],
  },
});
