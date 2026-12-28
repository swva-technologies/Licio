// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How long a story takes to read (SPEC §6.3).  The estimate is of the article or
// the text post, never of the summary a card or a story page shows, and a story
// of unknown length has no estimate.

const WORDS_PER_MINUTE = 200;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Words in a text.  By segment, not by space: Chinese, Japanese and Thai text
 *  has no spaces to split on. */
export function countWords(text: string): number {
  let words = 0;
  for (const segment of segmenter.segment(text)) if (segment.isWordLike === true) words += 1;
  return words;
}

/** Whole minutes for the wire, where 0 says "unknown" and shows nothing. */
export function readingMinutes(wordCount: number | null): number {
  return wordCount === null ? 0 : Math.ceil(wordCount / WORDS_PER_MINUTE);
}
