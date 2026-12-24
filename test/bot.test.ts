import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const GUILD = '100';

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body?: Record<string, unknown>;
}
interface Seen {
  readonly calls: Call[];
  readonly received: { op: number; d: Record<string, unknown> }[];
}

let runtime: Miniflare;
let sequence = 1;

async function world(route = '', body?: string): Promise<Seen> {
  const worker = await runtime.getWorker('world');
  const response = await worker.fetch(`http://world/${route}`, {
    method: 'POST',
    ...(body !== undefined && { body }),
  });
  return (await response.json()) as Seen;
}

async function emit(type: string, data: object): Promise<void> {
  sequence += 1;
  await world('emit', JSON.stringify({ op: 0, s: sequence, t: type, d: data }));
}

async function wake(): Promise<void> {
  const worker = await runtime.getWorker('bot');
  await worker.scheduled({ cron: '* * * * *' });
}

/** An id Discord would give a message now. */
let made = 0;
function newId(): string {
  made += 1;
  return String((BigInt(Date.now() - 1_420_070_400_000) << 22n) + BigInt(made));
}

function message(id: string, content: string, change: object = {}): object {
  return {
    id,
    content,
    channel_id: '200',
    guild_id: GUILD,
    author: { id: '300', username: 'alice' },
    type: 0,
    edited_timestamp: null,
    ...change,
  };
}

/** The calls about one message's replies, once there are as many as expected. */
async function callsAfter(before: number, count: number): Promise<Call[]> {
  return vi.waitFor(
    async () => {
      const calls = (await world()).calls.slice(before);
      expect(calls).toHaveLength(count);
      return calls;
    },
    { timeout: 5000, interval: 20 },
  );
}

const made200 = async (): Promise<number> => (await world()).calls.length;

beforeAll(async () => {
  const built = spawnSync(path.join(ROOT, 'node_modules/.bin/cf'), ['build'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, CF_SEND_TELEMETRY: 'false', WRANGLER_SEND_METRICS: 'false' },
  });
  if (built.status !== 0) throw new Error(`cf build failed:\n${built.stdout}${built.stderr}`);
  const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: 'bot',
          compatibilityDate: '2026-10-01',
          modules: true,
          script: read('.cloudflare/output/v1/workers/default/bundle/index.js'),
          durableObjects: { BOT: { className: 'Bot', useSQLite: true } },
          serviceBindings: { ARKOR_OIDC: { name: 'world', entrypoint: 'Oidc' } },
          bindings: {
            DISCORD_BOT_TOKEN: 'discord-token',
            DISCORD_GUILD_ID: GUILD,
            GCP_PROJECT_ID: 'my-project',
            GCP_WIF_PROVIDER: '//iam.googleapis.com/provider',
          },
          outboundService: 'world',
        },
        {
          name: 'world',
          compatibilityDate: '2026-10-01',
          modules: true,
          script: read('test/world.mjs'),
          durableObjects: { WORLD: { className: 'World', useSQLite: true } },
        },
      ],
    }),
  );
  await runtime.ready;
}, 60_000);

afterAll(async () => {
  await runtime?.dispose();
});

