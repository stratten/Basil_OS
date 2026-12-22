import { describe, expect, it } from 'vitest';
import { isAbsoluteLocalPath } from './isAbsoluteLocalPath';

describe('isAbsoluteLocalPath', () => {
  it('accepts POSIX, Windows drive, and Windows UNC absolute paths', () => {
    expect(isAbsoluteLocalPath('/Users/a/b.pdf')).toBe(true);
    expect(isAbsoluteLocalPath('C:\\Users\\a\\b.pdf')).toBe(true);
    expect(isAbsoluteLocalPath('C:/Users/a/b.pdf')).toBe(true);
    expect(isAbsoluteLocalPath('\\\\server\\share\\doc.pdf')).toBe(true);
  });

  it('rejects relative paths, URIs, and non-strings', () => {
    expect(isAbsoluteLocalPath('foo/bar.pdf')).toBe(false);
    expect(isAbsoluteLocalPath('../escape.pdf')).toBe(false);
    expect(isAbsoluteLocalPath('')).toBe(false);
    expect(isAbsoluteLocalPath('file:///Users/a/b.pdf')).toBe(false);
    expect(isAbsoluteLocalPath(undefined)).toBe(false);
    expect(isAbsoluteLocalPath(null)).toBe(false);
  });
});
