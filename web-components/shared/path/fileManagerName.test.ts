import { describe, expect, it } from 'vitest';
import { fileManagerName } from './fileManagerName';

describe('fileManagerName', () => {
  it('calls the file manager Finder on macOS', () => {
    expect(fileManagerName('MacIntel')).toBe('Finder');
    expect(fileManagerName('macOS')).toBe('Finder');
  });

  it('calls it File Explorer on Windows', () => {
    expect(fileManagerName('Win32')).toBe('File Explorer');
  });

  it('calls it Files on Linux', () => {
    expect(fileManagerName('Linux x86_64')).toBe('Files');
    expect(fileManagerName('Linux aarch64')).toBe('Files');
  });
});
