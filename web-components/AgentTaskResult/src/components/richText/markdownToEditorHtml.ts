import { marked } from 'marked';
import { EXTENDED_MARKDOWN_TAGS, escapeHtmlText, normalizeMarkdownBullets, sanitizeMarkdownHtml } from '@shared/text/markdownSafety';

/**
 * The HTML a rich text editor should start with for some Markdown, so text saved from the editor (see `editorHtmlToDisplayMarkdown`) opens again looking as it did when it was written.
 *
 * Only the elements the editor can make or show are kept, and no attributes except a link's address, so what is put into the editor is the same kind of content a person could have typed there. A line break in the Markdown stays a line break, which is how the editor stores text typed with Enter and how task text typed before there was an editor reads back.
 */
export function markdownToEditorHtml(markdown: string): string {
  if (!markdown.trim()) return '';
  const normalized = normalizeMarkdownBullets(markdown);
  try {
    const html = marked.parse(normalized, { gfm: true, breaks: true, async: false });
    return sanitizeMarkdownHtml(html, EXTENDED_MARKDOWN_TAGS).trim();
  } catch {
    return `<p>${escapeHtmlText(normalized)}</p>`;
  }
}
