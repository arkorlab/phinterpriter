/** Discord refuses a longer message from a bot. */
export const MAX_MESSAGE_LENGTH = 2000;

/**
 * What a translation must carry over untouched: code, mentions, custom emoji, timestamps and URLs.
 * A URL ends at the first character outside ASCII, since Japanese often follows one without a space,
 * at a parenthesis it did not open, and before punctuation that ends the sentence.
 */
const UNTRANSLATABLE =
  /```[\s\S]*?```|`[^`\n]+`|<(?:@[!&]?|#|a?:\w+:|\/[^:>]+:)\d+>|<t:-?\d+(?::[a-zA-Z])?>|<id:\w+>|https?:\/\/(?:[!-'*-;=?-~]|\([!-'*-;=?-~]*\))+(?<![!"',.:;?])/gu;
const PLACEHOLDER = /⟦(\d+)⟧/gu;
const TRANSLATABLE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]|\p{Script=Latin}{2,}/u;

export interface MaskedText {
  readonly text: string;
  readonly parts: readonly string[];
}

/** The text with everything untranslatable replaced by `⟦0⟧`, `⟦1⟧`, and so on. */
export function mask(content: string): MaskedText {
  const parts: string[] = [];
  const text = content.replaceAll(UNTRANSLATABLE, (part) => `⟦${String(parts.push(part) - 1)}⟧`);
  return { text, parts };
}

export function unmask(text: string, parts: readonly string[]): string {
  return text.replaceAll(PLACEHOLDER, (placeholder, index) => parts[Number(index)] ?? placeholder);
}

/** Whether a translation kept every placeholder, each of them once. */
export function keptPlaceholders(text: string, parts: readonly string[]): boolean {
  const found = new Set([...text.matchAll(PLACEHOLDER)].map((match) => Number(match[1])));
  return (
    [...text.matchAll(PLACEHOLDER)].length === parts.length &&
    parts.every((_part, index) => found.has(index))
  );
}

/** Whether masked text holds any words: an emoji, a link or a snippet alone needs no translation. */
export function hasWords(masked: string): boolean {
  return TRANSLATABLE.test(masked.replaceAll(PLACEHOLDER, ' '));
}

/** Whether a message has anything for the translator. */
export function needsTranslation(content: string): boolean {
  return hasWords(mask(content).text);
}

const FENCE = '```';
const REOPENED = `${FENCE}\n`;

/** Where to end a piece of at most `limit`: after a line, a sentence or a word, if one ends late enough. */
function cut(text: string, limit: number): number {
  const earliest = limit / 2;
  for (const boundary of ['\n', '。', '. ', ' ']) {
    const at = text.lastIndexOf(boundary, limit - boundary.length);
    if (at >= earliest) return at + boundary.length;
  }
  // Never between the two halves of a surrogate pair.
  return /[\uD800-\uDBFF]/u.test(text.charAt(limit - 1)) ? limit - 1 : limit;
}

/**
 * The same place, or the start of the link, mention or snippet it would cut in two. Not one with
 * nothing before it but a code block opened again: splitting would never end.
 */
function outsideParts(text: string, end: number): number {
  const start = text.startsWith(REOPENED) ? REOPENED.length : 0;
  for (const { 0: part, index } of text.matchAll(UNTRANSLATABLE)) {
    if (index >= end) break;
    if (index > start && index + part.length > end && !part.startsWith(FENCE)) return index;
  }
  return end;
}

/** The text in messages Discord accepts. A code block cut in two is closed and opened again. */
export function splitMessage(content: string, limit = MAX_MESSAGE_LENGTH): string[] {
  const pieces: string[] = [];
  let rest = content.trim();
  while (rest.length > limit) {
    const end = outsideParts(rest, cut(rest, limit - FENCE.length - 1));
    let piece = rest.slice(0, end).trimEnd();
    rest = rest.slice(end);
    if (piece.split(FENCE).length % 2 === 0) {
      piece += `\n${FENCE}`;
      rest = REOPENED + rest;
    } else {
      rest = rest.trimStart();
    }
    pieces.push(piece);
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}
