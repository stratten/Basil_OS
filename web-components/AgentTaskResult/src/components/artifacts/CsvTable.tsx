import { useMemo } from 'react';
import { delimiterForPath, parseDelimitedText } from './csvParse';

/** Rows drawn before the table stops and says how many it left out. Every drawn row is real page content, so Find in the window can reach each one; drawing all of a very large file would make the page unusable. */
export const CSV_TABLE_ROW_LIMIT = 2000;

interface CsvTableProps {
  content: string;
  /** The file's path or name. A .tsv name decides the delimiter; any other name leaves it to the first line. */
  path?: string;
  /** Names the scrolling table region for assistive technology. */
  label: string;
  rowLimit?: number;
}

function plural(count: number, singular: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : `${singular}s`}`;
}

/** Draws delimited text as a table with the first row as its column names. The columns and rows scroll inside one frame so a wide file never widens the window, and the header stays in view while the rows scroll. Cells are text only. */
export default function CsvTable({ content, path, label, rowLimit = CSV_TABLE_ROW_LIMIT }: CsvTableProps) {
  const parsed = useMemo(
    () => parseDelimitedText(content, { delimiter: delimiterForPath(path ?? ''), maxRows: rowLimit }),
    [content, path, rowLimit],
  );

  if (parsed.columnCount === 0) {
    return <p className="csv-table-empty" role="status">This file has no rows.</p>;
  }

  return (
    <div className="csv-table-view">
      <p className="csv-table-summary" role="status">
        {plural(parsed.totalRows, 'row')}, {plural(parsed.columnCount, 'column')}
      </p>
      <div className="csv-table-scroll" role="region" aria-label={label} tabIndex={0}>
        <table className="csv-table">
          <thead>
            <tr>
              <th scope="col" className="csv-table-corner" aria-label="Row number" />
              {parsed.header.map((name, column) => (
                <th key={column} scope="col" className={name === '' ? 'is-unnamed' : undefined} title={name || undefined}>
                  {name === '' ? `Column ${column + 1}` : name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {parsed.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <th scope="row" className="csv-table-row-number">{rowIndex + 1}</th>
                {row.map((cell, column) => (
                  <td key={column} title={cell.length > 60 ? cell : undefined}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {parsed.totalRows === 0 && <p className="csv-table-note">This file has column names and no rows.</p>}
      {parsed.truncated && (
        <p className="csv-table-note">
          Showing the first {parsed.rows.length.toLocaleString('en-US')} of {parsed.totalRows.toLocaleString('en-US')} rows. Use Open File to see the rest.
        </p>
      )}
    </div>
  );
}
