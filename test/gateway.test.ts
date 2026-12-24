import type { GatewayDispatchPayload } from 'discord-api-types/v10';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Gateway, type GatewayState, type SocketHandlers, isFromPerson } from '../src/gateway.ts';

const INTERVAL = 40_000;
const SESSION = { id: 'session', url: 'wss://resume.example' };

class FakeSocket {
  readonly sent: { op: number; d: unknown }[] = [];
  closed: number | undefined;
  readonly url: string;
  readonly handlers: SocketHandlers;
  constructor(url: string, handlers: SocketHandlers) {
    this.url = url;
    this.handlers = handlers;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { op: number; d: unknown });
  }
  close(code: number): void {
    this.closed = code;
  }
  receive(payload: object): void {
    this.handlers.message(JSON.stringify(payload));
  }
  hello(): void {
    this.receive({ op: 10, d: { heartbeat_interval: INTERVAL } });
  }
  ready(): void {
    this.hello();
    this.event(1, 'READY', { session_id: SESSION.id, resume_gateway_url: SESSION.url });
  }
  event(s: number, t: string, d: object = {}): void {
    this.receive({ op: 0, s, t, d });
  }
}

function setup(initial: GatewayState = {}) {
  const world = {
    state: initial,
    sockets: [] as FakeSocket[],
    errors: [] as string[],
    unreachable: false,
    handle: vi.fn<(event: GatewayDispatchPayload) => Promise<void>>(async () => {}),
  };
  const create = () =>
    new Gateway({
      token: 'token',
      store: {
        read: () => world.state,
        write: (state) => {
          world.state = state;
        },
      },
      open: async (url, handlers) => {
        if (world.unreachable) throw new Error('unreachable');
        const socket = new FakeSocket(url, handlers);
        world.sockets.push(socket);
        return socket;
      },
      handle: (event) => world.handle(event),
      log: (level, message) => {
        if (level === 'error') world.errors.push(message);
      },
      random: () => 0.5,
    });
  const last = () => {
    const socket = world.sockets.at(-1);
    if (socket === undefined) throw new Error('no socket');
    return socket;
  };
  return { world, create, last };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2027-01-10T03:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Gateway', () => {
  it('identifies with the intents it needs, then heartbeats', async () => {
    const { world, create, last } = setup();
    const gateway = create();
    await gateway.ensure();

    expect(last().url).toBe('wss://gateway.discord.gg/?v=10&encoding=json');

    last().ready();

    expect(last().sent[0]).toMatchObject({ op: 2, d: { token: 'token', intents: 33_281 } });
    expect(gateway.connected).toBe(true);

    await vi.advanceTimersByTimeAsync(INTERVAL / 2);

    expect(last().sent[1]).toStrictEqual({ op: 1, d: 1 });

    last().receive({ op: 11 });
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(last().sent).toHaveLength(3);

    await gateway.ensure();

    expect(world.sockets).toHaveLength(1);
    expect(world.state).toMatchObject({ session: SESSION, sequence: 1 });
  });

  it('resumes at once when a heartbeat is not acknowledged', async () => {
    const { world, create, last } = setup();
    await create().ensure();
    last().ready();
    last().event(2, 'MESSAGE_CREATE');
    await vi.advanceTimersByTimeAsync(INTERVAL * 1.5);

    expect(world.sockets[0]?.closed).toBe(4000);
    expect(last().url).toBe(`${SESSION.url}/?v=10&encoding=json`);

    last().hello();

    expect(last().sent[0]).toStrictEqual({
      op: 6,
      d: { token: 'token', session_id: 'session', seq: 2 },
    });
  });

  it.each([
    ['Discord asks for it', (socket: FakeSocket) => socket.receive({ op: 7, d: null })],
    ['the connection closes', (socket: FakeSocket) => socket.handlers.close(1006)],
  ])('resumes when %s', async (_name, interrupt) => {
    const { world, create, last } = setup();
    await create().ensure();
    last().ready();
    await vi.advanceTimersByTimeAsync(10_000);
    interrupt(last());
    await vi.advanceTimersByTimeAsync(0);
    last().hello();

    expect(world.sockets).toHaveLength(2);
    expect(last().sent[0]?.op).toBe(6);
  });

  it('after a restart, resumes from before the first message still being handled', async () => {
    const { world, create, last } = setup();
    let finish = () => {};
    await create().ensure();
    last().ready();
    await vi.advanceTimersByTimeAsync(0);
    world.handle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    last().event(2, 'MESSAGE_CREATE');
    last().event(3, 'MESSAGE_CREATE');
    await vi.advanceTimersByTimeAsync(0);

    expect(world.state.sequence).toBe(1);

    const restarted = setup(world.state);
    await restarted.create().ensure();
    restarted.last().hello();

    expect(restarted.last().sent[0]).toMatchObject({ op: 6, d: { seq: 1 } });

    finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(world.state.sequence).toBe(3);
  });

  it('does not let an event of a lost session count for the new one', async () => {
    const { world, create, last } = setup();
    const finish: (() => void)[] = [];
    const gateway = create();
    const unfinished = () => new Promise<void>((resolve) => finish.push(resolve));
    await gateway.ensure();
    last().ready();
    world.handle.mockImplementationOnce(unfinished);
    last().event(2, 'MESSAGE_CREATE');
    last().receive({ op: 9, d: false });
    await vi.advanceTimersByTimeAsync(90_000);
    await gateway.ensure();
    last().ready();
    world.handle.mockImplementationOnce(unfinished);
    last().event(2, 'MESSAGE_CREATE');
    await vi.advanceTimersByTimeAsync(0);
    finish[0]?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(world.state.sequence).toBe(1);

    finish[1]?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(world.state.sequence).toBe(2);
  });

  it('goes on after an event it could not handle', async () => {
    const { world, create, last } = setup();
    await create().ensure();
    last().ready();
    world.handle.mockRejectedValueOnce(new Error('broken'));
    last().event(2, 'MESSAGE_CREATE');
    await vi.advanceTimersByTimeAsync(0);

    expect(world.errors).toStrictEqual(['an event could not be handled']);
    expect(world.state.sequence).toBe(2);
  });

  it('starts a new session when the old one is gone, never twice within 90 seconds', async () => {
    const { world, create, last } = setup();
    const gateway = create();
    await gateway.ensure();
    last().ready();
    last().receive({ op: 7, d: null });
    await vi.advanceTimersByTimeAsync(0);
    last().hello();
    last().receive({ op: 9, d: false });

    expect(world.state.session).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60_000);
    await gateway.ensure();

    expect(world.sockets).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(30_000);
    await gateway.ensure();
    last().hello();

    expect(last().url).toContain('gateway.discord.gg');
    expect(last().sent[0]?.op).toBe(2);
  });

  it('waits longer after each failure', async () => {
    const { world, create } = setup();
    world.unreachable = true;
    const gateway = create();
    const waits: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await gateway.ensure();
      waits.push(((world.state.connectAt ?? 0) - Date.now()) / 1000);
      vi.setSystemTime(world.state.connectAt ?? 0);
    }

    expect(waits).toStrictEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
  });

  it('does not reconnect at once when a connection is lost as soon as it is made', async () => {
    const { world, create, last } = setup();
    const gateway = create();
    await gateway.ensure();
    last().ready();
    last().handlers.close(1006);
    await gateway.ensure();

    expect(world.sockets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2000);
    await gateway.ensure();

    expect(world.sockets).toHaveLength(2);
  });

  it('gives up a session it cannot resume', async () => {
    const { world, create, last } = setup({ session: SESSION, sequence: 5 });
    const gateway = create();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await gateway.ensure();

      expect(last().url).toContain('resume.example');

      last().hello();
      last().receive({ op: 9, d: true });
      vi.setSystemTime(world.state.connectAt ?? 0);
    }
    await gateway.ensure();
    last().hello();

    expect(last().url).toContain('gateway.discord.gg');
    expect(last().sent[0]?.op).toBe(2);
  });

  it('leaves Discord alone for a while when a setting is wrong', async () => {
    const { world, create, last } = setup();
    const gateway = create();
    await gateway.ensure();
    last().hello();
    last().handlers.close(4014);

    expect(world.errors[0]).toContain('Message Content Intent');

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await gateway.ensure();

    expect(world.sockets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await gateway.ensure();

    expect(world.sockets).toHaveLength(2);
  });

  it('gives up a session whose resuming is never answered', async () => {
    const { world, create, last } = setup({ session: SESSION, sequence: 5 });
    const gateway = create();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await gateway.ensure();
      last().hello();
      await vi.advanceTimersByTimeAsync(30_000);
      await gateway.ensure();

      expect(last().sent[0]?.op).toBe(6);
      expect(last().closed).toBe(4000);

      vi.setSystemTime(world.state.connectAt ?? 0);
    }
    await gateway.ensure();
    last().hello();

    expect(last().sent[0]?.op).toBe(2);
  });

  it('keeps the session while Discord cannot be reached, and tries the first URL too', async () => {
    const { world, create, last } = setup({ session: SESSION, sequence: 5 });
    world.unreachable = true;
    const gateway = create();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await gateway.ensure();
      vi.setSystemTime(world.state.connectAt ?? 0);
    }
    world.unreachable = false;
    await gateway.ensure();
    last().hello();

    expect(last().url).toContain('gateway.discord.gg');
    expect(last().sent[0]).toMatchObject({ op: 6, d: { session_id: 'session', seq: 5 } });
  });
});

describe('isFromPerson', () => {
  const message = { author: { id: '1', username: 'a' }, type: 0, guild_id: 'here' };

  it.each([
    ['a message', {}, true],
    ['a reply', { type: 19 }, true],
    ['another server', { guild_id: 'there' }, false],
    ['a direct message', { guild_id: undefined }, false],
    ['a bot', { author: { id: '1', bot: true } }, false],
    ['a webhook', { webhook_id: '5' }, false],
    ['somebody joining', { type: 7 }, false],
  ])('of %s', (_name, change, expected) => {
    const changed = { ...message, ...change } as unknown as Parameters<typeof isFromPerson>[0];

    expect(isFromPerson(changed, 'here')).toBe(expected);
  });
});
