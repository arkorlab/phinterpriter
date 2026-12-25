import { afterEach, describe, expect, it, vi } from 'vitest';

import { Budget, type Spending } from '../src/budget.ts';
import { Translator } from '../src/translate.ts';

const NOW = Date.parse('2027-01-10T03:00:00Z');

function gemini(source: string, translation: string, usage: object | null = {}): Response {
  return Response.json({
    candidates: [
      {
        content: { parts: [{ text: JSON.stringify({ source, translation }) }] },
        finishReason: 'STOP',
      },
    ],
    ...(usage !== null && {
      usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 30, ...usage },
    }),
  });
}

function refusal(status: number): Response {
  return Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status });
}

function setup(answers: (Response | Error)[], usdPerDay = 1) {
  const calls: { url: string; body: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    calls.push({ url, body: init.body });
    const answer = answers.shift();
    if (answer === undefined) throw new Error('unexpected call');
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const clock = { now: NOW };
  let spending: Spending | undefined;
  const translator = new Translator({
    project: 'my-project',
    keepTerms: ['Arkor'],
    auth: { accessToken: async () => 'access' },
    budget: new Budget(
      {
        read: () => spending,
        write: (next) => {
          spending = next;
        },
      },
      usdPerDay,
      () => clock.now,
    ),
    now: () => clock.now,
    sleep: async () => {},
  });
  return { translator, calls, clock, spent: () => spending?.microUsd };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Translator', () => {
  it('translates, with links and mentions as they were', async () => {
    const { translator, calls, spent } = setup([
      gemini('en', '⟦0⟧ さん、⟦1⟧ を見てください', { thoughtsTokenCount: 10 }),
    ]);

    await expect(translator.translate('<@1> see https://example.com')).resolves.toBe(
      '<@1> さん、https://example.com を見てください',
    );
    expect(calls[0]?.url).toBe(
      'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/google/models/gemini-helium:generateContent',
    );
    expect(calls[0]?.body).not.toContain('example.com');
    expect(calls[0]?.body).toContain('Arkor');
    expect(spent()).toBe(400 * 1.5 + 40 * 7.5);
  });

  it('asks nothing for a message without words', async () => {
    const { translator, calls } = setup([]);

    await expect(translator.translate('🎉 https://example.com')).resolves.toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('gives nothing for another language', async () => {
    const { translator } = setup([gemini('other', '')]);

    await expect(translator.translate('Bonjour à tous')).resolves.toBeUndefined();
  });

  it('asks once more when a placeholder is lost', async () => {
    const { translator, calls } = setup([gemini('en', '見て'), gemini('en', '⟦0⟧ を見て')]);

    await expect(translator.translate('see `x`')).resolves.toBe('`x` を見て');
    expect(calls).toHaveLength(2);
  });

  it('tries again when Google is busy or unreachable', async () => {
    const { translator } = setup([refusal(503), new Error('reset'), gemini('en', 'はい、どうぞ')]);

    await expect(translator.translate('here you go')).resolves.toBe('はい、どうぞ');
  });

  it('pauses after refusals, longer each time, and goes on once a call works', async () => {
    const { translator, calls, clock, spent } = setup([
      refusal(403),
      refusal(403),
      gemini('en', 'やあ'),
      gemini('en', 'やあ'),
    ]);

    await expect(translator.translate('hello')).rejects.toThrow('403');
    await expect(translator.translate('hello')).rejects.toThrow('waiting');
    expect(calls).toHaveLength(1);

    clock.now += 60_000;

    await expect(translator.translate('hello')).rejects.toThrow('403');

    clock.now += 60_000;

    await expect(translator.translate('hello')).rejects.toThrow('waiting');
    expect(spent()).toBe(0);

    clock.now += 60_000;

    await expect(translator.translate('hello')).resolves.toBe('やあ');
    await expect(translator.translate('hello')).resolves.toBe('やあ');
  });

  it('makes no call the budget has no room for', async () => {
    const { translator, calls } = setup([], 0.05);

    await expect(translator.translate('hello')).rejects.toThrow('MAX_USD_PER_DAY');
    expect(calls).toHaveLength(0);
  });

  it.each([null, { candidatesTokenCount: undefined }])(
    'counts a call in full when its cost is unknown (%j)',
    async (usage) => {
      const { translator, spent } = setup([gemini('en', 'やあ', usage)]);
      await translator.translate('hello');

      expect(spent()).toBeGreaterThan(8192 * 7.5);
    },
  );

  it('does not repeat a call a safety filter stopped', async () => {
    const { translator, calls } = setup([
      Response.json({ candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} }),
    ]);

    await expect(translator.translate('hello')).rejects.toThrow('SAFETY');
    expect(calls).toHaveLength(1);
  });
});
