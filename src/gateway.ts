import type {
  APIMessage,
  GatewayDispatchPayload,
  GatewayIdentifyData,
  GatewayReceivePayload,
  GatewayResumeData,
} from 'discord-api-types/v10';

/** `discord-api-types` declares these as enums, which would be its only code in the bundle. */
const Op = {
  Dispatch: 0,
  Heartbeat: 1,
  Identify: 2,
  Resume: 6,
  Reconnect: 7,
  InvalidSession: 9,
  Hello: 10,
  HeartbeatAck: 11,
} as const;

/** GUILDS, GUILD_MESSAGES and the privileged MESSAGE_CONTENT. */
const INTENTS = (1 << 0) | (1 << 9) | (1 << 15);
const FIRST_URL = 'wss://gateway.discord.gg';
/** Any close code but 1000 and 1001 leaves the session there to resume. */
const RESUMABLE_CLOSE = 4000;
/** A session Discord no longer has: a sequence number it refuses, or one that timed out. */
const SESSION_LOST = new Set([4007, 4009]);
/** A setting Discord refuses; connecting again changes nothing until somebody corrects it. */
const MISCONFIGURED = new Map([
  [4004, 'the bot token is wrong'],
  [4010, 'the shard is invalid'],
  [4011, 'the bot is in too many servers for one connection'],
  [4012, 'the gateway version is invalid'],
  [4013, 'the intents are invalid'],
  [4014, 'the Message Content Intent is not enabled for the bot in the Developer Portal'],
]);
const MISCONFIGURED_WAIT_MS = 10 * 60_000;
/** Discord resets the token of a bot that identifies more than 1,000 times in a day: at most 960. */
const IDENTIFY_EVERY_MS = 90_000;
const LONGEST_WAIT_MS = 5 * 60_000;
const HANDSHAKE_MS = 30_000;
/** A session Discord does not resume when asked this many times is given up for a new one. */
const RESUME_ATTEMPTS = 3;
/** After this many failures in a row, a session is resumed where new ones start, not at its own URL. */
const URL_ATTEMPTS = 3;
/** A connection lost sooner than this did not work. */
const SETTLED_MS = 10_000;

/** What the connection needs to go on where it was after a restart. */
export interface GatewayState {
  readonly session?: { readonly id: string; readonly url: string } | undefined;
  /** The last event dealt with; a resumed session sends what came after it. */
  readonly sequence?: number | undefined;
  readonly identifiedAt?: number | undefined;
  /** Not before this time, after failures. */
  readonly connectAt?: number | undefined;
  readonly failures?: number | undefined;
  /** How often Discord was asked to resume the session since that last worked. */
  readonly resumes?: number | undefined;
}

export interface GatewayStore {
  read(): GatewayState;
  write(state: GatewayState): void;
}

/** The part of a WebSocket the gateway uses. */
export interface Socket {
  send(data: string): void;
  close(code: number, reason: string): void;
}

export interface SocketHandlers {
  readonly message: (data: string) => void;
  readonly close: (code: number) => void;
}

export interface GatewayOptions {
  readonly token: string;
  readonly store: GatewayStore;
  readonly open: (url: string, handlers: SocketHandlers) => Promise<Socket>;
  /** Deals with an event. A resumed session repeats events whose handling had not ended. */
  readonly handle: (event: GatewayDispatchPayload) => Promise<void> | void;
  readonly log: (
    level: 'info' | 'error',
    message: string,
    fields?: Record<string, unknown>,
  ) => void;
  readonly now?: () => number;
  readonly random?: () => number;
}

/** One connection attempt, from its opening to its close. */
interface Connection {
  socket: Socket | undefined;
  readonly openedAt: number;
  ready: boolean;
  acknowledged: boolean;
  heardAt: number;
  interval: number;
  stopHeartbeat: () => void;
}

/** How far one session's events have come. An event of a session given up counts for no other. */
interface Progress {
  /** The last one received, for heartbeats and for resuming while this process lives. */
  received: number | undefined;
  /** Those whose handling has not ended. */
  readonly handling: Set<number>;
}

function newProgress(): Progress {
  return { received: undefined, handling: new Set() };
}

/**
 * A client of Discord's gateway: one connection, kept up by calling `ensure` regularly.
 * https://docs.discord.com/developers/events/gateway
 */
