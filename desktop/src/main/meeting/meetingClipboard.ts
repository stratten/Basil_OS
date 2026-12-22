type JsonRecord = Record<string, unknown>;

interface StyledChar {
  ch: string;
  bold: boolean;
  italic: boolean;
  code: boolean;
}

const BOLD_PATTERN = /\*\*([^*]+)\*\*/g;
const ITALIC_PATTERN = /(?<!\*)\*([^*]+)\*(?!\*)/g;
const CODE_PATTERN = /`([^`]+)`/g;

/** Applies one inline-markdown pass the way `markdownToAttributedString` does: every match in the current text, processed last to first, loses its delimiters and gains the trait. */
function applyPass(chars: StyledChar[], pattern: RegExp, trait: 'bold' | 'italic' | 'code'): StyledChar[] {
  const text = chars.map((c) => c.ch).join('');
  const matches = [...text.matchAll(pattern)];
  let result = chars;
  for (const match of matches.reverse()) {
    const fullStart = match.index ?? 0;
    const fullLength = match[0].length;
    const content = match[1];
    const contentStart = fullStart + match[0].indexOf(content);
    const contentChars = result.slice(contentStart, contentStart + content.length).map((c) => ({ ...c, [trait]: true }));
    result = [...result.slice(0, fullStart), ...contentChars, ...result.slice(fullStart + fullLength)];
  }
  return result;
}

/** `MarkdownUtils.markdownToAttributedString`: strips bold, italic, and code markers, keeping their traits per character. Headers and line breaks are left as written. */
export function markdownToStyledChars(markdown: string): StyledChar[] {
  let chars: StyledChar[] = Array.from(markdown).map((ch) => ({ ch, bold: false, italic: false, code: false }));
  chars = applyPass(chars, BOLD_PATTERN, 'bold');
  chars = applyPass(chars, ITALIC_PATTERN, 'italic');
  chars = applyPass(chars, CODE_PATTERN, 'code');
  return chars;
}

/** `MarkdownUtils.containsMarkdown`. */
export function containsMarkdown(text: string): boolean {
  return [/(^|\n)###\s*.+/, /(^|\n)##\s*.+/, /\*\*[^*]+\*\*/, /(?<!\*)\*[^*]+\*(?!\*)/, /`[^`]+`/].some((pattern) => pattern.test(text));
}

function rtfEscape(text: string): string {
  let out = '';
  for (const ch of text) {
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (ch === '\n') out += '\\par\n';
    else if (ch === '\t') out += '\\tab ';
    else {
      const code = ch.codePointAt(0) ?? 0;
      if (code < 0x80) out += ch;
      else if (code <= 0xffff) out += `\\u${code > 0x7fff ? code - 0x10000 : code}?`;
      else {
        const high = Math.floor((code - 0x10000) / 0x400) + 0xd800;
        const low = ((code - 0x10000) % 0x400) + 0xdc00;
        out += `\\u${high - 0x10000}?\\u${low - 0x10000}?`;
      }
    }
  }
  return out;
}

/** RTF for the styled text: bold, italic, and monospaced code, with no base font so the destination app applies its own. */
export function styledCharsToRtf(chars: StyledChar[]): string {
  let body = '';
  let run = '';
  let current: StyledChar | null = null;
  const flush = () => {
    if (!current || run === '') return;
    const open = `${current.code ? '\\f1 ' : ''}${current.bold ? '\\b ' : ''}${current.italic ? '\\i ' : ''}`;
    const close = `${current.italic ? '\\i0 ' : ''}${current.bold ? '\\b0 ' : ''}${current.code ? '\\f0 ' : ''}`;
    body += `${open}${rtfEscape(run)}${close}`;
    run = '';
  };
  for (const c of chars) {
    if (!current || c.bold !== current.bold || c.italic !== current.italic || c.code !== current.code) {
      flush();
      current = c;
    }
    run += c.ch;
  }
  flush();
  return `{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0\\fnil Helvetica;}{\\f1\\fmodern Menlo;}}\n${body}}`;
}

