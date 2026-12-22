import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FilePreviewService } from './filePreviewService';

describe('FilePreviewService', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-file-preview-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('previews UTF-8 text files and reports file availability', () => {
    const dir = makeTmpDir();
    const mdPath = path.join(dir, 'notes.md');
    fs.writeFileSync(mdPath, '# Hello Basil\n', 'utf-8');

    const svc = new FilePreviewService();
    try {
      const payload = svc.previewFile('req-1', mdPath, () => {});
      expect(payload.error).toBeUndefined();
      expect(payload.kind).toBe('markdown');
      expect(payload.content).toBe('# Hello Basil\n');
      expect(payload.name).toBe('notes.md');

      const available = svc.checkAvailability([mdPath, path.join(dir, 'missing.md')]);
      expect(available).toEqual([mdPath]);
    } finally {
      svc.dispose();
    }
  });

  it('previews PDF files with base64 dataUrl for cross-platform PDF.js rendering', () => {
    const dir = makeTmpDir();
    const pdfPath = path.join(dir, 'sample.pdf');
    fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%fake\n', 'utf-8'));

    const svc = new FilePreviewService();
    try {
      const payload = svc.previewFile('req-pdf', pdfPath, () => {});
      expect(payload.error).toBeUndefined();
      expect(payload.kind).toBe('pdf');
      expect(payload.dataUrl?.startsWith('data:application/pdf;base64,')).toBe(true);
    } finally {
      svc.dispose();
    }
  });

  it('returns an error payload cleanly when the target file does not exist', () => {
    const dir = makeTmpDir();
    const missing = path.join(dir, 'nope.txt');

    const svc = new FilePreviewService();
    try {
      const payload = svc.previewFile('req-missing', missing, () => {});
      expect(payload.error).toBeTruthy();
    } finally {
      svc.dispose();
    }
  });
});
