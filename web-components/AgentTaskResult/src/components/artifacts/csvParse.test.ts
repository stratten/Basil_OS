import { describe, expect, it } from 'vitest';
import { delimiterForPath, detectDelimiter, isDelimitedTextPath, parseDelimitedText } from './csvParse';

describe('parseDelimitedText', () => {
  it('reads the first record as the header and the rest as rows', () => {
    const parsed = parseDelimitedText('name,qty\napple,3\npear,5\n');

    expect(parsed.header).toEqual(['name', 'qty']);
    expect(parsed.rows).toEqual([['apple', '3'], ['pear', '5']]);
    expect(parsed.columnCount).toBe(2);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.truncated).toBe(false);
  });

  it('returns nothing for empty text and for text with only blank lines', () => {
    for (const text of ['', '\n', '\r\n\r\n']) {
      const parsed = parseDelimitedText(text);
      expect(parsed.header).toEqual([]);
      expect(parsed.rows).toEqual([]);
      expect(parsed.columnCount).toBe(0);
    }
  });

  it('keeps a header with no rows', () => {
    const parsed = parseDelimitedText('a,b,c');

    expect(parsed.header).toEqual(['a', 'b', 'c']);
    expect(parsed.rows).toEqual([]);
    expect(parsed.totalRows).toBe(0);
  });

  it('lets a quoted cell hold the delimiter, a line break, and a doubled quote', () => {
    const parsed = parseDelimitedText('note,who\n"Hello, world","She said ""hi"""\n"line one\nline two",x\n');

    expect(parsed.rows).toEqual([
      ['Hello, world', 'She said "hi"'],
      ['line one\nline two', 'x'],
    ]);
  });

  it('keeps an empty quoted cell as a cell and an empty unquoted line as nothing', () => {
    const parsed = parseDelimitedText('a,b\n\n"",x\n\n');

    expect(parsed.rows).toEqual([['', 'x']]);
    expect(parsed.totalRows).toBe(1);
  });

  it('keeps a quoted blank line as a record with one empty cell', () => {
    const parsed = parseDelimitedText('a\n""\nb\n');

    expect(parsed.rows).toEqual([[''], ['b']]);
  });

  it('reads CRLF, LF, and a lone CR as the same line break', () => {
    expect(parseDelimitedText('a,b\r\n1,2\r\n3,4').rows).toEqual([['1', '2'], ['3', '4']]);
    expect(parseDelimitedText('a,b\r1,2\r3,4\r').rows).toEqual([['1', '2'], ['3', '4']]);
  });

  it('keeps empty cells at the start, middle, and end of a record', () => {
    const parsed = parseDelimitedText('a,b,c\n,,\n1,,3\n,2,');

    expect(parsed.rows).toEqual([['', '', ''], ['1', '', '3'], ['', '2', '']]);
  });

  it('drops a leading byte-order mark so the first column name is clean', () => {
    const parsed = parseDelimitedText('\uFEFFid,name\n1,Ada\n');

    expect(parsed.header).toEqual(['id', 'name']);
  });

  it('pads short records and the header to the widest record', () => {
    const parsed = parseDelimitedText('a,b\n1\n1,2,3,4\n');

    expect(parsed.columnCount).toBe(4);
    expect(parsed.header).toEqual(['a', 'b', '', '']);
    expect(parsed.rows).toEqual([['1', '', '', ''], ['1', '2', '3', '4']]);
  });

  it('keeps a quote that is not at the start of a cell as an ordinary character', () => {
    const parsed = parseDelimitedText('a,b\n5" pipe,say "x"\n');

    expect(parsed.rows).toEqual([['5" pipe', 'say "x"']]);
  });

  it('takes the rest of the text as one cell when a quote is never closed', () => {
    const parsed = parseDelimitedText('a,b\n1,"never closed,\nstill going');

    expect(parsed.rows).toEqual([['1', 'never closed,\nstill going']]);
  });

  it('keeps text that looks like markup as plain text', () => {
    const parsed = parseDelimitedText('x\n<img src=x onerror=alert(1)>\n');

    expect(parsed.rows).toEqual([['<img src=x onerror=alert(1)>']]);
  });

  it('keeps only the first rows past the limit and says how many there were', () => {
    const lines = ['n', ...Array.from({ length: 10 }, (_, index) => String(index))].join('\n');

    const parsed = parseDelimitedText(lines, { maxRows: 3 });

    expect(parsed.rows).toEqual([['0'], ['1'], ['2']]);
    expect(parsed.totalRows).toBe(10);
    expect(parsed.truncated).toBe(true);
  });

  it('does not call a file truncated when it has exactly the limit', () => {
    const parsed = parseDelimitedText('n\n1\n2\n3\n', { maxRows: 3 });

    expect(parsed.truncated).toBe(false);
  });

  it('reads a tab separated file, and a semicolon one, from the delimiter the first line uses', () => {
    expect(parseDelimitedText('a\tb\n1\t2\n').rows).toEqual([['1', '2']]);
    expect(parseDelimitedText('a;b\n1,5;2\n').rows).toEqual([['1,5', '2']]);
  });

  it('uses the delimiter it is given even when the first line suggests another', () => {
    const parsed = parseDelimitedText('a,b\tc\n1,2\t3\n', { delimiter: '\t' });

    expect(parsed.header).toEqual(['a,b', 'c']);
  });

  it('copes with a very wide record and many rows', () => {
    const wide = Array.from({ length: 500 }, (_, index) => `c${index}`).join(',');
    const text = [wide, ...Array.from({ length: 5000 }, () => wide)].join('\n');

    const parsed = parseDelimitedText(text);

    expect(parsed.columnCount).toBe(500);
    expect(parsed.totalRows).toBe(5000);
  });
});

