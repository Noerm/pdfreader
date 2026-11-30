import { describe, expect, it } from 'vitest';

import { parsePageSelection } from './pageSelection';

const PAGE_COUNT = 8;

describe('parsePageSelection', () => {
  it('parses ranges and single pages', () => {
    expect(parsePageSelection('1-3, 7', PAGE_COUNT)).toEqual({ pages: [1, 2, 3, 7] });
  });

  it('trims, de-duplicates and sorts', () => {
    expect(parsePageSelection(' 7,1-2,2 ', PAGE_COUNT)).toEqual({ pages: [1, 2, 7] });
  });

  it('accepts the last page', () => {
    expect(parsePageSelection('8', PAGE_COUNT)).toEqual({ pages: [8] });
  });

  it('reports blank input', () => {
    expect(parsePageSelection('', PAGE_COUNT)).toEqual({
      error: 'Enter page numbers, e.g. 1-3, 7',
    });
    expect(parsePageSelection('   ', PAGE_COUNT)).toEqual({
      error: 'Enter page numbers, e.g. 1-3, 7',
    });
  });

  it('reports out-of-range pages', () => {
    const error = { error: 'Pages must be between 1 and 8' };
    expect(parsePageSelection('0', PAGE_COUNT)).toEqual(error);
    expect(parsePageSelection('9', PAGE_COUNT)).toEqual(error);
    expect(parsePageSelection('2-9', PAGE_COUNT)).toEqual(error);
  });

  it('reports reversed ranges quoting the trimmed part', () => {
    expect(parsePageSelection('3-1', PAGE_COUNT)).toEqual({
      error: '"3-1" is a reversed range',
    });
    expect(parsePageSelection(' 5 - 2 , 1', PAGE_COUNT)).toEqual({
      error: '"5 - 2" is a reversed range',
    });
  });

  it('reports malformed parts', () => {
    const error = { error: 'Use numbers and ranges like 1-3, 7' };
    expect(parsePageSelection('abc', PAGE_COUNT)).toEqual(error);
    expect(parsePageSelection('1,,x', PAGE_COUNT)).toEqual(error);
  });
});
