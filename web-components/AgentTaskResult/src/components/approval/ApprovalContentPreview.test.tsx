import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ApprovalContentPreview from './ApprovalContentPreview';
import ApprovalRequestDetails from '../interaction/ApprovalRequestDetails';
import { approvalExplanationFromContext, parseContentPreview } from '../../services/approvalExplanation';
import type { UserInteraction } from '../interaction/userInteractions';

const LONG_BODY = `Hello Dana,\n\n${'This is a long paragraph of the email. '.repeat(40)}\n\nBest,\nStratten`;

describe('ApprovalContentPreview', () => {
  it('shows each label with its value, keeping the message text whole and with its line breaks', () => {
    const markup = renderToStaticMarkup(
      <ApprovalContentPreview
        entries={[
          { label: 'To', value: 'dana@example.com', truncated: false },
          { label: 'Subject', value: 'Proposal', truncated: false },
          { label: 'Message', value: LONG_BODY, truncated: false },
        ]}
      />,
    );

    expect(markup).toContain('aria-label="What will be sent"');
    expect(markup).toContain('dana@example.com');
    expect(markup).toContain('Proposal');
    expect(markup).toContain(`<div class="approval-content-preview__value approval-content-preview__value--message">${LONG_BODY}</div>`);
    expect(markup).not.toContain('role="note"');
  });

  it('labels what the agent wrote as the agent\'s and shows it beside the checked recipient and subject', () => {
    const markup = renderToStaticMarkup(
      <ApprovalContentPreview
        entries={[
          { label: 'To', value: 'dana@example.com', truncated: false },
          { label: 'Subject', value: 'Proposal', truncated: false },
          { label: 'From the agent', value: LONG_BODY, truncated: false, source: 'agent' },
        ]}
      />,
    );

    expect(markup).toContain('From the agent');
    expect(markup).toContain('Written by the agent. Basil has not checked it against what is sent.');
    expect(markup.indexOf('Subject')).toBeLessThan(markup.indexOf('From the agent'));
    expect(markup).toContain(LONG_BODY);
    expect(markup.match(/Written by the agent/g)).toHaveLength(1);
  });

  it('says when the backend shortened a value', () => {
    const markup = renderToStaticMarkup(<ApprovalContentPreview entries={[{ label: 'Message', value: 'cut', truncated: true }]} />);

    expect(markup).toContain('role="note"');
    expect(markup).toContain('Shortened here');
  });

  it('renders nothing when there is nothing to show', () => {
    expect(renderToStaticMarkup(<ApprovalContentPreview entries={undefined} />)).toBe('');
    expect(renderToStaticMarkup(<ApprovalContentPreview entries={[]} />)).toBe('');
  });

  it('renders special characters as text, never as markup', () => {
    const markup = renderToStaticMarkup(<ApprovalContentPreview entries={[{ label: 'Message', value: '<img src=x onerror=alert(1)> & "quotes" \u00e9', truncated: false }]} />);

    expect(markup).not.toContain('<img');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot; \u00e9');
  });
});

describe('reading the preview from the backend', () => {
  it('keeps valid entries and drops malformed ones', () => {
    expect(
      parseContentPreview([
        { label: 'To', value: '15551234567' },
        { label: '', value: 'x' },
        { label: 'Message' },
        'junk',
        null,
        { label: 'Message', value: 'Hi', truncated: true },
      ]),
    ).toEqual([
      { label: 'To', value: '15551234567', truncated: false },
      { label: 'Message', value: 'Hi', truncated: true },
    ]);
  });

  it('keeps the agent marker only when the backend set it', () => {
    expect(parseContentPreview([{ label: 'From the agent', value: 'x', source: 'agent' }, { label: 'To', value: 'y', source: 'other' }])).toEqual([
      { label: 'From the agent', value: 'x', truncated: false, source: 'agent' },
      { label: 'To', value: 'y', truncated: false },
    ]);
  });

  it('returns nothing for a missing, empty or non-list value', () => {
    for (const value of [undefined, null, 'text', 5, {}, [], [{ label: 'To' }]]) {
      expect(parseContentPreview(value)).toBeUndefined();
    }
  });

  it('is part of the explanation read from a live or recovered approval, and older backends simply omit it', () => {
    expect(approvalExplanationFromContext({ content_preview: [{ label: 'To', value: 'a@b.c', truncated: false }] }).content_preview).toEqual([{ label: 'To', value: 'a@b.c', truncated: false }]);
    expect(approvalExplanationFromContext({ purpose: 'Does a thing.' }).content_preview).toBeUndefined();
  });
});

describe('the recorded approval card in the conversation', () => {
  const interaction: UserInteraction = {
    id: 'approval-1',
    entryId: 'entry-1',
    kind: 'approval',
    status: 'approved',
    prompt: 'mcp:Gmail:create_draft({"to":["dana@example.com"],"subject":"Proposal","body":"Hello Dana,',
    askedAt: '2026-11-19T12:00:00Z',
    responseHidden: false,
    options: [],
    purpose: 'Drafts the proposal email.',
    contentPreview: [
      { label: 'To', value: 'dana@example.com', truncated: false },
      { label: 'Message', value: LONG_BODY, truncated: false },
    ],
  };

  it('shows what was sent without opening the command', () => {
    const markup = renderToStaticMarkup(<ApprovalRequestDetails interaction={interaction} />);

    expect(markup).toContain('aria-label="What will be sent"');
    expect(markup).toContain('dana@example.com');
    expect(markup).toContain('Show command');
    expect(markup.indexOf('What will be sent')).toBeLessThan(markup.indexOf('Show command'));
  });

  it('is unchanged for an approval with no preview', () => {
    const markup = renderToStaticMarkup(<ApprovalRequestDetails interaction={{ ...interaction, contentPreview: undefined }} />);

    expect(markup).not.toContain('What will be sent');
  });
});
