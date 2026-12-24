import { expect, it } from 'vitest';

import { Quota } from '../src/quota.ts';

it('stops one member for the rest of the hour, and nobody else', () => {
  let now = 0;
  const quota = new Quota(() => now);
  let taken = 0;
  while (quota.take('alice', 100)) taken += 1;

  expect(taken).toBe(200);
  expect(quota.take('bob', 4000)).toBe(true);

  now += 3_600_000;

  expect(quota.take('alice', 100)).toBe(true);
});