describe('the built bot', () => {
  it('connects when the schedule runs, and not when it is only requested', async () => {
    const response = await runtime.dispatchFetch('http://bot/');

    expect(response.status).toBe(200);
    expect((await world()).received).toHaveLength(0);

    await wake();
    await vi.waitFor(async () => {
      expect((await world()).received.map(({ op }) => op)).toStrictEqual([2]);
    });
    await wake();

    expect((await world()).received).toHaveLength(1);
  });

  it('replies quietly with the translation, in both directions', async () => {
    const before = await made200();
    const id = newId();
    await emit('MESSAGE_CREATE', message(id, 'Hi <@5>, see https://example.com/a'));
    const [call] = await callsAfter(before, 1);

    expect(call).toStrictEqual({
      method: 'POST',
      path: '/channels/200/messages',
      body: {
        content: '(en) Hi <@5>, see https://example.com/a',
        message_reference: { message_id: id },
        allowed_mentions: { parse: [], replied_user: false },
        flags: 4100,
        nonce: `${id}-0`,
        enforce_nonce: true,
      },
    });

    await emit('MESSAGE_CREATE', message(newId(), 'デプロイできました', { channel_id: '201' }));
    const calls = await callsAfter(before, 2);

    expect(calls[1]).toMatchObject({
      path: '/channels/201/messages',
      body: { content: '(ja) デプロイできました' },
    });
  });

  it('leaves alone what needs no translation, and what it has translated', async () => {
    const before = await made200();
    const id = newId();
    await emit(
      'MESSAGE_CREATE',
      message(newId(), 'I am a bot', { author: { id: '1', bot: true } }),
    );
    await emit('MESSAGE_CREATE', message(newId(), 'elsewhere', { guild_id: '999' }));
    await emit('MESSAGE_CREATE', message(newId(), '🎉'));
    await emit('MESSAGE_CREATE', message(newId(), 'Bonjour à tous'));
    await emit('MESSAGE_CREATE', message(id, 'once'));
    await callsAfter(before, 1);
    await emit('MESSAGE_CREATE', message(id, 'once'));
    await emit('MESSAGE_CREATE', message(newId(), 'last'));
    const calls = await callsAfter(before, 2);

    expect(calls.map(({ body }) => body?.['content'])).toStrictEqual(['(en) once', '(en) last']);
  });

  it('follows edits and deletions, with a reply more or fewer as needed', async () => {
    const before = await made200();
    const id = newId();
    const edited = { edited_timestamp: '2027-01-10T03:00:00Z' };
    await emit('MESSAGE_CREATE', message(id, 'short'));
    // The edit arrives while the first translation is being made.
    await emit('MESSAGE_UPDATE', message(id, 'word '.repeat(700).trim(), edited));
    const calls = await callsAfter(before, 3);
    const long = calls[1]?.path.split('/').at(-1);

    expect(calls.map(({ method }) => method)).toStrictEqual(['POST', 'PATCH', 'POST']);
    expect(String(calls[1]?.body?.['content']).length).toBeLessThanOrEqual(2000);
    expect(calls[2]?.body?.['nonce']).toBe(`${id}-1`);

    // Only a link's preview: the text is the same.
    await emit('MESSAGE_UPDATE', message(id, 'word '.repeat(700).trim(), edited));
    await emit('MESSAGE_UPDATE', message(id, 'short again', edited));
    const shorter = await callsAfter(before, 5);

    expect(shorter[3]).toMatchObject({ method: 'PATCH', body: { content: '(en) short again' } });
    expect(shorter[4]?.method).toBe('DELETE');

    await emit('MESSAGE_DELETE', { id, channel_id: '200', guild_id: GUILD });
    const all = await callsAfter(before, 6);

    expect(all[5]).toMatchObject({ method: 'DELETE', path: `/channels/200/messages/${long}` });
  });

  it('ignores an older edit that a resumed session repeats', async () => {
    const before = await made200();
    const id = newId();
    const older = message(id, 'older', { edited_timestamp: '2027-01-10T03:00:00Z' });
    await emit('MESSAGE_CREATE', message(id, 'first'));
    await emit('MESSAGE_UPDATE', older);
    await emit(
      'MESSAGE_UPDATE',
      message(id, 'newer', { edited_timestamp: '2027-01-10T03:01:00Z' }),
    );
    await callsAfter(before, 3);
    await emit('MESSAGE_CREATE', message(id, 'first'));
    await emit('MESSAGE_UPDATE', older);
    await emit('MESSAGE_CREATE', message(newId(), 'next'));
    const calls = await callsAfter(before, 4);

    expect(calls.map(({ body }) => body?.['content'])).toStrictEqual([
      '(en) first',
      '(en) older',
      '(en) newer',
      '(en) next',
    ]);
  });

  it('finishes a long translation that was cut short, when the message is repeated', async () => {
    const before = await made200();
    const id = newId();
    const long = message(id, 'word '.repeat(700).trim());
    await world('replies', '1');
    await emit('MESSAGE_CREATE', long);
    await callsAfter(before, 1);
    await world('replies', 'Infinity');
    await emit('MESSAGE_CREATE', long);
    const calls = await callsAfter(before, 3);

    expect(calls.map(({ method }) => method)).toStrictEqual(['POST', 'PATCH', 'POST']);
    expect(calls[2]?.body?.['nonce']).toBe(`${id}-1`);

    await emit('MESSAGE_CREATE', long);
    await emit('MESSAGE_CREATE', message(newId(), 'next'));
    const [next] = (await callsAfter(before, 4)).slice(3);

    expect(next?.body?.['content']).toBe('(en) next');
  });

  it('resumes after a lost connection and goes on translating', async () => {
    await world('drop');
    await vi.waitFor(
      async () => {
        // Lost within seconds of being made, the connection comes back with a later check.
        await wake();
        expect((await world()).received.at(-1)).toMatchObject({
          op: 6,
          d: { session_id: 'session' },
        });
      },
      { timeout: 6000, interval: 250 },
    );
    sequence += 1;
    const before = await made200();
    await emit('MESSAGE_CREATE', message(newId(), 'back again'));
    const [call] = await callsAfter(before, 1);

    expect(call?.body?.['content']).toBe('(en) back again');
  });

  it('stays quiet in the channel when Gemini refuses', async () => {
    const before = await made200();
    await world('gemini', '403');
    await emit('MESSAGE_CREATE', message(newId(), 'refused'));
    await emit('MESSAGE_CREATE', message(newId(), 'refused too'));
    await new Promise((resolve) => setTimeout(resolve, 300));

    await expect(made200()).resolves.toBe(before);
  });
});
