// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { editorHtmlToDisplayMarkdown } from '@shared/text/editorMarkdown';
import { markdownToEditorHtml } from './markdownToEditorHtml';

function editorWith(html: string): HTMLElement {
  const editor = document.createElement('div');
  editor.innerHTML = html;
  return editor;
}

describe('markdownToEditorHtml', () => {
  it('is empty for empty or blank text', () => {
    expect(markdownToEditorHtml('')).toBe('');
    expect(markdownToEditorHtml('  \n ')).toBe('');
  });

  it('turns Markdown formatting into the elements the editor makes', () => {
    const html = markdownToEditorHtml('Check **urgent** and *new* mail with `grep`.\n\n- one\n- two\n\n1. first\n2. second');
    expect(html).toContain('<strong>urgent</strong>');
    expect(html).toContain('<em>new</em>');
    expect(html).toContain('<code>grep</code>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<ol>');
  });

  it('keeps a single line break as a line break', () => {
    expect(markdownToEditorHtml('first line\nsecond line')).toContain('<br');
  });

  it('removes scripts, event handlers and styles', () => {
    const html = markdownToEditorHtml('hi <script>alert(1)</script><img src=x onerror="alert(2)"> <b style="color:red" onclick="x()">bold</b>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('style=');
    expect(html).toContain('bold');
  });

  it('reads back as the same Markdown after the editor converts it', () => {
    const samples = [
      'Check my inbox every weekday morning and summarize anything **urgent**.',
      'A paragraph with *emphasis* and `code`.',
      '- Flag messages from my manager\n- Skip newsletters',
      '1. First\n2. Second',
      'Use `calendar` context.\n\nAnd a second paragraph.',
    ];
    for (const sample of samples) {
      expect(editorHtmlToDisplayMarkdown(editorWith(markdownToEditorHtml(sample)))).toBe(sample);
    }
  });

  it('keeps plain text with special characters intact', () => {
    const sample = 'Tom & Jerry <3 100% [not a link] 2 * 3';
    const roundTripped = editorHtmlToDisplayMarkdown(editorWith(markdownToEditorHtml(sample)));
    expect(roundTripped.replace(/\\/g, '')).toBe(sample);
  });
});
