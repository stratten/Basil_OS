import { describe, expect, it } from 'vitest';
import { splitJobOutputLines } from './backgroundJobOutputLines';

describe('splitJobOutputLines', () => {
  it('gives one entry per line and none for the final line break', () => {
    expect(splitJobOutputLines('one\ntwo\n', false)).toEqual(['one', 'two']);
    expect(splitJobOutputLines('one\ntwo', false)).toEqual(['one', 'two']);
  });

  it('keeps blank lines in the middle so the spacing of the log is kept', () => {
    expect(splitJobOutputLines('a\n\nb\n', false)).toEqual(['a', '', 'b']);
  });

  it('counts a Windows line ending as one break', () => {
    expect(splitJobOutputLines('a\r\nb\r\n', false)).toEqual(['a', 'b']);
  });

  it('keeps only what a progress bar finally shows on its line', () => {
    expect(splitJobOutputLines('10%\r50%\r100%\ndone\n', false)).toEqual(['100%', 'done']);
    expect(splitJobOutputLines('working\r\n', false)).toEqual(['working']);
  });

  it('is empty for no output, and a printed line break is one blank line', () => {
    expect(splitJobOutputLines('', false)).toEqual([]);
    expect(splitJobOutputLines('\n', false)).toEqual(['']);
  });

  it('leaves out the first line of a log that is only its end, because that line was cut part way through', () => {
    expect(splitJobOutputLines('le of the log\nfull line\nlast\n', true)).toEqual(['full line', 'last']);
  });

  it('keeps a single line even when the log is only its end', () => {
    expect(splitJobOutputLines('only line', true)).toEqual(['only line']);
  });

  it('keeps leading spaces and markup characters as they are', () => {
    expect(splitJobOutputLines('  indented <b>\n', false)).toEqual(['  indented <b>']);
  });
});
