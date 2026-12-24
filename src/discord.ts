import type {
  RESTPatchAPIChannelMessageJSONBody,
  RESTPostAPIChannelMessageJSONBody,
} from 'discord-api-types/v10';

const API = 'https://discord.com/api/v10';
const USER_AGENT = 'DiscordBot (https://github.com/arkorlab/discord-translator, 0.1.0)';
const ATTEMPTS = 4;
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

  async #request(method: string, path: string, body?: unknown): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bot ${this.#token}`,
          'user-agent': USER_AGENT,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return response;
      const answer = await response
        .json<{ code?: number; retry_after?: number }>()
        .catch((): { code?: number; retry_after?: number } => ({}));
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= ATTEMPTS) {
        throw new DiscordError(response.status, answer.code, `${method} ${path}`);
      }
      const seconds = answer.retry_after ?? Number(response.headers.get('retry-after') ?? attempt);
      await this.#sleep(Math.min((Number.isFinite(seconds) ? seconds : 1) * 1000, LONGEST_WAIT_MS));
    }
  }
}
