import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

let FilesDisplay: typeof import('./ResultAttachments').FilesDisplay;
let ReferencePathsList: typeof import('./ResultAttachments').ReferencePathsList;

beforeAll(async () => {
  vi.stubGlobal('window', {});
  const module = await import('./ResultAttachments');
  FilesDisplay = module.FilesDisplay;
  ReferencePathsList = module.ReferencePathsList;
});

describe('FilesDisplay', () => {
  it('does not create attachments from result prose', () => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[]} resultText="File: /Users/example/unsafe-prose.txt" />
    );

    expect(markup).toBe('');
  });

  it('renders deleted files as non-clickable artifacts', () => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[{
        name: 'obsolete.txt',
        path: '/Users/example/obsolete.txt',
        operation: 'delete',
      }]} resultText="" />
    );

    expect(markup).toContain('Deleted: obsolete.txt');
    expect(markup).not.toContain('<button');
  });

  it('does not offer a preview for directories', () => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[{
        name: 'reports',
        path: '/Users/example/reports',
        kind: 'directory',
      }]} resultText="" />
    );

    expect(markup).toContain('Open /Users/example/reports');
    expect(markup).not.toContain('Preview /Users/example/reports');
    expect(markup).toContain('Open containing folder');
  });

  it.each([
    ['copy', 'Copied'],
    ['move', 'Moved'],
    ['rename', 'Renamed'],
  ])('shows %s source and destination paths', (operation, label) => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[{
        name: 'destination.txt',
        path: '/Users/example/destination.txt',
        sourcePath: '/Users/example/source.txt',
        operation,
      }]} resultText="" />
    );

    expect(markup).toContain(`${label}: /Users/example/source.txt → /Users/example/destination.txt`);
  });

  it('renders read files in a Retrieved sub-section with preview actions', () => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[{
        name: 'contract.pdf',
        path: '/Users/example/contract.pdf',
        operation: 'read',
      }]} resultText="" />
    );

    expect(markup).toContain('Retrieved');
    expect(markup).toContain('Retrieved: contract.pdf');
    expect(markup).toContain('<button');
    expect(markup).toContain('Open containing folder');
  });

  it('renders created files before the Retrieved sub-section', () => {
    const markup = renderToStaticMarkup(
      <FilesDisplay files={[
        {
          name: 'output.txt',
          path: '/Users/example/output.txt',
          operation: 'create',
        },
        {
          name: 'source.pdf',
          path: '/Users/example/source.pdf',
          operation: 'read',
        },
      ]} resultText="" />
    );

    const createdIndex = markup.indexOf('Created: output.txt');
    const retrievedHeaderIndex = markup.indexOf('Retrieved');
    const readIndex = markup.indexOf('Retrieved: source.pdf');

    expect(createdIndex).toBeGreaterThan(-1);
    expect(retrievedHeaderIndex).toBeGreaterThan(createdIndex);
    expect(readIndex).toBeGreaterThan(retrievedHeaderIndex);
  });

  describe('long file lists', () => {
    const createdFiles = (count: number) => Array.from({ length: count }, (_, index) => ({
      name: `file-${index}.txt`,
      path: `/Users/example/file-${index}.txt`,
      operation: 'create',
    }));
    const readFiles = (count: number) => Array.from({ length: count }, (_, index) => ({
      name: `ref-${index}.pdf`,
      path: `/Users/example/ref-${index}.pdf`,
      operation: 'read',
    }));
    const toggleText = (markup: string) => /class="basil-expandable-list__toggle"[^>]*>([^<]*)</.exec(markup)?.[1];

    it.each([1, 2])('offers no collapse for %i files', count => {
      const markup = renderToStaticMarkup(<FilesDisplay files={createdFiles(count)} resultText="" />);
      expect(toggleText(markup)).toBeUndefined();
    });

    it.each([3, 5, 20])('offers to show all %i files as soon as there are more than two, with every file still present for the expand', count => {
      const markup = renderToStaticMarkup(<FilesDisplay files={createdFiles(count)} resultText="" />);
      expect(toggleText(markup)).toBe(`Show all ${count} files`);
      expect(markup.match(/result-file-row"/g)).toHaveLength(count);
    });

    it('counts files, not the Retrieved label, so the label stays with its first file, changed files first', () => {
      const markup = renderToStaticMarkup(<FilesDisplay files={[...createdFiles(1), ...readFiles(6)]} resultText="" />);
      expect(toggleText(markup)).toBe('Show all 7 files');
      expect(markup.indexOf('Created: file-0.txt')).toBeLessThan(markup.indexOf('Retrieved</span>'));
      expect(markup).toContain('result-files__retrieved--after-changed');
      const group = /<div class="result-files__retrieved-group[^"]*">(.*?)<\/div><\/div>/.exec(markup)?.[1] ?? '';
      expect(group).toContain('Retrieved</span>');
      expect(group).toContain('Retrieved: ref-0.pdf');
      expect(group).not.toContain('ref-1.pdf');
    });

    it('draws no group around the label when every file was only read, and still keeps the label with the first file', () => {
      const markup = renderToStaticMarkup(<FilesDisplay files={readFiles(3)} resultText="" />);
      expect(toggleText(markup)).toBe('Show all 3 files');
      expect(markup).toContain('result-files__retrieved-group');
      expect(markup).not.toContain('result-files__retrieved--after-changed');
    });
  });
});

describe('ReferencePathsList', () => {
  it('lists the connections a run was told to use in the same chip list as its files', () => {
    const markup = renderToStaticMarkup(
      <ReferencePathsList
        paths={['/Users/example/brief.md']}
        connections={[{ id: 'conn-gmail', name: 'Gmail' }, { id: 'conn-gone', name: null }]}
      />
    );

    expect(markup.match(/class="attachment-list /g)).toHaveLength(1);
    expect(markup).toContain('brief.md');
    expect(markup).toContain('>Gmail<');
    expect(markup).toContain('Removed connection');
    expect(markup.match(/data-attachment-kind="connection"/g)).toHaveLength(2);
  });

  it('gives connections no open button and no Reveal in Finder', () => {
    const markup = renderToStaticMarkup(
      <ReferencePathsList paths={[]} connections={[{ id: 'conn-gmail', name: 'Gmail' }]} />
    );

    expect(markup).toContain('>Gmail<');
    expect(markup).not.toContain('<button');
  });

  it('draws the icon a connection carries, the bundled one for a known service, and the plain glyph for the rest', () => {
    const chosen = 'data:image/png;base64,QUJD';
    const markup = renderToStaticMarkup(
      <ReferencePathsList
        paths={[]}
        connections={[
          { id: 'conn-bridge', name: 'Bridge', server_url: 'basil-stdio://conn-bridge', icon_data_url: chosen },
          { id: 'conn-gmail', name: 'Gmail', server_url: 'https://gmailmcp.googleapis.com/mcp/v1', icon_data_url: null },
          { id: 'conn-plain', name: 'Plain', server_url: 'https://mcp.example.com/mcp', icon_data_url: null },
          { id: 'conn-gone', name: null, server_url: null, icon_data_url: null },
        ]}
      />
    );

    const sources = Array.from(markup.matchAll(/<img class="attachment-list__row-image" src="([^"]*)"/g), match => match[1]);
    expect(sources).toHaveLength(2);
    expect(sources[0]).toBe(chosen);
    expect(sources[1]).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  });

  it('draws nothing when there are neither files nor connections', () => {
    expect(renderToStaticMarkup(<ReferencePathsList paths={[]} />)).toBe('');
    expect(renderToStaticMarkup(<ReferencePathsList paths={[]} connections={[]} />)).toBe('');
  });
});