describe('detectDelimiter', () => {
  it('prefers the delimiter used most in the first line', () => {
    expect(detectDelimiter('a,b,c\n')).toBe(',');
    expect(detectDelimiter('a\tb\tc\n')).toBe('\t');
    expect(detectDelimiter('a;b;c\n')).toBe(';');
  });

  it('ignores delimiters inside quotes', () => {
    expect(detectDelimiter('"a,b,c,d";x;y\n')).toBe(';');
  });

  it('reads a line with no delimiter, and empty text, as a comma', () => {
    expect(detectDelimiter('single\n')).toBe(',');
    expect(detectDelimiter('')).toBe(',');
  });

  it('only looks at the first line', () => {
    expect(detectDelimiter('a,b\n1;2;3;4;5\n')).toBe(',');
  });

  it('skips a byte-order mark', () => {
    expect(detectDelimiter('\uFEFFa\tb\n')).toBe('\t');
  });
});

describe('isDelimitedTextPath', () => {
  it('is true for .csv and .tsv names in any case and false for everything else', () => {
    expect(isDelimitedTextPath('/tmp/data.csv')).toBe(true);
    expect(isDelimitedTextPath('REPORT.CSV')).toBe(true);
    expect(isDelimitedTextPath('/tmp/data.tsv')).toBe(true);
    expect(isDelimitedTextPath('/tmp/data.csv.bak')).toBe(false);
    expect(isDelimitedTextPath('/tmp/csv')).toBe(false);
    expect(isDelimitedTextPath('/tmp/data.xlsx')).toBe(false);
    expect(isDelimitedTextPath(undefined)).toBe(false);
    expect(isDelimitedTextPath('')).toBe(false);
  });
});

describe('delimiterForPath', () => {
  it('promises a tab for a .tsv name in any case and nothing for other names', () => {
    expect(delimiterForPath('/tmp/data.tsv')).toBe('\t');
    expect(delimiterForPath('/tmp/DATA.TSV')).toBe('\t');
    expect(delimiterForPath('/tmp/data.csv')).toBeUndefined();
    expect(delimiterForPath('/tmp/tsv')).toBeUndefined();
  });
});
