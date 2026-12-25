import { DurableObject } from 'cloudflare:workers';
import type { GatewayDispatchPayload } from 'discord-api-types/v10';

import { Budget, type Spending } from './budget.ts';
import { Discord } from './discord.ts';
import type { Env } from './env.ts';
import { settingsOf } from './env.ts';
import { Gateway, type GatewayState, isFromPerson } from './gateway.ts';
import { GoogleAuth } from './google-auth.ts';
import { Quota } from './quota.ts';
import { needsTranslation, splitMessage } from './text.ts';
import { Translator } from './translate.ts';

const CHECK_EVERY_MS = 30_000;
const HOUR_MS = 3_600_000;
/** How long an edit or a deletion of a message still reaches its translation. */
const REMEMBER_MS = 30 * 24 * HOUR_MS;
/** An edit gives a message its first translation only while the conversation is still there. */
const RECENT_MS = 10 * 60_000;
const PARALLEL_TRANSLATIONS = 4;
/** Instead of a hash, while some of a long translation is still to be posted. */
const UNFINISHED = '';

interface Translation extends Record<string, SqlStorageValue> {
  channel: string;
  /** The ids of the bot's replies, as a JSON array. */
  replies: string;
  /** Of the text that was translated, once all of it is posted; the text itself is never kept. */
  hash: string;
  /** When the text they translate was written: 0 for the first one, else the time of the edit. */
  version: number;
}

interface Written {
  readonly id: string;
  readonly channel_id: string;
  readonly content: string;
  readonly edited_timestamp: string | null;
  readonly author: { readonly id: string };
}

function log(level: 'info' | 'error', message: string, fields: Record<string, unknown> = {}): void {
  console[level](JSON.stringify({ message, ...fields }));
}

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** When Discord made the id, which every one of its ids holds. */
function createdAt(id: string): number {
  return Number(BigInt(id) >> 22n) + 1_420_070_400_000;
}

