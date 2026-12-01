import { useMemo } from 'react'
import { marked } from 'marked'
import {
  EXTENDED_MARKDOWN_TAGS,
  escapeHtmlText,
  externalLinkTarget,
  normalizeMarkdownBullets,
  sanitizeMarkdownHtml,
} from '@shared/text/markdownSafety'
import '@shared/text/markdown-table.css'
import '@shared/text/home-markdown.css'
import { openExternalUrl } from '../../services/bridge'

marked.setOptions({ gfm: true, breaks: true })

interface SpeechMarkdownProps {
  content: string
  variant: 'user' | 'assistant'
}

/** Markdown drawn as the Conversation window draws it (BasilBoard HomeMarkdown): the same parser options, the same sanitizer and tag set, the same stylesheet, and links handed to the Mac to open rather than followed inside the pane. */
export default function SpeechMarkdown({ content, variant }: SpeechMarkdownProps) {
  const html = useMemo(() => {
    const normalized = normalizeMarkdownBullets(content)
    try {
      return sanitizeMarkdownHtml(marked.parse(normalized) as string, EXTENDED_MARKDOWN_TAGS)
    } catch {
      return `<p>${escapeHtmlText(normalized)}</p>`
    }
  }, [content])

  return (
    <div
      className={`home-markdown home-markdown-${variant}`}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(event) => {
        const anchor = (event.target as HTMLElement | null)?.closest('a')
        if (!anchor) return
        event.preventDefault()
        const href = externalLinkTarget(anchor.getAttribute('href'), { allowMailto: true })
        if (href) openExternalUrl(href)
      }}
    />
  )
}
