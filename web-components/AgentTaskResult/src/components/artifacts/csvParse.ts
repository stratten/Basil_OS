export type DelimitedDelimiter = ',' | '\t' | ';';

export interface ParsedDelimitedText {
  /** The first record, always treated as the column names. */
  header: string[];
  /** The records after the first, at most `maxRows` of them. Every record, the header included, is padded with empty cells to `columnCount`. */
  rows: string[][];
  columnCount: number;
  /** How many records follow the header in the text, counting those past `maxRows` that were not kept. */
  totalRows: number;
  truncated: boolean;
  delimiter: DelimitedDelimiter;
}

export interface ParseDelimitedOptions {
  /** Defaults to the delimiter found in the first line, so a semicolon file from a European spreadsheet reads as columns. */
  delimiter?: DelimitedDelimiter;
  /** Records kept after the header. The rest are counted, not kept. Defaults to no limit. */
  maxRows?: number;
}

const BYTE_ORDER_MARK = '\uFEFF';
const CANDIDATE_DELIMITERS: DelimitedDelimiter[] = [',', '\t', ';'];
/** How much of the text is looked at to choose a delimiter. */
const DETECTION_WINDOW = 4096;

/** Whether a file's name says it is a table of delimited text. The backend files a .csv under "code", so a surface that learns the kind from the task, not from the native preview, uses the name. */
export function isDelimitedTextPath(path: string | undefined): boolean {
  return /\.(csv|tsv)$/i.test(path ?? '');
}

/** The delimiter a file's name promises, or undefined when the name does not say. */
export function delimiterForPath(path: string): DelimitedDelimiter | undefined {
  return /\.tsv$/i.test(path) ? '\t' : undefined;
}

/** The delimiter that appears most often in the first line outside quotes. A tie, or a line with none, reads as a comma. */
export function detectDelimiter(text: string): DelimitedDelimiter {
  const counts = new Map<DelimitedDelimiter, number>(CANDIDATE_DELIMITERS.map(delimiter => [delimiter, 0]));
  let inQuotes = false;
  const end = Math.min(text.length, DETECTION_WINDOW);
  for (let index = text.startsWith(BYTE_ORDER_MARK) ? 1 : 0; index < end; index += 1) {
    const char = text[index];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && (char === '\n' || char === '\r')) {
      break;
    } else if (!inQuotes && counts.has(char as DelimitedDelimiter)) {
      counts.set(char as DelimitedDelimiter, (counts.get(char as DelimitedDelimiter) ?? 0) + 1);
    }
  }
  let best: DelimitedDelimiter = ',';
  for (const delimiter of CANDIDATE_DELIMITERS) {
    if ((counts.get(delimiter) ?? 0) > (counts.get(best) ?? 0)) best = delimiter;
  }
  return best;
}

/**
 * Reads comma, tab, or semicolon separated text the way spreadsheets write it: a cell in quotes may hold the delimiter, a line break, and a doubled quote for a quote. The first record is the header. Nothing here builds markup, so a cell that looks like HTML is only ever text.
 *
 * Blank lines are skipped, a trailing line break adds no record, and a quote that is never closed takes the rest of the text as one cell instead of failing.
 */
export function parseDelimitedText(text: string, options: ParseDelimitedOptions = {}): ParsedDelimitedText {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const delimiter = options.delimiter ?? detectDelimiter(source);
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;

  let header: string[] | null = null;
  const rows: string[][] = [];
  let totalRows = 0;

  let record: string[] = [];
  let cell = '';
  let cellWasQuoted = false;
  let inQuotes = false;

  const endRecord = () => {
    record.push(cell);
    const isBlankLine = record.length === 1 && record[0] === '' && !cellWasQuoted;
    if (!isBlankLine) {
      if (header === null) {
        header = record;
      } else {
        totalRows += 1;
        if (rows.length < maxRows) rows.push(record);
      }
    }
    record = [];
    cell = '';
    cellWasQuoted = false;
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell === '' && !cellWasQuoted) {
      inQuotes = true;
      cellWasQuoted = true;
    } else if (char === delimiter) {
      record.push(cell);
      cell = '';
      cellWasQuoted = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      endRecord();
    } else {
      cell += char;
    }
  }
  // Text that does not end with a line break still has a last record. An empty tail after a line break has none.
  if (cell !== '' || cellWasQuoted || record.length > 0) endRecord();

  const finalHeader: string[] = header ?? [];
  const columnCount = rows.reduce((widest, row) => Math.max(widest, row.length), finalHeader.length);
  const pad = (cells: string[]): string[] => (cells.length < columnCount ? [...cells, ...new Array<string>(columnCount - cells.length).fill('')] : cells);

  return {
    header: pad(finalHeader),
    rows: rows.map(pad),
    columnCount,
    totalRows,
    truncated: totalRows > rows.length,
    delimiter,
  };
}
