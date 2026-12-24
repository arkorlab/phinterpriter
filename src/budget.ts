/**
 * Gemini Helium's list prices on the global endpoint, in millionths of a dollar per token. Thinking
 * is billed as output. Cached input costs less, which is ignored: the budget errs high.
 */
const INPUT_PRICE = 1.5;
const OUTPUT_PRICE = 7.5;

/** The tokens a response says it was billed for. */
export interface Usage {
  readonly input: number;
  readonly output: number;
}

export interface Spending {
  /** The day it counts, `YYYY-MM-DD`. */
  readonly day: string;
  readonly microUsd: number;
}

/** Where the day's spending is kept, so a restart does not forget it. */
export interface SpendingStore {
  read(): Spending | undefined;
  write(spending: Spending): void;
}

export interface Reservation {
  readonly day: string;
  readonly microUsd: number;
}

export function costOf(usage: Usage): number {
  return usage.input * INPUT_PRICE + usage.output * OUTPUT_PRICE;
}

/** Days begin at midnight in Japan. */
function dayOf(time: number): string {
  return new Date(time + 9 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * A hard limit on what the bot spends on Gemini in a day. The most a call can cost is taken before
 * it is made and corrected once its real cost is known, so calls running together cannot pass the
 * limit, and one whose cost never becomes known counts in full.
 */
export class Budget {
  readonly #store: SpendingStore;
  readonly #limit: number;
  readonly #now: () => number;

  constructor(store: SpendingStore, usdPerDay: number, now: () => number = Date.now) {
    this.#store = store;
    this.#limit = usdPerDay * 1_000_000;
    this.#now = now;
  }

  #today(): Spending {
    const day = dayOf(this.#now());
    const spending = this.#store.read();
    return spending?.day === day ? spending : { day, microUsd: 0 };
  }

  /** Takes the most a call can cost, or nothing when the day's budget has no room for it. */
  reserve(most: Usage): Reservation | undefined {
    const today = this.#today();
    const microUsd = costOf(most);
    if (today.microUsd + microUsd > this.#limit) return undefined;
    this.#store.write({ day: today.day, microUsd: today.microUsd + microUsd });
    return { day: today.day, microUsd };
  }

  /** Replaces a reservation with what the call cost. */
  settle(reservation: Reservation, usage: Usage): void {
    const today = this.#today();
    if (today.day !== reservation.day) return;
    this.#store.write({
      day: today.day,
      microUsd: Math.max(0, today.microUsd - reservation.microUsd + costOf(usage)),
    });
  }
}
