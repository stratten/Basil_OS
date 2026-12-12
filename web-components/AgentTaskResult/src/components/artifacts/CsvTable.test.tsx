// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import CsvTable from './CsvTable';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<Parameters<typeof CsvTable>[0]> & { content: string }) {
  act(() => {
    root.render(<CsvTable label="Table of data" {...props} />);
  });
}

function text(selector: string): string[] {
  return Array.from(container.querySelectorAll(selector)).map(node => node.textContent ?? '');
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('CsvTable', () => {
  it('draws the first row as column headers and the rest as rows', () => {
    render({ content: 'name,age\nAda,36\nGrace,45\n', path: '/tmp/people.csv' });
    expect(text('thead th[scope="col"]:not(.csv-table-corner)')).toEqual(['name', 'age']);
    expect(text('tbody tr:nth-child(1) td')).toEqual(['Ada', '36']);
    expect(text('tbody tr:nth-child(2) td')).toEqual(['Grace', '45']);
    expect(text('.csv-table-row-number')).toEqual(['1', '2']);
    expect(container.querySelector('.csv-table-summary')?.textContent).toBe('2 rows, 2 columns');
  });

  it('names the scrolling region for assistive technology and makes it focusable', () => {
    render({ content: 'a,b\n1,2\n', label: 'Table of people.csv' });
    const region = container.querySelector('[role="region"]');
    expect(region?.getAttribute('aria-label')).toBe('Table of people.csv');
    expect(region?.getAttribute('tabindex')).toBe('0');
  });

  it('reads a .tsv name as tab separated even when the text contains commas', () => {
    render({ content: 'city\tnote\nParis\tone, two\n', path: '/tmp/places.tsv' });
    expect(text('thead th[scope="col"]:not(.csv-table-corner)')).toEqual(['city', 'note']);
    expect(text('tbody td')).toEqual(['Paris', 'one, two']);
  });

  it('keeps quoted commas, doubled quotes, and embedded line breaks inside one cell', () => {
    render({ content: 'q,a\n"x, y","say ""hi""\nthere"\n', path: '/tmp/q.csv' });
    expect(text('tbody td')).toEqual(['x, y', 'say "hi"\nthere']);
  });

  it('draws cell text as text, never as markup', () => {
    render({ content: 'h\n<img src=x onerror=alert(1)>\n', path: '/tmp/x.csv' });
    expect(container.querySelector('img')).toBeNull();
    expect(text('tbody td')).toEqual(['<img src=x onerror=alert(1)>']);
  });

  it('labels a blank header cell by its position', () => {
    render({ content: 'a,,c\n1,2,3\n', path: '/tmp/b.csv' });
    expect(text('thead th[scope="col"]:not(.csv-table-corner)')).toEqual(['a', 'Column 2', 'c']);
    expect(container.querySelectorAll('thead th.is-unnamed')).toHaveLength(1);
  });

  it('pads a short row to the widest row so every row has every column', () => {
    render({ content: 'a,b,c\n1\n1,2,3\n', path: '/tmp/r.csv' });
    expect(container.querySelectorAll('tbody tr:nth-child(1) td')).toHaveLength(3);
    expect(text('tbody tr:nth-child(1) td')).toEqual(['1', '', '']);
  });

  it('says so when a file is empty', () => {
    render({ content: '', path: '/tmp/empty.csv' });
    expect(container.querySelector('table')).toBeNull();
    expect(container.textContent).toContain('This file has no rows.');
  });

  it('says so when a file has only a header row', () => {
    render({ content: 'a,b,c\n', path: '/tmp/head.csv' });
    expect(text('thead th[scope="col"]:not(.csv-table-corner)')).toEqual(['a', 'b', 'c']);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(0);
    expect(container.textContent).toContain('This file has column names and no rows.');
    expect(container.querySelector('.csv-table-summary')?.textContent).toBe('0 rows, 3 columns');
  });

  it('uses the singular for one row and one column', () => {
    render({ content: 'a\n1\n', path: '/tmp/one.csv' });
    expect(container.querySelector('.csv-table-summary')?.textContent).toBe('1 row, 1 column');
  });

  it('stops at the row limit and reports the full count', () => {
    const rows = Array.from({ length: 25 }, (_, index) => `r${index}`).join('\n');
    render({ content: `h\n${rows}\n`, path: '/tmp/big.csv', rowLimit: 10 });
    expect(container.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(container.querySelector('.csv-table-summary')?.textContent).toBe('25 rows, 1 column');
    expect(container.textContent).toContain('Showing the first 10 of 25 rows.');
  });

  it('gives a long cell its full text as a tooltip', () => {
    const long = 'x'.repeat(80);
    render({ content: `h\n${long}\nshort\n`, path: '/tmp/long.csv' });
    const cells = container.querySelectorAll('tbody td');
    expect(cells[0].getAttribute('title')).toBe(long);
    expect(cells[1].getAttribute('title')).toBeNull();
  });
});
