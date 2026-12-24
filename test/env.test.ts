import { describe, expect, it } from 'vitest';

import { settingsOf } from '../src/env.ts';

const REQUIRED = {
  DISCORD_BOT_TOKEN: 'token',
  DISCORD_GUILD_ID: '1',
  GCP_PROJECT_ID: 'my-project',
  GCP_WIF_PROVIDER: '//iam.googleapis.com/projects/1/x',
};

describe('settingsOf', () => {
  it('has a small budget and no terms unless told otherwise', () => {
    expect(settingsOf(REQUIRED)).toMatchObject({ usdPerDay: 1, keepTerms: [] });
    expect(
      settingsOf({ ...REQUIRED, MAX_USD_PER_DAY: '2.5', KEEP_TERMS: 'Arkor, Next.js,' }),
    ).toMatchObject({ usdPerDay: 2.5, keepTerms: ['Arkor', 'Next.js'] });
  });

  it('names every setting that is missing', () => {
    expect(() => settingsOf({ ...REQUIRED, DISCORD_BOT_TOKEN: ' ', GCP_PROJECT_ID: '' })).toThrow(
      'DISCORD_BOT_TOKEN, GCP_PROJECT_ID',
    );
  });

  it.each(['', 'ten', '0', '-1', 'Infinity'])('refuses %j as a budget', (value) => {
    expect(() => settingsOf({ ...REQUIRED, MAX_USD_PER_DAY: value })).toThrow('MAX_USD_PER_DAY');
  });
});
