import { describe, expect, it } from 'vitest';
import { RECENT_TURNS_SHOWN } from './turnFold';
import {
  OPEN_EARLIER_TURNS,
  closeEarlierTurn,
  collapseAllEarlierTurns,
  expandAllEarlierTurns,
  isRunRevealed,
  keepVisibleTurnsOpen,
  openEarlierTurn,
  pruneTurnOverrides,
  recentEarlierTurnIds,
  resolveExpandedTurns,
  revealEarlierTurn,
  toggleEarlierTurn,
  trimTurnOverridesForMode,
} from './expandedTurns';

// Five earlier turns, so the two newest (d, e) start open and a, b, c start closed.
const CHAIN = ['a', 'b', 'c', 'd', 'e'];

describe('expandedTurns', () => {
  it('keeps the latest two earlier turns open, which with the current turn is the rail threshold of three', () => {
    expect(OPEN_EARLIER_TURNS).toBe(RECENT_TURNS_SHOWN - 1);
    expect(OPEN_EARLIER_TURNS).toBe(2);
    expect(recentEarlierTurnIds(CHAIN)).toEqual(['d', 'e']);
    expect(resolveExpandedTurns([], CHAIN)).toEqual(['d', 'e']);
  });

  it('opens every earlier turn of a short chain and none of an empty one', () => {
    expect(resolveExpandedTurns([], ['a'])).toEqual(['a']);
    expect(resolveExpandedTurns([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(resolveExpandedTurns([], [])).toEqual([]);
  });

  it('trails the chain: a new turn opens the one that was current and closes the oldest of the window', () => {
    expect(resolveExpandedTurns([], [...CHAIN, 'f'])).toEqual(['e', 'f']);
    expect(resolveExpandedTurns([], [...CHAIN, 'f', 'g'])).toEqual(['f', 'g']);
  });

  it('lets a decision override the trailing default, and prunes decisions about turns that are gone', () => {
    expect(resolveExpandedTurns([{ id: 'e', open: false }], CHAIN)).toEqual(['d']);
    expect(resolveExpandedTurns([{ id: 'a', open: true }], CHAIN)).toEqual(['a', 'd', 'e']);
    expect(pruneTurnOverrides([{ id: 'gone', open: true }, { id: 'a', open: true }], CHAIN)).toEqual([{ id: 'a', open: true }]);
  });

  it('keeps a turn the reader opened open after it leaves the trailing window', () => {
    const afterOpen = openEarlierTurn([], 'single', CHAIN, 'a');
    expect(resolveExpandedTurns(afterOpen, [...CHAIN, 'f', 'g'])).toEqual(['a', 'f', 'g']);
  });

  it('records no decision for a recent turn that is opened, and a closed decision for one that is closed', () => {
    expect(openEarlierTurn([{ id: 'e', open: false }], 'single', CHAIN, 'e')).toEqual([]);
    expect(closeEarlierTurn([], CHAIN, 'e')).toEqual([{ id: 'e', open: false }]);
    expect(closeEarlierTurn([{ id: 'a', open: true }], CHAIN, 'a')).toEqual([]);
  });

  it('opens an older turn in single mode by closing the older turn that was open, and leaves the recent ones', () => {
    const first = openEarlierTurn([], 'single', CHAIN, 'a');
    const second = openEarlierTurn(first, 'single', CHAIN, 'b');
    expect(resolveExpandedTurns(second, CHAIN)).toEqual(['b', 'd', 'e']);
  });

  it('opens an older turn in multiple mode without closing anything', () => {
    const first = openEarlierTurn([], 'multiple', CHAIN, 'a');
    const second = openEarlierTurn(first, 'multiple', CHAIN, 'b');
    expect(resolveExpandedTurns(second, CHAIN)).toEqual(['a', 'b', 'd', 'e']);
  });

  it('toggles a turn open and closed', () => {
    const opened = toggleEarlierTurn([], 'single', CHAIN, 'a');
    expect(resolveExpandedTurns(opened, CHAIN)).toEqual(['a', 'd', 'e']);
    expect(resolveExpandedTurns(toggleEarlierTurn(opened, 'single', CHAIN, 'a'), CHAIN)).toEqual(['d', 'e']);
    const closedRecent = toggleEarlierTurn([], 'single', CHAIN, 'e');
    expect(resolveExpandedTurns(closedRecent, CHAIN)).toEqual(['d']);
    expect(resolveExpandedTurns(toggleEarlierTurn(closedRecent, 'single', CHAIN, 'e'), CHAIN)).toEqual(['d', 'e']);
  });

  it('trims to the most recently opened older turn when switching to single mode, and keeps the recent turns as they are', () => {
    const overrides = [{ id: 'a', open: true }, { id: 'e', open: false }, { id: 'b', open: true }];
    expect(trimTurnOverridesForMode(overrides, 'single', CHAIN)).toEqual([{ id: 'e', open: false }, { id: 'b', open: true }]);
    expect(trimTurnOverridesForMode(overrides, 'multiple', CHAIN)).toEqual(overrides);
    expect(trimTurnOverridesForMode([{ id: 'a', open: true }], 'single', CHAIN)).toEqual([{ id: 'a', open: true }]);
  });

  it('expands every earlier turn and collapses every earlier turn, including the recent ones', () => {
    expect(resolveExpandedTurns(expandAllEarlierTurns(CHAIN), CHAIN)).toEqual(CHAIN);
    expect(resolveExpandedTurns(collapseAllEarlierTurns(CHAIN), CHAIN)).toEqual([]);
    expect(resolveExpandedTurns(collapseAllEarlierTurns([]), [])).toEqual([]);
  });

  it('shows a collapsed recent turn again after expand all', () => {
    const collapsed = collapseAllEarlierTurns(CHAIN);
    expect(resolveExpandedTurns(collapsed, CHAIN)).toEqual([]);
    expect(resolveExpandedTurns(expandAllEarlierTurns(CHAIN), CHAIN)).toEqual(CHAIN);
  });

  it('reveals a navigated earlier turn by opening it, in both modes', () => {
    expect(isRunRevealed(['d', 'e'], 'a', true)).toBe(false);
    expect(isRunRevealed(['a', 'd', 'e'], 'a', true)).toBe(true);
    expect(resolveExpandedTurns(revealEarlierTurn([], 'single', CHAIN, 'a', true), CHAIN)).toEqual(['a', 'd', 'e']);
    expect(resolveExpandedTurns(revealEarlierTurn([{ id: 'b', open: true }], 'single', CHAIN, 'a', true), CHAIN)).toEqual(['a', 'd', 'e']);
    expect(resolveExpandedTurns(revealEarlierTurn([{ id: 'b', open: true }], 'multiple', CHAIN, 'a', true), CHAIN)).toEqual(['a', 'b', 'd', 'e']);
  });

  it('leaves the open turns alone when navigating to the current run or to a turn that is already open', () => {
    const overrides = [{ id: 'a', open: true }];
    expect(isRunRevealed(['a', 'd', 'e'], 'current', false)).toBe(true);
    expect(revealEarlierTurn(overrides, 'single', CHAIN, 'current', false)).toEqual(overrides);
    expect(revealEarlierTurn(overrides, 'single', CHAIN, 'a', true)).toEqual(overrides);
  });

  describe('keepVisibleTurnsOpen', () => {
    const grown = [...CHAIN, 'f'];

    it('keeps the turn that would close when it is the first one in view', () => {
      const kept = keepVisibleTurnsOpen([], CHAIN, grown, () => 'd');
      expect(resolveExpandedTurns(kept, grown)).toEqual(['d', 'e', 'f']);
    });

    it('keeps a turn that would close when the viewport starts above it', () => {
      const kept = keepVisibleTurnsOpen([], CHAIN, grown, () => 'b');
      expect(resolveExpandedTurns(kept, grown)).toEqual(['d', 'e', 'f']);
    });

    it('lets the turn close when the viewport has moved past it', () => {
      expect(resolveExpandedTurns(keepVisibleTurnsOpen([], CHAIN, grown, () => 'e'), grown)).toEqual(['e', 'f']);
      expect(resolveExpandedTurns(keepVisibleTurnsOpen([], CHAIN, grown, () => null), grown)).toEqual(['e', 'f']);
    });

    it('does not read the page when no turn would close', () => {
      const read = () => { throw new Error('the page should not be read'); };
      expect(keepVisibleTurnsOpen([], ['a'], ['a', 'b'], read)).toEqual([]);
      expect(keepVisibleTurnsOpen([], CHAIN, CHAIN, read)).toEqual([]);
    });

    it('leaves a turn the reader closed, or an unrelated chain, alone', () => {
      const closedByReader = [{ id: 'd', open: false }];
      expect(resolveExpandedTurns(keepVisibleTurnsOpen(closedByReader, CHAIN, grown, () => 'a'), grown)).toEqual(['e', 'f']);
      expect(keepVisibleTurnsOpen([], CHAIN, ['x', 'y', 'z'], () => 'x')).toEqual([]);
    });

    it('keeps the turn open as the window keeps sliding', () => {
      const kept = keepVisibleTurnsOpen([], CHAIN, grown, () => 'd');
      expect(resolveExpandedTurns(kept, [...grown, 'g', 'h'])).toEqual(['d', 'g', 'h']);
    });
  });
});
