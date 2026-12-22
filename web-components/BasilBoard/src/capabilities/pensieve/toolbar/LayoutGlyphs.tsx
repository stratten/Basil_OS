import type { ReactElement } from 'react';
import type { PensieveLayoutMode } from '../pensieveViews';

const GLYPH_PROPS = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.3,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

/** Grouped Cards: four cards. */
function GroupedCardsGlyph(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <rect x="2" y="2" width="5" height="5" rx="1.2" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" />
    </svg>
  );
}

/** Table: a framed grid with a header row and a column divider on the exact center line, so both columns are the same width. */
function TableGlyph(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <rect x="2" y="2" width="12" height="12" rx="1.5" />
      <path d="M2 6h12" />
      <path d="M2 10h12" />
      <path d="M8 6v8" />
    </svg>
  );
}

/** Constellation: a solid center with four planets on a faint orbit ring around it. */
function ConstellationGlyph(): ReactElement {
  return (
    <svg {...GLYPH_PROPS} stroke="none" fill="currentColor">
      <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.45" />
      <circle cx="8" cy="8" r="2.5" />
      <circle cx="12.3" cy="4.1" r="1.2" />
      <circle cx="12.9" cy="10.6" r="1.1" />
      <circle cx="7" cy="13.5" r="1.2" />
      <circle cx="2.5" cy="6" r="1.2" />
    </svg>
  );
}

export function LayoutGlyph({ mode }: { mode: PensieveLayoutMode }): ReactElement {
  if (mode === 'table') return <TableGlyph />;
  if (mode === 'constellation') return <ConstellationGlyph />;
  return <GroupedCardsGlyph />;
}