/** The bot: one object, which holds the connection to Discord and answers what comes over it. */
export class Bot extends DurableObject<Env> {
  readonly #sql: SqlStorage;
  readonly #guild: string;
  readonly #auth: GoogleAuth;
  readonly #discord: Discord;
  readonly #translator: Translator;
  readonly #gateway: Gateway;
  readonly #quota = new Quota();
  /** The work on each message, in order: an edit waits for the first translation. */
  readonly #work = new Map<string, Promise<void>>();
  #translating = 0;
  readonly #waiting: (() => void)[] = [];
  #prunedAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS translations (
        message TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        replies TEXT NOT NULL,
        hash TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS translations_by_age ON translations (created_at);
    `);
    const { kv } = ctx.storage;
    const settings = settingsOf(env);
    this.#guild = settings.guild;
    this.#auth = new GoogleAuth(settings.provider);
    this.#translator = new Translator({
      project: settings.project,
      keepTerms: settings.keepTerms,
      auth: this.#auth,
      budget: new Budget(
        {
          read: () => kv.get<Spending>('spending'),
          write: (spending) => {
            kv.put('spending', spending);
          },
        },
        settings.usdPerDay,
      ),
    });
    this.#discord = new Discord(settings.token);
    this.#gateway = new Gateway({
      token: settings.token,
      store: {
        read: () => kv.get<GatewayState>('gateway') ?? {},
        write: (state) => {
          kv.put('gateway', state);
        },
      },
      open: async (url, handlers) => {
        const response = await fetch(url.replace(/^ws/u, 'http'), {
          headers: { upgrade: 'websocket' },
        });
        const socket = response.webSocket;
        if (socket === null) throw new Error(`no WebSocket (${String(response.status)})`);
        socket.addEventListener('message', ({ data }) => {
          if (typeof data === 'string') handlers.message(data);
        });
        socket.addEventListener('close', ({ code }) => {
          handlers.close(code);
        });
        socket.accept();
        return socket;
      },
      handle: (event) => this.#handle(event),
      log,
    });
  }

  /** Called every minute with a fresh OIDC token: connects the bot, or finds it connected. */
  async wake(oidcToken: string | undefined): Promise<void> {
    if (oidcToken !== undefined) this.#auth.renew(oidcToken);
    await this.#check();
  }

  override async alarm(): Promise<void> {
    await this.#check();
  }

  /** An alarm is also what keeps the object in memory between messages. */
  async #check(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + CHECK_EVERY_MS);
    if (Date.now() - this.#prunedAt > HOUR_MS) {
      this.#prunedAt = Date.now();
      this.#sql.exec('DELETE FROM translations WHERE created_at < ?', Date.now() - REMEMBER_MS);
    }
    // Messages a resumed session repeats need Google at once: after a restart, wait for `wake`.
    if (this.#auth.ready) await this.#gateway.ensure();
  }

  async #handle(event: GatewayDispatchPayload): Promise<void> {
    switch (event.t) {
      case 'MESSAGE_CREATE': {
        const message = event.d;
        if (!isFromPerson(message, this.#guild)) return;
        await this.#inOrder(message.id, () => this.#sync(message));
        break;
      }
      case 'MESSAGE_UPDATE': {
        const message = event.d;
        // Discord also sends an update when it has made a link's preview.
        if (!isFromPerson(message, this.#guild) || message.edited_timestamp === null) return;
        await this.#inOrder(message.id, () => this.#sync(message));
        break;
      }
      case 'MESSAGE_DELETE': {
        await this.#inOrder(event.d.id, () => this.#deleted(event.d.id));
        break;
      }
      case 'MESSAGE_DELETE_BULK': {
        await Promise.all(event.d.ids.map((id) => this.#inOrder(id, () => this.#deleted(id))));
        break;
      }
    }
  }

  async #inOrder(message: string, task: () => Promise<void>): Promise<void> {
    const before = this.#work.get(message) ?? Promise.resolve();
    const run = before.then(task).catch((error: unknown) => {
      log('error', 'a message was not translated', { id: message, error: String(error) });
    });
    this.#work.set(message, run);
    await run;
    if (this.#work.get(message) === run) this.#work.delete(message);
  }

  #find(message: string): Translation | undefined {
    return this.#sql
      .exec<Translation>(
        'SELECT channel, replies, hash, version FROM translations WHERE message = ?',
        message,
      )
      .toArray()[0];
  }

  #remember(message: Written, version: number, replies: readonly string[], hash: string): void {
    this.#sql.exec(
      `INSERT INTO translations (message, channel, replies, hash, version, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (message) DO UPDATE
       SET replies = excluded.replies, hash = excluded.hash, version = excluded.version`,
      message.id,
      message.channel_id,
      JSON.stringify(replies),
      hash,
      version,
      Date.now(),
    );
  }

  async #translate(content: string): Promise<string[]> {
    if (this.#translating >= PARALLEL_TRANSLATIONS) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#translating += 1;
    }
    try {
      const translation = await this.#translator.translate(content);
      return translation === undefined ? [] : splitMessage(translation);
    } finally {
      // The place goes straight to whoever waits for one.
      const next = this.#waiting.shift();
      if (next === undefined) this.#translating -= 1;
      else next();
    }
  }

  async #reply(message: Written, piece: string, index: number): Promise<string> {
    return this.#discord.reply(
      message.channel_id,
      message.id,
      piece,
      `${message.id}-${String(index)}`,
    );
  }

  /**
   * Makes the replies to a message the translation of its text. A resumed session can repeat a
   * message and its edits, from any of them on: what is done already, or older, changes nothing.
   */
  async #sync(message: Written): Promise<void> {
    const known = this.#find(message.id);
    const version = message.edited_timestamp === null ? 0 : Date.parse(message.edited_timestamp);
    if (known === undefined) {
      if (version > 0 && Date.now() - createdAt(message.id) > RECENT_MS) return;
    } else if (version < known.version) return;
    const hash = await hashOf(message.content);
    if (hash === known?.hash) return;
    const { content, author } = message;
    if (needsTranslation(content) && !this.#quota.take(author.id, content.length)) {
      throw new Error('its author has had too much translated this hour');
    }
    const pieces = await this.#translate(content);
    if (known === undefined && pieces.length === 0) return;
    const replies = known === undefined ? [] : (JSON.parse(known.replies) as string[]);
    // Until all of it is posted, neither text counts as translated.
    if (replies.length > 0) this.#remember(message, version, replies, UNFINISHED);
    for (const [index, piece] of pieces.entries()) {
      const reply = replies[index];
      if (reply === undefined) {
        replies.push(await this.#reply(message, piece, index));
        if (replies.length < pieces.length) this.#remember(message, version, replies, UNFINISHED);
      } else {
        // One a moderator removed stays removed.
        await this.#discord.edit(message.channel_id, reply, piece);
      }
    }
    for (const reply of replies.splice(pieces.length)) {
      await this.#discord.delete(message.channel_id, reply);
    }
    this.#remember(message, version, replies, hash);
    log('info', 'translated', { id: message.id, edited: known !== undefined });
  }

  async #deleted(message: string): Promise<void> {
    const known = this.#find(message);
    if (known === undefined) return;
    for (const reply of JSON.parse(known.replies) as string[]) {
      await this.#discord.delete(known.channel, reply);
    }
    this.#sql.exec('DELETE FROM translations WHERE message = ?', message);
  }
}
