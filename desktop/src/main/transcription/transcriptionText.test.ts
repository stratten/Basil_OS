import { describe, expect, it } from 'vitest';
import { applyTextReplacements, clipboardTextForTranscription, hotkeyDisplayString, parseTextReplacementRules } from './transcriptionText';

describe('applyTextReplacements', () => {
  it('replaces whole phrases case-insensitively and lets any whitespace match a space', () => {
    const rules = [{ source: 'basil os', replacement: 'BasilOS' }];
    expect(applyTextReplacements('I use Basil   OS daily', rules)).toBe('I use BasilOS daily');
    expect(applyTextReplacements('I use Basil\nos daily', rules)).toBe('I use BasilOS daily');
  });

  it('does not match inside a longer word, including non-ASCII letters', () => {
    const rules = [{ source: 'cat', replacement: 'dog' }];
    expect(applyTextReplacements('concatenate cat', rules)).toBe('concatenate dog');
    expect(applyTextReplacements('écat cat', rules)).toBe('écat dog');
  });

  it('prefers the longest source and keeps the original order on ties', () => {
    const rules = [
      { source: 'new', replacement: 'NEW' },
      { source: 'new york', replacement: 'NYC' },
      { source: 'abc', replacement: 'first' },
      { source: 'ABC', replacement: 'second' },
    ];
    expect(applyTextReplacements('new york is new, abc', rules)).toBe('NYC is NEW, first');
  });

  it('treats regex characters in a source literally and ignores blank sources', () => {
    const rules = [
      { source: 'c++', replacement: 'C plus plus' },
      { source: '   ', replacement: 'nothing' },
    ];
    expect(applyTextReplacements('I like c++ code', rules)).toBe('I like C plus plus code');
    expect(applyTextReplacements('', rules)).toBe('');
  });
});

describe('clipboardTextForTranscription', () => {
  it('trims, normalizes, and appends one space, or copies nothing for empty text', () => {
    expect(clipboardTextForTranscription('  hello basil  ', [{ source: 'basil', replacement: 'Basil' }])).toBe('hello Basil ');
    expect(clipboardTextForTranscription('   ', [])).toBe('');
  });
});

describe('parseTextReplacementRules', () => {
  it('keeps only well-formed rules', () => {
    expect(parseTextReplacementRules([{ source: 'a', replacement: 'b' }, { source: 1 }, null, 'x'])).toEqual([{ source: 'a', replacement: 'b' }]);
    expect(parseTextReplacementRules(undefined)).toEqual([]);
  });
});

describe('hotkeyDisplayString', () => {
  it('shows a double press as the symbol twice and a chord as modifiers plus key', () => {
    expect(hotkeyDisplayString({ is_double_press: true, double_press_key: 'command' }, 'darwin')).toBe('⌘⌘');
    expect(hotkeyDisplayString({ key: 'space', modifiers: ['option'] }, 'darwin')).toBe('⌥␣');
    expect(hotkeyDisplayString({ key: 'k', modifiers: ['control', 'shift'] }, 'darwin')).toBe('⌃⇧K');
    expect(hotkeyDisplayString(null)).toBeNull();
    expect(hotkeyDisplayString({ key: 'space', modifiers: ['option', 'shift'] }, 'linux')).toBe('Alt+Shift+Space');
    expect(hotkeyDisplayString({ is_double_press: true, double_press_key: 'option' }, 'win32')).toBe('Alt Alt');
  });
});
