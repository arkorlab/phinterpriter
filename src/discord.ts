import type {
  RESTPatchAPIChannelMessageJSONBody,
  RESTPostAPIChannelMessageJSONBody,
} from 'discord-api-types/v10';

const API = 'https://discord.com/api/v10';
const USER_AGENT = 'DiscordBot (https://github.com/arkorlab/discord-translator, 0.1.0)';
/**
 * About six minutes of trying. Until then the message is not dealt with, so that a restart in the
 * meantime repeats it too.
 */
const ATTEMPTS = 12;
/** Under three minutes: Discord remembers a reply's `nonce` for a few, and would then post it twice. */
const REPLY_ATTEMPTS = 7;
const LONGEST_WAIT_MS = 60_000;
/** SUPPRESS_EMBEDS: the original shows its link previews. SUPPRESS_NOTIFICATIONS: it notified. */
const QUIET = (1 << 2) | (1 << 12);
const NO_MENTIONS = { parse: [], replied_user: false };

export class DiscordError extends Error {
  override name = 'DiscordError';
  readonly status: number;
  constructor(status: number, code: number | undefined, request: string) {
    super(`Discord answered ${String(status)} (code ${String(code ?? 'none')}) to ${request}`);
    this.status = status;
  }
}

/** The few calls the bot makes to Discord's REST API. */
export class Discord {
  readonly #token: string;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    token: string,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
  ) {
    this.#token = token;
    this.#sleep = sleep;
  }

  /**
   * Replies to a message without notifying anyone, and says the reply's id. With the same `nonce`
   * again within a few minutes, Discord answers with the first reply rather than post another.
   */
  async reply(channel: string, message: string, content: string, nonce: string): Promise<string> {
    const body: RESTPostAPIChannelMessageJSONBody = {
      content,
      message_reference: { message_id: message },
      allowed_mentions: NO_MENTIONS as RESTPostAPIChannelMessageJSONBody['allowed_mentions'],
      flags: QUIET,
      nonce,
      enforce_nonce: true,
    };
    const response = await this.#request('POST', `/channels/${channel}/messages`, body);
    return (await response.json<{ id: string }>()).id;
  }

  /** Whether the message was there to edit. */
  async edit(channel: string, message: string, content: string): Promise<boolean> {
    const body: RESTPatchAPIChannelMessageJSONBody = {
      content,
      allowed_mentions: NO_MENTIONS as RESTPatchAPIChannelMessageJSONBody['allowed_mentions'],
    };
    return this.#unlessGone('PATCH', `/channels/${channel}/messages/${message}`, body);
  }

  async delete(channel: string, message: string): Promise<void> {
    await this.#unlessGone('DELETE', `/channels/${channel}/messages/${message}`);
  }

  async #unlessGone(method: string, path: string, body?: unknown): Promise<boolean> {
    try {
      const response = await this.#request(method, path, body);
      await response.body?.cancel();
      return true;
    } catch (error) {
      if (error instanceof DiscordError && error.status === 404) return false;
      throw error;
    }
  }

  /** Every request may be repeated: `nonce` keeps a reply from being posted twice. */
  async #request(method: string, path: string, body?: unknown): Promise<Response> {
    const attempts = method === 'POST' ? REPLY_ATTEMPTS : ATTEMPTS;
    for (let attempt = 1; ; attempt += 1) {
      const backOff = 1000 * 2 ** (attempt - 1);
      const response = await this.#send(method, path, body).catch((error: unknown) => {
        if (attempt >= attempts) throw error;
      });
      if (response === undefined) {
        await this.#sleep(Math.min(backOff, LONGEST_WAIT_MS));
        continue;
      }
      if (response.ok) return response;
      const answer = await response
        .json<{ code?: number; retry_after?: number }>()
        .catch((): { code?: number; retry_after?: number } => ({}));
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= attempts) {
        throw new DiscordError(response.status, answer.code, `${method} ${path}`);
      }
      const asked = Number(answer.retry_after ?? response.headers.get('retry-after') ?? Number.NaN);
      await this.#sleep(Math.min(asked >= 0 ? asked * 1000 : backOff, LONGEST_WAIT_MS));
    }
  }

  async #send(method: string, path: string, body: unknown): Promise<Response> {
    return fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bot ${this.#token}`,
        'user-agent': USER_AGENT,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
  }
}
