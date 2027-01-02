import { Children, isValidElement, memo, useEffect, useRef, useState } from 'react'
import type { ComponentProps, ComponentPropsWithoutRef, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components, ExtraProps } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { copyTextToClipboard } from '../lib/streamText'
import { Icon } from './Icon'

type MarkdownProps = ComponentProps<typeof ReactMarkdown>

// Hoisted to module scope so memoized messages never hand ReactMarkdown new
// plugin arrays or component maps on every render.
const REMARK_PLUGINS: NonNullable<MarkdownProps['remarkPlugins']> = [remarkGfm]
const REHYPE_PLUGINS: NonNullable<MarkdownProps['rehypePlugins']> = [
  [rehypeHighlight, { aliases: { lua: ['luau'] } }]
]
const REHYPE_PLUGINS_STREAMING: NonNullable<MarkdownProps['rehypePlugins']> = []
const DISALLOWED_ELEMENTS: ReadonlyArray<string> = ['img']

function extractText(node: ReactNode): string {
  if (typeof node === 'string') {
    return node
  }
  if (typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('')
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children)
  }
  return ''
}

function extractLanguage(children: ReactNode): string {
  for (const child of Children.toArray(children)) {
    if (
      isValidElement<{ className?: string }>(child) &&
      typeof child.props.className === 'string'
    ) {
      const match = /\blanguage-([\w+-]+)/.exec(child.props.className)
      if (match) {
        return match[1]
      }
    }
  }
  return ''
}

function safeHttpHref(href: string | undefined): string | null {
  if (typeof href !== 'string') {
    return null
  }
  const trimmed = href.trim()
  if (!trimmed) {
    return null
  }
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return null
    }
    return trimmed
  } catch {
    return null
  }
}

function SafeMarkdownLink({ href, children }: ComponentPropsWithoutRef<'a'> & ExtraProps) {
  const safeHref = safeHttpHref(href)
  if (!safeHref) {
    return <span>{children}</span>
  }
  return (
    <a href={safeHref} title={safeHref} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  )
}

function CodeBlockPre({ children }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const [copied, setCopied] = useState(false)
  const timeoutRef = useRef<number | null>(null)
  const codeText = extractText(children)
  const language = extractLanguage(children)

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current)
      }
    }
  }, [])

  async function handleCopy(): Promise<void> {
    const success = await copyTextToClipboard(codeText)
    if (!success) {
      return
    }
    setCopied(true)
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current)
    }
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null
      setCopied(false)
    }, 1500)
  }

  return (
    <div className="code-block">
      <div className="code-block__header">
        <span className="code-block__lang">
          <Icon name="code" size={12} />
          {language || 'code'}
        </span>
        <button
          type="button"
          className={`code-block__copy ${copied ? 'is-copied' : ''}`}
          aria-label={copied ? 'Code copied' : 'Copy code'}
          title={copied ? 'Copied to clipboard' : 'Copy code to clipboard'}
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <>
              <Icon name="check" size={11} />
              <span>Copied</span>
            </>
          ) : (
            <span>Copy</span>
          )}
        </button>
      </div>
      <pre className={language ? `language-${language}` : undefined}>{children}</pre>
    </div>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  a: SafeMarkdownLink,
  pre: CodeBlockPre
}

export const MarkdownMessage = memo(function MarkdownMessage({
  text,
  streaming = false
}: {
  text: string
  streaming?: boolean
}) {
  return (
    <div className={`markdown ${streaming ? 'markdown--streaming' : ''}`}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={streaming ? REHYPE_PLUGINS_STREAMING : REHYPE_PLUGINS}
        components={MARKDOWN_COMPONENTS}
        disallowedElements={DISALLOWED_ELEMENTS}
        unwrapDisallowed={false}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
