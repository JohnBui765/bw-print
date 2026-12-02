// js/check/textcompare.js
//
// The text check: the engine may change colours and line weights, but never
// the words. This module extracts the words of every page with pdf.js, from
// the original and from the black-and-white version, and compares them page
// by page. The app (main thread) and the Node tests both use it; each passes
// in its own copy of pdf.js and the getDocument() options it needs (worker,
// cmaps, standard fonts).

// Returns { pages: [[word, word, ...], ...] } for a PDF.
export async function extractWords(pdfjsLib, bytes, documentParams = {}) {
  // pdf.js takes ownership of the buffer it is given, so always pass a copy.
  const loadingTask = pdfjsLib.getDocument({ ...documentParams, data: new Uint8Array(bytes) });
  try {
    const pdf = await loadingTask.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      pages.push(wordsOf(content.items));
      page.cleanup();
    }
    return { pages };
  } finally {
    await loadingTask.destroy();
  }
}

// Joins pdf.js text items into one string and splits it into words. Items are
// joined without spaces because pdf.js already inserts the spaces it sees; a
// line end becomes a line break.
export function wordsOf(items) {
  let text = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue; // marked-content markers
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return text.split(/\s+/u).filter((word) => word.length > 0);
}

// Compares two lists of words. Returns null when they match, or the first
// difference with a few words of context on each side.
export function firstDifference(inputWords, outputWords) {
  const length = Math.max(inputWords.length, outputWords.length);
  for (let index = 0; index < length; index += 1) {
    if (inputWords[index] !== outputWords[index]) {
      return {
        index,
        input: inputWords.slice(index, index + 5).join(' '),
        output: outputWords.slice(index, index + 5).join(' '),
      };
    }
  }
  return null;
}

// The full check. Returns the object that goes into report.checks.text:
// { ok, status: 'identical' | 'different' | 'failed', pages: [...], message? }
export async function compareText(pdfjsLib, inputBytes, outputBytes, documentParams = {}) {
  let input;
  let output;
  try {
    input = await extractWords(pdfjsLib, inputBytes, documentParams);
    output = await extractWords(pdfjsLib, outputBytes, documentParams);
  } catch (error) {
    return { ok: false, status: 'failed', pages: [], message: `Text could not be extracted: ${error?.message ?? error}` };
  }

  const pageCount = Math.max(input.pages.length, output.pages.length);
  const pages = [];
  for (let index = 0; index < pageCount; index += 1) {
    const inputWords = input.pages[index] ?? [];
    const outputWords = output.pages[index] ?? [];
    const difference = firstDifference(inputWords, outputWords);
    pages.push({
      page: index + 1,
      ok: difference === null,
      inputWords: inputWords.length,
      outputWords: outputWords.length,
      firstDifference: difference,
    });
  }
  const ok = pages.every((page) => page.ok) && input.pages.length === output.pages.length;
  return { ok, status: ok ? 'identical' : 'different', pages };
}