/** What `copyText` puts on the clipboard: plain text, plus RTF only when `withRtf` is asked for and the text has markdown, as the analysis window does. */
export function richClipboardContent(markdown: string, withRtf: boolean): { text: string; rtf?: string } {
  const chars = markdownToStyledChars(markdown);
  const text = chars.map((c) => c.ch).join('');
  if (!withRtf || !containsMarkdown(markdown)) return { text };
  return { text, rtf: styledCharsToRtf(chars) };
}

function formatTranscriptTimestamp(value: unknown): string {
  if (typeof value !== 'string') return '[00:00]';
  const parts = value.split(':').map((part) => (/^-?\d+$/.test(part) ? Number(part) : Number.NaN)).filter((n) => Number.isFinite(n));
  if (parts.length !== 3) return `[${value}]`;
  const [hours, minutes, seconds] = parts;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `[${hours}:${pad(minutes)}:${pad(seconds)}]` : `[${pad(minutes)}:${pad(seconds)}]`;
}

function transcriptSpeakerLabel(source: unknown, speakerId: unknown): string | null {
  if (typeof source === 'string') return source === 'Microphone' ? 'Microphone' : 'System Audio';
  if (typeof speakerId !== 'string') return null;
  const match = /\d+$/.exec(speakerId);
  if (!match) return null;
  const number = Number(match[0]);
  if (!Number.isSafeInteger(number)) return null;
  const displayNumber = speakerId.toLowerCase().startsWith('speaker') ? number + 1 : number;
  return displayNumber > 0 ? `Speaker ${displayNumber}` : null;
}

/** `MeetingAnalysisWebWindowController.formatTranscriptForExport`. */
export function formatTranscriptForExport(lines: JsonRecord[]): string {
  const blocks: string[] = [];
  let header: string | null = null;
  let current: string[] = [];
  let previousKey: string | null = null;
  const flush = () => {
    if (header === null || current.length === 0) return;
    blocks.push([header, ...current.map((line) => `    ${line}`)].join('\n'));
  };
  for (const line of lines) {
    const text = String(line.text ?? '').trim();
    if (text === '') continue;
    const key = `${typeof line.source === 'string' ? line.source : ''}|${typeof line.speakerId === 'string' ? line.speakerId : ''}`;
    if (key !== previousKey || header === null) {
      flush();
      const timestamp = formatTranscriptTimestamp(line.displayStart);
      const label = transcriptSpeakerLabel(line.source, line.speakerId);
      header = label ? `${timestamp} ${label}` : timestamp;
      current = [text];
    } else {
      current.push(text);
    }
    previousKey = key;
  }
  flush();
  return blocks.join('\n\n');
}

/** `MeetingAnalysisWebWindowController.exportMarkdown`, used when the page asks for an export without sending its own text. */
export function analysisExportMarkdown(result: JsonRecord): string {
  const parts: string[] = [`# ${typeof result.meetingName === 'string' ? result.meetingName : 'Meeting Analysis'}`, `*Analyzed: ${String(result.analyzedAt ?? '')}*`, `*Model: ${String(result.modelUsed ?? '')}*`];
  if (typeof result.summary === 'string') parts.push('## Summary', result.summary);
  const actionItems = Array.isArray(result.actionItems) ? (result.actionItems as JsonRecord[]) : [];
  if (actionItems.length > 0) parts.push('## Action Items', ...actionItems.map((item) => `- ${String(item.task ?? '')}`));
  const decisions = Array.isArray(result.decisions) ? (result.decisions as JsonRecord[]) : [];
  if (decisions.length > 0) parts.push('## Key Decisions', ...decisions.map((item) => `- ${String(item.decision ?? '')}`));
  if (typeof result.customAnalysis === 'string') parts.push('## Custom Analysis', result.customAnalysis);
  const transcript = Array.isArray(result.transcript) ? (result.transcript as JsonRecord[]) : [];
  if (transcript.length > 0) parts.push('## Transcript', formatTranscriptForExport(transcript));
  return parts.join('\n\n');
}
