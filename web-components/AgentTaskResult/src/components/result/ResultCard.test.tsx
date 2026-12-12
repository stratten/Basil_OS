// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/bridge', () => ({
  copyRichTextToClipboard: vi.fn(),
  copyToClipboard: vi.fn(),
}));

import { ResultCard } from './ResultCard';

function render(props: { label: string; badge?: React.ReactNode }): Document {
  const markup = renderToStaticMarkup(
    <ResultCard label={props.label} badge={props.badge} copyText="the answer">
      <p>the answer</p>
    </ResultCard>,
  );
  return new DOMParser().parseFromString(`<body>${markup}</body>`, 'text/html');
}

describe('ResultCard', () => {
  it('is an emphasis card whose band carries the label, the badge and the copy buttons, with the answer in the body below', () => {
    const doc = render({ label: 'Result:', badge: <span className="result-provisional-badge">Provisional</span> });

    const card = doc.querySelector('.result-card');
    expect(card?.classList.contains('emphasis-card')).toBe(true);
    const band = doc.querySelector('.result-card__band');
    expect(band?.textContent).toBe('Result:Provisional');
    expect(band?.querySelector('button[aria-label="Copy rich text"]')).not.toBeNull();
    expect(band?.querySelector('button[aria-label="Copy markdown"]')).not.toBeNull();
    const body = doc.querySelector('.result-card__body');
    expect(body?.textContent).toBe('the answer');
    expect(body?.querySelector('button')).toBeNull();
    expect(band?.compareDocumentPosition(body as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps the run-overview jump target on the band, so a jump to the result still finds it', () => {
    const doc = render({ label: 'Partial Result:' });

    expect(doc.querySelectorAll('[data-run-section="result"]')).toHaveLength(1);
    expect(doc.querySelector('[data-run-section="result"]')?.classList.contains('result-card__band')).toBe(true);
    expect(doc.querySelector('.result-label')?.textContent).toBe('Partial Result:');
  });
});
