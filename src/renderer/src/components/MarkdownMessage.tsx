import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { ComponentProps, ComponentPropsWithoutRef, ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components, ExtraProps } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import type { ChatMediaKind } from '@shared/contracts'
import {
  classifyMediaPath,
  detectCalloutKind,
  isSafeDataImageUrl,
  parseWorkspaceFileHref,
  safeMarkdownUrlTransform,
  type CalloutKind
} from '../lib/chatRichContent'
import { copyTextToClipboard } from '../lib/streamText'
import { FileTypeIcon } from './FileTypeIcon'
import { Icon, type IconName } from './Icon'

export interface ChatMediaLightboxItem {
  kind: 'image' | 'video'
  src: string
  label: string
  projectId?: string | null
  rawPath?: string | null
}

interface MarkdownRenderContextValue {
  projectId: string | null
  projectPath: string | null
  streaming: boolean
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenMediaLightbox?: (item: ChatMediaLightboxItem) => void
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue>({
  projectId: null,
  projectPath: null,
  streaming: false
})

type MarkdownProps = ComponentProps<typeof ReactMarkdown>

// Hoisted to module scope so memoized messages never hand ReactMarkdown new
// plugin arrays or component maps on every render.
const REMARK_PLUGINS: NonNullable<MarkdownProps['remarkPlugins']> = [remarkGfm]
const REHYPE_PLUGINS: NonNullable<MarkdownProps['rehypePlugins']> = [
  [rehypeHighlight, { aliases: { lua: ['luau'] } }]
]
const REHYPE_PLUGINS_STREAMING: NonNullable<MarkdownProps['rehypePlugins']> = []
const COLLAPSE_LINE_THRESHOLD = 35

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

function fileBaseName(rawPath: string): string {
  const withoutHash = rawPath.split('#')[0].split('?')[0]
  const normalized = withoutHash.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1) || rawPath
}