export class Gateway {
  readonly #options: GatewayOptions;
  readonly #now: () => number;
  readonly #random: () => number;
  #connection: Connection | undefined;
  #progress: Progress = newProgress();

  constructor(options: GatewayOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
  }

  get connected(): boolean {
    return this.#connection?.ready === true;
  }

  /** Connects when there is no working connection and it is time to. */
  async ensure(): Promise<void> {
    const current = this.#connection;
    const now = this.#now();
    if (current !== undefined) {
      const alive = current.ready
        ? now - current.heardAt < 2 * current.interval + HANDSHAKE_MS
        : now - current.openedAt < HANDSHAKE_MS;
      if (alive) return;
      this.#drop(current, 'the connection went silent');
      if (!current.ready) {
        this.#failed('Discord did not answer in time', {});
        return;
      }
    }
    if ((this.#options.store.read().resumes ?? 0) >= RESUME_ATTEMPTS) this.#forgetSession();
    const state = this.#options.store.read();
    const earliest =
      state.session === undefined && state.identifiedAt !== undefined
        ? Math.max(state.connectAt ?? 0, state.identifiedAt + IDENTIFY_EVERY_MS)
        : (state.connectAt ?? 0);
    if (now >= earliest) await this.#connect(state);
  }

  #update(change: Partial<GatewayState>): void {
    const { store } = this.#options;
    store.write({ ...store.read(), ...change });
  }

  async #connect(state: GatewayState): Promise<void> {
    const connection: Connection = {
      socket: undefined,
      openedAt: this.#now(),
      ready: false,
      acknowledged: true,
      heardAt: this.#now(),
      interval: HANDSHAKE_MS,
      stopHeartbeat: () => {},
    };
    this.#connection = connection;
    const own = (state.failures ?? 0) < URL_ATTEMPTS ? state.session?.url : undefined;
    try {
      const socket = await this.#options.open(`${own ?? FIRST_URL}/?v=10&encoding=json`, {
        message: (data) => {
          if (this.#connection === connection) this.#receive(connection, data);
        },
        close: (code) => {
          if (this.#connection === connection) this.#closed(connection, code);
        },
      });
      if (this.#connection === connection) connection.socket = socket;
      else socket.close(RESUMABLE_CLOSE, 'superseded');
    } catch (error) {
      if (this.#connection !== connection) return;
      this.#connection = undefined;
      this.#failed('could not reach the gateway', { error: String(error) });
    }
  }

  #send(connection: Connection, op: number, d: unknown): void {
    connection.socket?.send(JSON.stringify({ op, d }));
  }

  #receive(connection: Connection, data: string): void {
    connection.heardAt = this.#now();
    const payload = JSON.parse(data) as GatewayReceivePayload;
    switch (payload.op) {
      case Op.Hello: {
        connection.interval = payload.d.heartbeat_interval;
        this.#heartbeatIn(connection, connection.interval * this.#random());
        this.#introduce(connection);
        break;
      }
      case Op.HeartbeatAck: {
        connection.acknowledged = true;
        break;
      }
      case Op.Heartbeat: {
        this.#send(connection, Op.Heartbeat, this.#progress.received ?? null);
        break;
      }
      case Op.Reconnect: {
        this.#drop(connection, 'Discord asked for a new connection');
        this.#reconnect();
        break;
      }
      case Op.InvalidSession: {
        // `true` when the session can still be resumed.
        if (!payload.d) this.#forgetSession();
        this.#drop(connection, 'Discord did not take the session');
        this.#failed('the session was invalid', { resumable: payload.d });
        break;
      }
      case Op.Dispatch: {
        this.#dispatch(connection, payload);
        break;
      }
    }
  }

