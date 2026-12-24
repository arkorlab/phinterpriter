import { describe, expect, it } from 'vitest';

import {
  hasWords,
  keptPlaceholders,
  mask,
  needsTranslation,
  splitMessage,
  unmask,
} from '../src/text.ts';

describe('mask', () => {
  it.each([
    ['a URL followed by Japanese', 'https://example.com/a?b=1#cを見て', '⟦0⟧を見て'],
    ['a masked link', '[docs](https://example.com/x)', '[docs](⟦0⟧)'],
    ['a URL with parentheses', '(https://a.example/b_(c)#d)', '(⟦0⟧)'],
    ['a URL that ends a sentence', 'see https://a.example/b.c?d=e. ok', 'see ⟦0⟧. ok'],
    ['mentions', 'hey <@123> <@!4> <@&5> in <#6>', 'hey ⟦0⟧ ⟦1⟧ ⟦2⟧ in ⟦3⟧'],
    ['emoji and commands', '<:ok:1> <a:run:2> </deploy now:3>', '⟦0⟧ ⟦1⟧ ⟦2⟧'],
    ['timestamps', 'at <t:1700000000:R>', 'at ⟦0⟧'],
    ['inline code', 'run `pnpm i` now', 'run ⟦0⟧ now'],
    ['a code block', 'see\n```ts\nconst a = `b`;\n```\nok', 'see\n⟦0⟧\nok'],
  ])('takes out %s and puts it back', (_name, content, masked) => {
    const { text, parts } = mask(content);

    expect(text).toBe(masked);
    expect(unmask(text, parts)).toBe(content);
  });

  it('leaves a placeholder somebody typed as it is', () => {
    expect(unmask('⟦7⟧', [])).toBe('⟦7⟧');
  });
});

describe('keptPlaceholders', () => {
  it.each([
    ['⟦1⟧と⟦0⟧', true],
    ['⟦0⟧', false],
    ['⟦0⟧⟦0⟧', false],
    ['⟦0⟧⟦1⟧⟦2⟧', false],
    ['⟦0⟧⟦7⟧', false],
  ])('of %s is %s', (text, kept) => {
    expect(keptPlaceholders(text, ['a', 'b'])).toBe(kept);
  });
});

describe('hasWords', () => {
  it.each([
    ['How do I deploy?', true],
    ['デプロイできた', true],
    ['了解', true],
    ['🎉🎉', false],
    ['⟦0⟧ ⟦1⟧', false],
    ['+1', false],
    ['w', false],
    ['123 !?', false],
  ])('of %s is %s', (text, words) => {
    expect(hasWords(text)).toBe(words);
  });
});

describe('needsTranslation', () => {
  it.each([
    ['see https://a.example/words', true],
    ['https://a.example/words `code only` <@1>', false],
  ])('of %s is %s', (content, needed) => {
    expect(needsTranslation(content)).toBe(needed);
  });
});

describe('splitMessage', () => {
  it('keeps a message that fits whole', () => {
    expect(splitMessage('a'.repeat(2000))).toStrictEqual(['a'.repeat(2000)]);
    expect(splitMessage('  \n')).toStrictEqual([]);
  });

  it('cuts after a line, a sentence or a word', () => {
    expect(splitMessage(`${'a'.repeat(60)}\n${'b'.repeat(60)}`, 100)).toStrictEqual([
      'a'.repeat(60),
      'b'.repeat(60),
    ]);
    expect(splitMessage(`${'あ'.repeat(60)}。${'い'.repeat(60)}`, 100)).toStrictEqual([
      `${'あ'.repeat(60)}。`,
      'い'.repeat(60),
    ]);
  });

  it('never cuts a surrogate pair', () => {
    const pieces = splitMessage('🎉'.repeat(120), 100);

    expect(pieces.join('')).toBe('🎉'.repeat(120));
    for (const piece of pieces) expect(piece.isWellFormed()).toBe(true);
  });

  it('moves a link it would cut to the next message', () => {
    const link = `https://a.example/${'b'.repeat(40)}`;

    expect(splitMessage(`${'あ'.repeat(70)}${link}です`, 100)).toStrictEqual([
      'あ'.repeat(70),
      `${link}です`,
    ]);

    const longer = `https://a.example/${'b'.repeat(77)}`;

    expect(splitMessage(`See ${longer} now.`, 100)).toStrictEqual(['See', `${longer} now.`]);
  });

  it.each(['', 'x', '```\n', '```\nx ', 'words before\n```\n'])(
    'ends for a link longer than a message after %j',
    (before) => {
      const content = `${before}https://a.example/${'b'.repeat(500)}`;
      const pieces = splitMessage(content, 100);

      expect(pieces.length).toBeLessThan(10);
      expect(pieces.join('').replaceAll(/[`\s]/gu, '')).toBe(content.replaceAll(/[`\s]/gu, ''));
      for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(100);
    },
  );

  it('closes a code block it cuts and opens it again', () => {
    const pieces = splitMessage(`\`\`\`\n${'x = 1\n'.repeat(60)}\`\`\``, 100);

    expect(pieces.length).toBeGreaterThan(3);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(100);
      expect(piece.startsWith('```')).toBe(true);
      expect(piece.endsWith('```')).toBe(true);
    }
  });
});
