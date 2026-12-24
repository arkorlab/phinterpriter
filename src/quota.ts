const HOUR_MS = 3_600_000;
/** Far more than anybody types: 200 messages of 100 characters are 60,000. */
const HOURLY_ALLOWANCE = 60_000;
/** Every call also carries the instructions. */
const MESSAGE_OVERHEAD = 200;

/** What each member may have translated in an hour, so that nobody uses up everybody's budget. */
export class Quota {
  readonly #now: () => number;
  readonly #used = new Map<string, number>();
  #hour = 0;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Counts a text of so many characters, unless the member has no room left for it. */
  take(member: string, characters: number): boolean {
    const hour = Math.floor(this.#now() / HOUR_MS);
    if (hour !== this.#hour) {
      this.#hour = hour;
      this.#used.clear();
    }
    const used = (this.#used.get(member) ?? 0) + characters + MESSAGE_OVERHEAD;
    if (used > HOURLY_ALLOWANCE) return false;
    this.#used.set(member, used);
    return true;
  }
}
