import { describe, expect, it } from 'vitest';
import { buildColorPickerScript, colorHex, parseColorPickerRequest } from './appearanceColorPicker';

describe('appearance color picker', () => {
  it('accepts only known fields with components between 0 and 1', () => {
    expect(parseColorPickerRequest({ fieldId: 'primary', red: 0, green: 0.5, blue: 1 })).toEqual({ fieldId: 'primary', red: 0, green: 0.5, blue: 1 });
    expect(parseColorPickerRequest({ fieldId: 'accent', red: 0, green: 0, blue: 0 })).toBeNull();
    expect(parseColorPickerRequest({ fieldId: 'text', red: 1.2, green: 0, blue: 0 })).toBeNull();
    expect(parseColorPickerRequest({ fieldId: 'text', red: Number.NaN, green: 0, blue: 0 })).toBeNull();
    expect(parseColorPickerRequest({ fieldId: 'text', red: '1', green: 0, blue: 0 })).toBeNull();
  });

  it('seeds the panel with the current color and reports the field it was opened for', () => {
    expect(colorHex({ red: 1, green: 0.5, blue: 0 })).toBe('#ff8000');
    const script = buildColorPickerScript({ fieldId: 'background', red: 0, green: 0, blue: 1 });
    expect(script).toContain('"#0000ff"');
    expect(script).toContain('fieldId: "background"');
    expect(() => new Function(script)).not.toThrow();
  });
});
