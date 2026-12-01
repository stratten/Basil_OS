import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { END_OF_SPEECH_COUNTDOWN_SECONDS } from './captureCountdown';
import EndOfSpeechRing from './EndOfSpeechRing';

const SIZE = 56;
const STROKE = 3;
const CIRCUMFERENCE = 2 * Math.PI * (SIZE / 2 - STROKE);

function dashOffset(secondsRemaining: number): number {
  const markup = renderToStaticMarkup(createElement(EndOfSpeechRing, { size: SIZE, secondsRemaining }));
  const match = /stroke-dashoffset="([^"]+)"/.exec(markup);
  expect(match).not.toBeNull();
  return Number(match![1]);
}

describe('EndOfSpeechRing', () => {
  it('is a full ring at the whole countdown and half a ring at half of it', () => {
    expect(dashOffset(END_OF_SPEECH_COUNTDOWN_SECONDS)).toBeCloseTo(0);
    expect(dashOffset(END_OF_SPEECH_COUNTDOWN_SECONDS / 2)).toBeCloseTo(CIRCUMFERENCE / 2);
  });

  it('is empty at zero or for a value that is not a number, and never more than full above the countdown', () => {
    expect(dashOffset(0)).toBeCloseTo(CIRCUMFERENCE);
    expect(dashOffset(Number.NaN)).toBeCloseTo(CIRCUMFERENCE);
    expect(dashOffset(99)).toBeCloseTo(0);
  });

  it('draws the orange-to-red gradient and takes the stroke width it is given', () => {
    const markup = renderToStaticMarkup(createElement(EndOfSpeechRing, { size: 24, secondsRemaining: 1, strokeWidth: 2 }));

    expect(markup).toContain('stop-color="orange"');
    expect(markup).toContain('stop-color="red"');
    expect(markup).toContain('stroke-width="2"');
  });

  it('gives two rings on screen at once their own gradient, so removing one cannot unpaint the other', () => {
    const markup = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        createElement(EndOfSpeechRing, { size: SIZE, secondsRemaining: 1 }),
        createElement(EndOfSpeechRing, { size: 24, secondsRemaining: 2 }),
      ),
    );
    const ids = [...markup.matchAll(/url\(#([^)]+)\)/g)].map(match => match[1]);

    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(markup).toContain(`id="${ids[0]}"`);
    expect(markup).toContain(`id="${ids[1]}"`);
  });
});
