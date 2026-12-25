import { afterEach, describe, expect, it, vi } from 'vitest';

import { Discord } from '../src/discord.ts';

function setup(answer: (attempt: number) => Response) {
  const bodies: string[] = [];
  const waits: number[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body?: string }) => {
    bodies.push(init.body ?? '');
    return answer(bodies.length);
  });
  const discord = new Discord('token', async (ms) => {
    waits.push(ms / 1000);
  });
  return { discord, bodies, waits };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Discord', () => {
  it('outlasts an outage of some minutes', async () => {
    const { discord, waits } = setup((attempt) => {
      if (attempt < 6) throw new TypeError('connection lost');
      return attempt < 12 ? new Response('', { status: 502 }) : Response.json({ id: '9' });
    });

    await expect(discord.edit('1', '9', 'やあ')).resolves.toBe(true);
    expect(waits).toStrictEqual([1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60]);
  });

  it('repeats one and the same reply, and only while Discord would know it again', async () => {
    const { discord, bodies, waits } = setup(() => {
      throw new TypeError('connection lost');
    });

    await expect(discord.reply('1', '2', 'やあ', '2-0')).rejects.toThrow('connection lost');
    expect(new Set(bodies).size).toBe(1);
    expect(waits).toStrictEqual([1, 2, 4, 8, 16, 32]);
  });

  it('waits as long as a rate limit says', async () => {
    const { discord, waits } = setup((attempt) =>
      attempt === 1
        ? Response.json({ retry_after: 1.5 }, { status: 429 })
        : Response.json({ id: '9' }),
    );
    await discord.reply('1', '2', 'やあ', '2-0');

    expect(waits).toStrictEqual([1.5]);
  });

  it('does not repeat what Discord refuses, and minds no message already gone', async () => {
    const refused = setup(() => Response.json({ code: 50013 }, { status: 403 }));

    await expect(refused.discord.edit('1', '2', 'x')).rejects.toThrow('50013');
    expect(refused.waits).toStrictEqual([]);

    const gone = setup(() => Response.json({ code: 10008 }, { status: 404 }));

    await expect(gone.discord.edit('1', '2', 'x')).resolves.toBe(false);
    await expect(gone.discord.delete('1', '2')).resolves.toBeUndefined();
  });
});
