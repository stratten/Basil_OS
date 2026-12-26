import type { ReactNode } from 'react';

function ToolbarGlyph({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Item types and their fields: a small table of rows and a label column. */
export function TypesAndFieldsGlyph() {
  return (
    <ToolbarGlyph>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 10v10" />
    </ToolbarGlyph>
  );
}

/** Link backfill: two chain links. */
export function BackfillLinksGlyph() {
  return (
    <ToolbarGlyph>
      <path d="M10 14a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7l1-1" />
    </ToolbarGlyph>
  );
}

/** The view's spec JSON: curly braces. */
export function SpecJsonGlyph() {
  return (
    <ToolbarGlyph>
      <path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1" />
    </ToolbarGlyph>
  );
}
