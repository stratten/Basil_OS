import { describe, expect, it } from 'vitest';
import { analysisExportMarkdown, containsMarkdown, formatTranscriptForExport, richClipboardContent } from './meetingClipboard';

describe('formatTranscriptForExport', () => {
  it('groups consecutive lines by source and speaker under a timestamped header', () => {
    const text = formatTranscriptForExport([
      { text: ' Hello there ', source: 'Microphone', speakerId: null, displayStart: '0:00:05' },
      { text: 'Second line', source: 'Microphone', speakerId: null, displayStart: '0:00:07' },
      { text: '   ', source: 'SystemAudio', speakerId: null, displayStart: '0:00:08' },
      { text: 'Reply', source: 'SystemAudio', speakerId: null, displayStart: '1:02:03' },
      { text: 'Diarized', speakerId: 'speaker0', displayStart: '0:10:00' },
      { text: 'Numbered', speakerId: 'S3', displayStart: null },
      { text: 'Unlabeled', speakerId: 'speakerX', displayStart: '12.5' },
    ]);
    expect(text).toBe(
      [
        '[00:05] Microphone\n    Hello there\n    Second line',
        '[1:02:03] System Audio\n    Reply',
        '[10:00] Speaker 1\n    Diarized',
        '[00:00] Speaker 3\n    Numbered',
        '[12.5]\n    Unlabeled',
      ].join('\n\n'),
    );
  });

  it('returns nothing for an empty or blank transcript', () => {
    expect(formatTranscriptForExport([])).toBe('');
    expect(formatTranscriptForExport([{ text: '  ' }])).toBe('');
  });
});

describe('analysisExportMarkdown', () => {
  it('includes only the sections the result has', () => {
    expect(analysisExportMarkdown({ analyzedAt: 'today', modelUsed: 'm' })).toBe('# Meeting Analysis\n\n*Analyzed: today*\n\n*Model: m*');
    const full = analysisExportMarkdown({
      meetingName: 'Standup',
      analyzedAt: 'today',
      modelUsed: 'm',
      summary: 'All good.',
      actionItems: [{ task: 'Ship it' }],
      decisions: [{ decision: 'Use Electron' }],
      customAnalysis: 'Extra',
      transcript: [{ text: 'Hi', source: 'Microphone', displayStart: '0:00:01' }],
    });
    expect(full).toBe('# Standup\n\n*Analyzed: today*\n\n*Model: m*\n\n## Summary\n\nAll good.\n\n## Action Items\n\n- Ship it\n\n## Key Decisions\n\n- Use Electron\n\n## Custom Analysis\n\nExtra\n\n## Transcript\n\n[00:01] Microphone\n    Hi');
  });
});

describe('rich clipboard content', () => {
  it('strips inline markers and adds RTF only when asked and markdown is present', () => {
    expect(richClipboardContent('plain text', true)).toEqual({ text: 'plain text' });
    expect(richClipboardContent('**bold** and *it* and `code`', false)).toEqual({ text: 'bold and it and code' });
    const rich = richClipboardContent('**bold** {x}', true);
    expect(rich.text).toBe('bold {x}');
    expect(rich.rtf).toContain('\\b bold\\b0 ');
    expect(rich.rtf).toContain('\\{x\\}');
  });

  it('detects the markdown forms Swift recognizes', () => {
    expect(containsMarkdown('## Heading')).toBe(true);
    expect(containsMarkdown('a\n### Sub')).toBe(true);
    expect(containsMarkdown('use `npm`')).toBe(true);
    expect(containsMarkdown('2 * 3 = 6')).toBe(false);
  });
});
