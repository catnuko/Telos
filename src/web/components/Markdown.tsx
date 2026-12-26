import { useMemo, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { GenerativeUIPayload } from '../../shared/protocol'
import { InlineCustomGenUICard } from './GenerativeUICards'
import { IconCheck, IconCopy } from './Icons'

marked.setOptions({ breaks: true, gfm: true })

type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'telos-ui'; payload: GenerativeUIPayload }

function splitRichSegments(raw: string): Segment[] {
  const segments: Segment[] = []
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      const prose = raw.slice(lastIdx, match.index)
      if (prose.trim()) segments.push({ kind: 'markdown', text: prose })
    }
    const lang = (match[1] ?? '').trim().toLowerCase()
    const body = match[2] ?? ''
    if (lang === 'telos-ui') {
      try {
        const parsed = JSON.parse(body) as Partial<GenerativeUIPayload>
        if (parsed && typeof parsed === 'object') {
          segments.push({
            kind: 'telos-ui',
            payload: { ...parsed, kind: 'custom_card' } as GenerativeUIPayload,
          })
          lastIdx = fenceRegex.lastIndex
          continue
        }
      } catch {
        // Fall back to code block while JSON is still streaming
      }
    }
    segments.push({ kind: 'code', lang, code: body.replace(/\n$/, '') })
    lastIdx = fenceRegex.lastIndex
  }

  if (lastIdx < raw.length) {
    const tail = raw.slice(lastIdx)
    if (tail.trim()) segments.push({ kind: 'markdown', text: tail })
  }

  if (segments.length === 0 && raw.trim()) {
    segments.push({ kind: 'markdown', text: raw })
  }
  return segments
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore
    }
  }

  return (
    <div className="rich-code-block">
      <div className="rich-code-head">
        <span className="rich-code-lang mono">{lang || 'code'}</span>
        <button type="button" className="rich-code-copy" onClick={() => void copyCode()}>
          {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="rich-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function ProseSegment({ text }: { text: string }) {
  const html = useMemo(() => {
    const raw = marked.parse(text, { async: false }) as string
    return DOMPurify.sanitize(raw)
  }, [text])
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
}

export function Markdown({ text, sessionId }: { text: string; sessionId?: string | null }) {
  const segments = useMemo(() => splitRichSegments(text), [text])
  return (
    <div className="rich-md-segments">
      {segments.map((seg, idx) => {
        if (seg.kind === 'telos-ui') {
          return <InlineCustomGenUICard key={`ui-${idx}`} payload={seg.payload} sessionId={sessionId} />
        }
        if (seg.kind === 'code') {
          return <CodeBlock key={`code-${idx}`} lang={seg.lang} code={seg.code} />
        }
        return <ProseSegment key={`md-${idx}`} text={seg.text} />
      })}
    </div>
  )
}