  /** Resumes the session there is, or starts one. */
  #introduce(connection: Connection): void {
    const { token, store } = this.#options;
    const state = store.read();
    const sequence = this.#progress.received ?? state.sequence;
    if (state.session !== undefined && sequence !== undefined) {
      this.#progress.received = sequence;
      this.#update({ resumes: (state.resumes ?? 0) + 1 });
      const resume: GatewayResumeData = { token, session_id: state.session.id, seq: sequence };
      this.#send(connection, Op.Resume, resume);
      return;
    }
    this.#forgetSession();
    const identify: GatewayIdentifyData = {
      token,
      intents: INTENTS,
      properties: { os: 'linux', browser: 'discord-translator', device: 'discord-translator' },
    };
    this.#update({ identifiedAt: this.#now() });
    this.#send(connection, Op.Identify, identify);
  }

  #dispatch(connection: Connection, event: GatewayDispatchPayload): void {
    const progress = this.#progress;
    progress.received = event.s;
    progress.handling.add(event.s);
    if (event.t === 'READY' || event.t === 'RESUMED') {
      connection.ready = true;
      this.#update({
        failures: 0,
        resumes: 0,
        connectAt: undefined,
        ...(event.t === 'READY' && {
          session: { id: event.d.session_id, url: event.d.resume_gateway_url },
        }),
      });
      this.#options.log('info', event.t === 'READY' ? 'connected' : 'resumed');
    }
    void this.#settle(event, progress);
  }

  async #settle(event: GatewayDispatchPayload, progress: Progress): Promise<void> {
    try {
      await this.#options.handle(event);
    } catch (error) {
      this.#options.log('error', 'an event could not be handled', {
        event: event.t,
        error: String(error),
      });
    }
    progress.handling.delete(event.s);
    if (progress !== this.#progress) return;
    const oldest = Math.min(...progress.handling);
    this.#update({ sequence: Number.isFinite(oldest) ? oldest - 1 : progress.received });
  }

  #heartbeatIn(connection: Connection, ms: number): void {
    const timer = setTimeout(() => {
      if (this.#connection !== connection) return;
      if (!connection.acknowledged) {
        this.#drop(connection, 'a heartbeat was not acknowledged');
        this.#reconnect();
        return;
      }
      connection.acknowledged = false;
      this.#send(connection, Op.Heartbeat, this.#progress.received ?? null);
      this.#heartbeatIn(connection, connection.interval);
    }, ms);
    connection.stopHeartbeat = () => {
      clearTimeout(timer);
    };
  }

  #forgetSession(): void {
    this.#progress = newProgress();
    this.#update({ session: undefined, sequence: undefined, resumes: 0 });
  }

  /** Lets go of a connection, leaving its session to resume. */
  #drop(connection: Connection, reason: string): void {
    connection.stopHeartbeat();
    if (this.#connection === connection) this.#connection = undefined;
    this.#options.log('info', 'disconnecting', { reason });
    try {
      connection.socket?.close(RESUMABLE_CLOSE, 'reconnecting');
    } catch {
      // Closed already.
    }
  }

  #closed(connection: Connection, code: number): void {
    connection.stopHeartbeat();
    this.#connection = undefined;
    const mistake = MISCONFIGURED.get(code);
    if (mistake !== undefined) {
      this.#forgetSession();
      this.#update({ connectAt: this.#now() + MISCONFIGURED_WAIT_MS });
      this.#options.log('error', `Discord refused the bot: ${mistake}`, { code });
      return;
    }
    if (SESSION_LOST.has(code)) this.#forgetSession();
    if (connection.ready && this.#now() - connection.openedAt >= SETTLED_MS) {
      this.#options.log('info', 'the connection closed', { code });
      this.#reconnect();
    } else {
      this.#failed('the connection closed early', { code });
    }
  }

  /** After a connection that worked: at once. `ensure` still spaces out new sessions. */
  #reconnect(): void {
    void this.ensure();
  }

  /** After one that did not: later each time, when `ensure` is next called. */
  #failed(message: string, fields: Record<string, unknown>): void {
    const failures = (this.#options.store.read().failures ?? 0) + 1;
    const wait = Math.min(1000 * 2 ** failures, LONGEST_WAIT_MS);
    this.#update({ failures, connectAt: this.#now() + wait });
    this.#options.log('error', message, { ...fields, failures });
  }
}

/** Default and Reply: what people write, rather than what Discord announces. */
const WRITTEN = new Set<number>([0, 19]);

/** Whether a person wrote the message, in the server the bot serves. */
export function isFromPerson(
  message: Pick<APIMessage, 'author' | 'type' | 'webhook_id'> & { guild_id?: string },
  guild: string,
): boolean {
  return (
    message.guild_id === guild &&
    message.webhook_id === undefined &&
    message.author.bot !== true &&
    message.author.system !== true &&
    WRITTEN.has(message.type)
  );
}