const LocalMediaCard = memo(function LocalMediaCard({
  projectId,
  rawPath,
  kind,
  alt
}: {
  projectId: string
  rawPath: string
  kind: ChatMediaKind
  alt?: string
}) {
  const { onOpenMediaLightbox } = useContext(MarkdownRenderContext)
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    objectUrl: string | null
    mimeType: string
    fileName: string
    error: string | null
  }>({
    status: 'loading',
    objectUrl: null,
    mimeType: '',
    fileName: fileBaseName(rawPath),
    error: null
  })

  useEffect(() => {
    let active = true
    let createdUrl: string | null = null
    setState({
      status: 'loading',
      objectUrl: null,
      mimeType: '',
      fileName: fileBaseName(rawPath),
      error: null
    })
    void (async () => {
      try {
        const result = await window.roblue.chat.readMedia(projectId, rawPath)
        if (!active) {
          return
        }
        if (!result.ok) {
          setState({
            status: 'error',
            objectUrl: null,
            mimeType: '',
            fileName: fileBaseName(rawPath),
            error: result.error
          })
          return
        }
        const payload = result.value
        const blob = new Blob([payload.bytes.slice()], { type: payload.mimeType })
        createdUrl = URL.createObjectURL(blob)
        if (!active) {
          URL.revokeObjectURL(createdUrl)
          createdUrl = null
          return
        }
        setState({
          status: 'ready',
          objectUrl: createdUrl,
          mimeType: payload.mimeType,
          fileName: payload.fileName,
          error: null
        })
      } catch (err) {
        if (!active) return
        setState({
          status: 'error',
          objectUrl: null,
          mimeType: '',
          fileName: fileBaseName(rawPath),
          error: err instanceof Error ? err.message : 'Unable to load media file.'
        })
      }
    })()

    return () => {
      active = false
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [projectId, rawPath])

  const label = alt?.trim() || state.fileName

  const handleReveal = (): void => {
    void window.roblue.chat.revealMedia(projectId, rawPath)
  }

  if (state.status === 'loading') {
    return (
      <span className={`chat-media-card chat-media-card--loading chat-media-card--${kind}`}>
        <span className="spinner" aria-hidden="true" />
        <span className="chat-media-card__label">Loading {state.fileName}…</span>
      </span>
    )
  }

  if (state.status === 'error' || !state.objectUrl) {
    return (
      <span className="chat-media-card chat-media-card--error" title={state.error ?? rawPath}>
        <Icon name="alert" size={13} />
        <span className="chat-media-card__label">{state.fileName}</span>
        <span className="chat-media-card__error-msg">{state.error ?? 'Unavailable'}</span>
      </span>
    )
  }

  if (kind === 'image') {
    return (
      <span className="chat-media-card chat-media-image" data-testid="chat-media-image">
        <button
          type="button"
          className="chat-media-image__btn"
          title={`Preview ${label}`}
          onClick={() =>
            onOpenMediaLightbox?.({
              kind: 'image',
              src: state.objectUrl!,
              label,
              projectId,
              rawPath
            })
          }
        >
          <img src={state.objectUrl} alt={label} />
        </button>
        <span className="chat-media-bar">
          <span className="chat-media-bar__name" title={rawPath}>
            <FileTypeIcon path={state.fileName} size={12} />
            <span>{state.fileName}</span>
          </span>
          <button
            type="button"
            className="chat-media-bar__btn"
            onClick={handleReveal}
            title="Show in folder"
          >
            <Icon name="folder" size={11} />
            <span>Show in Folder</span>
          </button>
        </span>
      </span>
    )
  }

  if (kind === 'video') {
    return (
      <span className="chat-media-card chat-media-video" data-testid="chat-media-video">
        <video src={state.objectUrl} controls preload="metadata" />
        <span className="chat-media-bar">
          <span className="chat-media-bar__name" title={rawPath}>
            <FileTypeIcon path={state.fileName} size={12} />
            <span>{state.fileName}</span>
          </span>
          <span className="chat-media-bar__actions">
            {onOpenMediaLightbox ? (
              <button
                type="button"
                className="chat-media-bar__btn"
                onClick={() =>
                  onOpenMediaLightbox({
                    kind: 'video',
                    src: state.objectUrl!,
                    label,
                    projectId,
                    rawPath
                  })
                }
                title="Expand video"
              >
                <Icon name="external" size={11} />
                <span>Expand</span>
              </button>
            ) : null}
            <button
              type="button"
              className="chat-media-bar__btn"
              onClick={handleReveal}
              title="Show in folder"
            >
              <Icon name="folder" size={11} />
              <span>Show in Folder</span>
            </button>
          </span>
        </span>
      </span>
    )
  }

  return (
    <span className="chat-media-card chat-media-audio" data-testid="chat-media-audio">
      <span className="chat-media-bar">
        <span className="chat-media-bar__name" title={rawPath}>
          <FileTypeIcon path={state.fileName} size={12} />
          <span>{state.fileName}</span>
        </span>
        <button
          type="button"
          className="chat-media-bar__btn"
          onClick={handleReveal}
          title="Show in folder"
        >
          <Icon name="folder" size={11} />
          <span>Show in Folder</span>
        </button>
      </span>
      <audio src={state.objectUrl} controls preload="metadata" />
    </span>
  )
})

const RemoteImageCard = memo(function RemoteImageCard({
  projectId,
  url,
  alt
}: {
  projectId: string
  url: string
  alt?: string
}) {
  const { onOpenMediaLightbox } = useContext(MarkdownRenderContext)
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    objectUrl: string | null
    fileName: string
  }>({
    status: 'loading',
    objectUrl: null,
    fileName: alt?.trim() || fileBaseName(url)
  })

  useEffect(() => {
    let active = true
    let createdUrl: string | null = null
    setState({
      status: 'loading',
      objectUrl: null,
      fileName: alt?.trim() || fileBaseName(url)
    })
    void (async () => {
      try {
        const result = await window.roblue.chat.readMedia(projectId, url)
        if (!active) return
        if (!result.ok || result.value.kind !== 'image') {
          setState({ status: 'error', objectUrl: null, fileName: alt?.trim() || fileBaseName(url) })
          return
        }
        const blob = new Blob([result.value.bytes.slice()], { type: result.value.mimeType })
        createdUrl = URL.createObjectURL(blob)
        if (!active) {
          URL.revokeObjectURL(createdUrl)
          createdUrl = null
          return
        }
        setState({
          status: 'ready',
          objectUrl: createdUrl,
          fileName: alt?.trim() || result.value.fileName
        })
      } catch {
        if (!active) return
        setState({ status: 'error', objectUrl: null, fileName: alt?.trim() || fileBaseName(url) })
      }
    })()

    return () => {
      active = false
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [projectId, url, alt])

  if (state.status === 'error') {
    return (
      <a href={url} title={url} target="_blank" rel="noreferrer noopener" className="chat-file-link">
        <Icon name="external" size={12} />
        <span>{alt?.trim() || url}</span>
      </a>
    )
  }

  if (state.status === 'loading' || !state.objectUrl) {
    return (
      <span className="chat-media-card chat-media-card--loading chat-media-card--image">
        <span className="spinner" aria-hidden="true" />
        <span className="chat-media-card__label">Loading {state.fileName}…</span>
      </span>
    )
  }

  return (
    <span className="chat-media-card chat-media-image" data-testid="chat-media-image">
      <button
        type="button"
        className="chat-media-image__btn"
        title={`Preview ${state.fileName}`}
        onClick={() =>
          onOpenMediaLightbox?.({
            kind: 'image',
            src: state.objectUrl!,
            label: state.fileName
          })
        }
      >
        <img src={state.objectUrl} alt={state.fileName} />
      </button>
      <span className="chat-media-bar">
        <span className="chat-media-bar__name" title={url}>
          <span>{state.fileName}</span>
        </span>
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="chat-media-bar__btn"
          title="Open original URL"
        >
          <Icon name="external" size={11} />
          <span>Open</span>
        </a>
      </span>
    </span>
  )
})

function RichMarkdownImage({ src, alt }: ComponentPropsWithoutRef<'img'> & ExtraProps) {
  const { projectId, onOpenMediaLightbox } = useContext(MarkdownRenderContext)
  if (typeof src !== 'string' || !src.trim()) {
    return null
  }
  const trimmed = src.trim()
  if (isSafeDataImageUrl(trimmed)) {
    const label = alt?.trim() || 'Image'
    return (
      <span className="chat-media-card chat-media-image" data-testid="chat-media-image">
        <button
          type="button"
          className="chat-media-image__btn"
          title={`Preview ${label}`}
          onClick={() => onOpenMediaLightbox?.({ kind: 'image', src: trimmed, label })}
        >
          <img src={trimmed} alt={label} />
        </button>
      </span>
    )
  }

  const httpHref = safeHttpHref(trimmed)
  if (httpHref) {
    if (projectId && /^https:\/\//i.test(httpHref)) {
      return <RemoteImageCard projectId={projectId} url={httpHref} alt={alt} />
    }
    return (
      <a href={httpHref} title={httpHref} target="_blank" rel="noreferrer noopener" className="chat-file-link">
        <Icon name="external" size={12} />
        <span>{alt?.trim() || httpHref}</span>
      </a>
    )
  }

  const mediaKind = classifyMediaPath(trimmed)
  if (projectId && mediaKind) {
    return <LocalMediaCard projectId={projectId} rawPath={trimmed} kind={mediaKind} alt={alt} />
  }

  return (
    <span className="chat-media-card chat-media-card--error">
      <Icon name="file" size={12} />
      <span className="chat-media-card__label">{alt?.trim() || trimmed}</span>
    </span>
  )
}

function SafeMarkdownLink({ href, children }: ComponentPropsWithoutRef<'a'> & ExtraProps) {
  const { projectId, projectPath, onOpenCodeFile } = useContext(MarkdownRenderContext)
  const safeHref = safeHttpHref(href)
  if (safeHref) {
    return (
      <a href={safeHref} title={safeHref} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    )
  }

  const mediaKind = classifyMediaPath(href)
  if (projectId && href && mediaKind) {
    const label = extractText(children).trim()
    return (
      <LocalMediaCard
        projectId={projectId}
        rawPath={href}
        kind={mediaKind}
        alt={label || undefined}
      />
    )
  }

  if (onOpenCodeFile && href) {
    const parsed = parseWorkspaceFileHref(href, projectPath)
    if (parsed) {
      return (
        <button
          type="button"
          className="chat-file-link"
          title={
            parsed.line !== undefined
              ? `Open ${parsed.relativePath} at line ${parsed.line}`
              : `Open ${parsed.relativePath}`
          }
          onClick={() => onOpenCodeFile(parsed.relativePath, parsed.line)}
        >
          <FileTypeIcon path={parsed.relativePath} size={13} />
          <span className="chat-file-link__label">{children}</span>
          {parsed.line !== undefined ? (
            <span className="chat-file-link__line">:L{parsed.line}</span>
          ) : null}
        </button>
      )
    }
  }

  return <span>{children}</span>
}

const CALLOUT_ICONS: Record<CalloutKind, IconName> = {
  note: 'info',
  tip: 'sparkles',
  important: 'spark',
  warning: 'alert',
  caution: 'alert'
}

function stripCalloutPrefix(children: ReactNode): {
  kind: CalloutKind
  label: string
  body: ReactNode
} | null {
  const items = Children.toArray(children)
  const firstIdx = items.findIndex((item) => !(typeof item === 'string' && !item.trim()))
  if (firstIdx < 0) return null
  const first = items[firstIdx]

  if (isValidElement<{ children?: ReactNode }>(first) && first.type === 'p') {
    const pChildren = Children.toArray(first.props.children)
    const firstText = pChildren[0]
    if (typeof firstText !== 'string') return null
    const detected = detectCalloutKind(firstText)
    if (!detected) return null
    const nextPChildren = [
      ...(detected.remainder ? [detected.remainder] : []),
      ...pChildren.slice(1)
    ]
    const hasInlineRemainder = nextPChildren.some((node) =>
      typeof node === 'string' ? node.trim().length > 0 : true
    )
    const body = [
      ...(hasInlineRemainder
        ? [cloneElement(first, { key: first.key ?? 'callout-p' }, nextPChildren)]
        : []),
      ...items.slice(firstIdx + 1)
    ]
    return { kind: detected.kind, label: detected.label, body }
  }

  if (typeof first === 'string') {
    const detected = detectCalloutKind(first)
    if (!detected) return null
    const body = [...(detected.remainder ? [detected.remainder] : []), ...items.slice(firstIdx + 1)]
    return { kind: detected.kind, label: detected.label, body }
  }

  return null
}

function CalloutBlockquote({ children }: ComponentPropsWithoutRef<'blockquote'> & ExtraProps) {
  const callout = stripCalloutPrefix(children)
  if (!callout) {
    return <blockquote>{children}</blockquote>
  }
  return (
    <aside className={`chat-callout chat-callout--${callout.kind}`} role="note">
      <div className="chat-callout__title">
        <Icon name={CALLOUT_ICONS[callout.kind]} size={13} />
        <span>{callout.label}</span>
      </div>
      <div className="chat-callout__body">{callout.body}</div>
    </aside>
  )
}

function ResponsiveTable({ children }: ComponentPropsWithoutRef<'table'> & ExtraProps) {
  return (
    <div className="markdown-table-wrap">
      <table>{children}</table>
    </div>
  )
}

function CodeBlockPre({ children }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const { streaming } = useContext(MarkdownRenderContext)
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [wrapped, setWrapped] = useState(false)
  const timeoutRef = useRef<number | null>(null)
  const codeText = extractText(children)
  const language = extractLanguage(children)
  const lineCount = useMemo(() => {
    if (!codeText) return 0
    const normalized = codeText.replace(/\n$/, '')
    return normalized.split('\n').length
  }, [codeText])
  const isCollapsible = !streaming && lineCount > COLLAPSE_LINE_THRESHOLD
  const isCollapsed = isCollapsible && !expanded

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
    <div
      className={`code-block ${isCollapsed ? 'code-block--collapsed' : ''} ${wrapped ? 'code-block--wrapped' : ''}`}
    >
      <div className="code-block__header">
        <span className="code-block__lang">
          <Icon name="code" size={12} />
          {language || 'code'}
        </span>
        <div className="code-block__actions">
          <button
            type="button"
            className={`code-block__wrap ${wrapped ? 'is-active' : ''}`}
            aria-label={wrapped ? 'Disable word wrap' : 'Enable word wrap'}
            aria-pressed={wrapped}
            title={wrapped ? 'Disable word wrap' : 'Wrap long lines'}
            onClick={() => setWrapped((prev) => !prev)}
          >
            <Icon name="wrapText" size={11} />
          </button>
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
      </div>
      <pre className={language ? `language-${language}` : undefined}>{children}</pre>
      {isCollapsible ? (
        <button
          type="button"
          className="code-block__expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Collapse' : `Show all ${lineCount} lines`}
        </button>
      ) : null}
    </div>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  a: SafeMarkdownLink,
  img: RichMarkdownImage,
  pre: CodeBlockPre,
  blockquote: CalloutBlockquote,
  table: ResponsiveTable
}

export const MarkdownMessage = memo(function MarkdownMessage({
  text,
  streaming = false,
  projectId = null,
  projectPath = null,
  onOpenCodeFile,
  onOpenMediaLightbox
}: {
  text: string
  streaming?: boolean
  projectId?: string | null
  projectPath?: string | null
  onOpenCodeFile?: (relativePath: string, line?: number) => void
  onOpenMediaLightbox?: (item: ChatMediaLightboxItem) => void
}) {
  const ctxValue = useMemo<MarkdownRenderContextValue>(
    () => ({
      projectId,
      projectPath,
      streaming,
      onOpenCodeFile,
      onOpenMediaLightbox
    }),
    [projectId, projectPath, streaming, onOpenCodeFile, onOpenMediaLightbox]
  )

  return (
    <MarkdownRenderContext.Provider value={ctxValue}>
      <div className={`markdown ${streaming ? 'markdown--streaming' : ''}`}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={streaming ? REHYPE_PLUGINS_STREAMING : REHYPE_PLUGINS}
          components={MARKDOWN_COMPONENTS}
          urlTransform={safeMarkdownUrlTransform}
        >
          {text}
        </ReactMarkdown>
      </div>
    </MarkdownRenderContext.Provider>
  )
})
