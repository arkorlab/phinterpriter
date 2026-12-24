import { describe, expect, it } from 'vitest';

import { Budget, type Spending, type SpendingStore, costOf } from '../src/budget.ts';

function memory(): SpendingStore & { spending: Spending | undefined } {
  return {
    spending: undefined,
    read() {
      return this.spending;
    },
    write(spending) {
      this.spending = spending;
    },
  };
}

/** Just under $0.5 at the output price. */
const HALF = { input: 0, output: 66_666 };
const NOON = Date.parse('2027-01-10T03:00:00Z');

describe('Budget', () => {
  it('charges thinking and output at the output price', () => {
    expect(costOf({ input: 1_000_000, output: 1_000_000 })).toBe(9_000_000);
  });

  it('takes the most a call can cost before the call, so calls together stay within it', async () => {
    const store = memory();
    const budget = new Budget(store, 1, () => NOON);
    // Neither says what it cost.
    await Promise.all([budget.spend(HALF, async () => {}), budget.spend(HALF, async () => {})]);

    expect(store.spending).toStrictEqual({ day: '2027-01-10', microUsd: 999_990 });
    await expect(budget.spend({ input: 100, output: 0 }, async () => {})).rejects.toThrow(
      'MAX_USD_PER_DAY',
    );
  });

  it('gives back what a call did not use', async () => {
    const store = memory();
    await new Budget(store, 1, () => NOON).spend(HALF, async (paid) => {
      paid({ input: 100, output: 20 });
    });

    expect(store.spending).toStrictEqual({ day: '2027-01-10', microUsd: 300 });
  });

  it('lets a call wait for what others hold and do not use', async () => {
    const budget = new Budget(memory(), 0.6, () => NOON);
    let finish = () => {};
    const first = budget.spend(HALF, async (paid) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      paid({ input: 100, output: 20 });
    });
    const second = budget.spend(HALF, async () => 'made');
    finish();
    await first;

    await expect(second).resolves.toBe('made');
  });

  it('counts what a restart finds in the store', async () => {
    const store = memory();
    await new Budget(store, 1, () => NOON).spend(HALF, async () => {});
    const restarted = new Budget(store, 1, () => NOON);
    await restarted.spend(HALF, async () => {});

    await expect(restarted.spend(HALF, async () => {})).rejects.toThrow('MAX_USD_PER_DAY');
  });

  it('starts again at midnight in Japan, without yesterday’s calls', async () => {
    const store = memory();
    let now = Date.parse('2027-01-10T14:59:59Z');
    const budget = new Budget(store, 0.5, () => now);
    await budget.spend(HALF, async (paid) => {
      now += 1000;
      await budget.spend(HALF, async () => {});
      paid({ input: 0, output: 0 });
    });

    expect(store.spending).toStrictEqual({ day: '2027-01-11', microUsd: 499_995 });
  });
});
