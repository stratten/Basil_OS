import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFilePreviewKind } from './filePreviewService';

// The side panel reviews whatever the backend snapshots for a task, while the pop-out preview window classifies files with this host's table. If the two drift, a file reads fine in the panel and shows "not supported" in the window.
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const BACKEND_CAPTURE = path.join(repoRoot, 'backend', 'src', 'api', 'services', 'agent_processing', 'lifecycle', 'runtime', 'artifact_revision_capture.py');

function backendReviewableExtensions(): string[] {
  const source = fs.readFileSync(BACKEND_CAPTURE, 'utf8');
  const block = source.slice(source.indexOf('_EXTENSION_KIND'));
  const table = block.slice(0, block.indexOf('\n}'));
  return [...table.matchAll(/"\.(\w+)":\s*"\w+"/g)].map((match) => match[1]);
}

describe('file preview kind parity', () => {
  it('reads the backend table', () => {
    expect(backendReviewableExtensions().length).toBeGreaterThan(10);
  });

  it('previews every extension the backend snapshots for task review', () => {
    const unsupported = backendReviewableExtensions().filter(
      (extension) => resolveFilePreviewKind(`/tmp/example.${extension}`) === 'unsupported',
    );
    expect(unsupported).toEqual([]);
  });
});
