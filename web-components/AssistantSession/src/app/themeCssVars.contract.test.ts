// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { applyAssistantSessionTheme } from './themeCssVars';
import type { AssistantSessionThemePayload } from '../bridge/types';
import {
  CONTRACT_FONT_FIXTURE,
  CONTRACT_THEME_FIXTURE,
  FULL_THEME_TOKENS,
  assertAppliesThemeTokens,
} from '@shared/theme/webThemeContractSuite';
import { resolveHostFontStack } from '@shared/theme/webTheme';

const NON_DERIVED_TOKENS = FULL_THEME_TOKENS.filter((token) => token !== 'separatorColor');

describe('Assistant Session theme contract', () => {
  it('applies every non-derived theme token verbatim', () => {
    assertAppliesThemeTokens(
      (theme) => applyAssistantSessionTheme({ ...theme, preferredFontName: CONTRACT_FONT_FIXTURE.fontFamily } as AssistantSessionThemePayload),
      NON_DERIVED_TOKENS,
    );
  });

  it('derives separatorColor from secondary via color-mix instead of echoing the fixture value', () => {
    applyAssistantSessionTheme({
      ...CONTRACT_THEME_FIXTURE,
      preferredFontName: CONTRACT_FONT_FIXTURE.fontFamily,
    } as AssistantSessionThemePayload);
    const separator = document.documentElement.style.getPropertyValue('--separator-color');
    expect(separator).toBe(`color-mix(in srgb, ${CONTRACT_THEME_FIXTURE.secondary} 18%, transparent)`);
    expect(separator).not.toBe(CONTRACT_THEME_FIXTURE.separatorColor);
  });

  it('maps preferredFontName onto all three font custom properties', () => {
    applyAssistantSessionTheme({
      ...CONTRACT_THEME_FIXTURE,
      preferredFontName: 'Basil-Contract-Single',
    } as AssistantSessionThemePayload);
    const style = document.documentElement.style;
    const stack = resolveHostFontStack('Basil-Contract-Single');
    expect(stack.startsWith("'Basil-Contract-Single'")).toBe(true);
    expect(style.getPropertyValue('--font-family')).toBe(stack);
    expect(style.getPropertyValue('--font-family-medium')).toBe(stack);
    expect(style.getPropertyValue('--font-family-bold')).toBe(stack);
  });
});
