export type PageSelectionResult = { pages: number[] } | { error: string };

const BLANK_ERROR = 'Enter page numbers, e.g. 1-3, 7';
const FORMAT_ERROR = 'Use numbers and ranges like 1-3, 7';

const SINGLE = /^\d+$/;
const RANGE = /^(\d+)\s*-\s*(\d+)$/;

/**
 * Parses a user-typed page selection such as "1-3, 7" into a sorted,
 * de-duplicated list of 1-based page numbers. Returns a readable error for the
 * first problem found, scanning parts left to right.
 */
export function parsePageSelection(input: string, pageCount: number): PageSelectionResult {
  if (input.trim() === '') {
    return { error: BLANK_ERROR };
  }

  const parts = input
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

  if (parts.length === 0) {
    return { error: FORMAT_ERROR };
  }

  const outOfRange = { error: `Pages must be between 1 and ${pageCount}` };
  const pages = new Set<number>();

  for (const part of parts) {
    if (SINGLE.test(part)) {
      const page = Number(part);
      if (page < 1 || page > pageCount) {
        return outOfRange;
      }
      pages.add(page);
      continue;
    }

    const match = RANGE.exec(part);
    if (!match) {
      return { error: FORMAT_ERROR };
    }

    const start = Number(match[1]);
    const end = Number(match[2]);
    if (start > end) {
      return { error: `"${part}" is a reversed range` };
    }
    if (start < 1 || end > pageCount) {
      return outOfRange;
    }
    for (let page = start; page <= end; page++) {
      pages.add(page);
    }
  }

  return { pages: [...pages].sort((a, b) => a - b) };
}
