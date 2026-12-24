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

  it('takes the most a call can cost before the call, so calls together stay within it', () => {
    const budget = new Budget(memory(), 1, () => NOON);

    expect(budget.reserve(HALF)).toBeDefined();
    expect(budget.reserve(HALF)).toBeDefined();
    expect(budget.reserve({ input: 100, output: 0 })).toBeUndefined();
  });

  it('gives back what a call did not use', () => {
    const store = memory();
    const budget = new Budget(store, 1, () => NOON);
    const reservation = budget.reserve(HALF);
    if (reservation === undefined) throw new Error('no reservation');
    budget.settle(reservation, { input: 100, output: 20 });

    expect(store.spending).toStrictEqual({ day: '2027-01-10', microUsd: 300 });
  });

  it('counts what a restart finds in the store', () => {
    const store = memory();
    new Budget(store, 1, () => NOON).reserve(HALF);
    const restarted = new Budget(store, 1, () => NOON);

    expect(restarted.reserve(HALF)).toBeDefined();
    expect(restarted.reserve(HALF)).toBeUndefined();
  });

  it('starts again at midnight in Japan, without yesterday’s calls', () => {
    const store = memory();
    let now = Date.parse('2027-01-10T14:59:59Z');
    const budget = new Budget(store, 0.5, () => now);
    const late = budget.reserve(HALF);
    if (late === undefined) throw new Error('no reservation');

    expect(budget.reserve(HALF)).toBeUndefined();

    now += 1000;

    expect(budget.reserve(HALF)).toBeDefined();

    budget.settle(late, { input: 0, output: 0 });

    expect(store.spending).toStrictEqual({ day: '2027-01-11', microUsd: 499_995 });
  });
});
