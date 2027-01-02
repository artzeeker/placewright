import type { ChatMediaKind, ToolCallPart } from '@shared/contracts'

const MEDIA_EXT_MAP: Record<string, ChatMediaKind> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.m4v': 'video',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.flac': 'audio'
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i

function stripQueryAndHash(raw: string): string {
  const hashIdx = raw.indexOf('#')
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const queryIdx = withoutHash.indexOf('?')
  return queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash
}

function getLowerExtension(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  const dotIdx = base.lastIndexOf('.')
  if (dotIdx <= 0) {
    return ''
  }
  return base.slice(dotIdx).toLowerCase()
}

export function classifyMediaPath(raw: string | undefined | null): ChatMediaKind | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || /^https?:/i.test(trimmed) || /^data:/i.test(trimmed) || /^mailto:/i.test(trimmed) || /^javascript:/i.test(trimmed)) {
    return null
  }
  const cleaned = stripQueryAndHash(trimmed)
  return MEDIA_EXT_MAP[getLowerExtension(cleaned)] ?? null
}

export function isSafeDataImageUrl(raw: string | undefined | null): boolean {
  if (typeof raw !== 'string') {
    return false
  }
  return SAFE_DATA_IMAGE_RE.test(raw.trim())
}

function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

export function safeMarkdownUrlTransform(url: string): string {
  if (typeof url !== 'string') {
    return ''
  }
  const trimmed = url.trim()
  if (!trimmed || hasControlChars(trimmed)) {
    return ''
  }
  if (/^(?:https?|mailto|file):/i.test(trimmed)) {
    return trimmed
  }
  if (/^data:/i.test(trimmed)) {
    return isSafeDataImageUrl(trimmed) ? trimmed : ''
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return trimmed
  }
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx === -1) {
    return trimmed
  }
  const slashIdx = trimmed.indexOf('/')
  const queryIdx = trimmed.indexOf('?')
  const hashIdx = trimmed.indexOf('#')
  const firstDelimiter = [slashIdx, queryIdx, hashIdx]
    .filter((idx) => idx !== -1)
    .reduce((min, idx) => Math.min(min, idx), Number.POSITIVE_INFINITY)
  if (colonIdx > firstDelimiter) {
    return trimmed
  }
  const prefix = trimmed.slice(0, colonIdx)
  // Allow relative file:line suffixes such as "init.luau:12" while blocking unknown schemes.
  if (prefix.includes('.') && /^\d+(?::\d+)?(?:[?#].*)?$/.test(trimmed.slice(colonIdx + 1))) {
    return trimmed
  }
  return ''
}

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, '/')
}

function stripLineSuffix(rawPath: string): { path: string; line?: number } {
  const match = /^(.*?):(\d+)(?::\d+)?$/.exec(rawPath)
  if (match && match[1] && !/^[a-zA-Z]$/.test(match[1])) {
    const lineNum = Number.parseInt(match[2], 10)
    return {
      path: match[1],
      line: Number.isFinite(lineNum) && lineNum >= 1 ? lineNum : undefined
    }
  }
  return { path: rawPath }
}

function extractHashLine(hash: string): number | undefined {
  if (!hash) return undefined
  const match = /^#?L(\d+)(?:-L?\d+)?$/i.exec(hash.trim())
  if (!match) return undefined
  const lineNum = Number.parseInt(match[1], 10)
  return Number.isFinite(lineNum) && lineNum >= 1 ? lineNum : undefined
}

function normalizeRelativeSegments(input: string): string | null {
  const parts = input.split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (resolved.length === 0) return null
      resolved.pop()
      continue
    }
    resolved.push(part)
  }
  return resolved.length > 0 ? resolved.join('/') : null
}

function isWindowsStylePath(input: string): boolean {
  return /^[a-zA-Z]:\//.test(input)
}

export function parseWorkspaceFileHref(
  href: string | undefined | null,
  projectPath: string | null
): { relativePath: string; line?: number } | null {
  if (typeof href !== 'string') {
    return null
  }
  const trimmed = href.trim()
  if (!trimmed) {
    return null
  }
  if (/^(?:https?|mailto|javascript|data|blob):/i.test(trimmed)) {
    return null
  }

  let candidate = trimmed
  let line: number | undefined

  const hashIdx = candidate.indexOf('#')
  if (hashIdx >= 0) {
    line = extractHashLine(candidate.slice(hashIdx))
    candidate = candidate.slice(0, hashIdx)
  }
  const queryIdx = candidate.indexOf('?')
  if (queryIdx >= 0) {
    candidate = candidate.slice(0, queryIdx)
  }

  let isAbsolute = false
  if (/^file:\/\//i.test(candidate)) {
    isAbsolute = true
    try {
      const parsed = new URL(candidate)
      candidate = decodeURIComponent(parsed.pathname)
      if (/^\/[a-zA-Z]:\//.test(candidate)) {
        candidate = candidate.slice(1)
      }
    } catch {
      return null
    }
  } else {
    candidate = normalizeSlashes(candidate)
    if (candidate.startsWith('/') || isWindowsStylePath(candidate)) {
      isAbsolute = true
    }
  }

  candidate = normalizeSlashes(candidate)
  if (line === undefined) {
    const stripped = stripLineSuffix(candidate)
    candidate = stripped.path
    line = stripped.line
  } else {
    const stripped = stripLineSuffix(candidate)
    candidate = stripped.path
  }

  if (!candidate || candidate.includes('\0')) {
    return null
  }

  if (isAbsolute) {
    if (!projectPath) {
      return null
    }
    const normProject = normalizeSlashes(projectPath).replace(/\/+$/, '')
    const caseInsensitive = isWindowsStylePath(normProject) || isWindowsStylePath(candidate)
    const cmpCandidate = caseInsensitive ? candidate.toLowerCase() : candidate
    const cmpProject = caseInsensitive ? normProject.toLowerCase() : normProject
    if (!cmpCandidate.startsWith(`${cmpProject}/`)) {
      return null
    }
    const rel = normalizeRelativeSegments(candidate.slice(normProject.length + 1))
    if (!rel) return null
    return line !== undefined ? { relativePath: rel, line } : { relativePath: rel }
  }

  const rel = normalizeRelativeSegments(candidate)
  if (!rel) {
    return null
  }
  return line !== undefined ? { relativePath: rel, line } : { relativePath: rel }
}

const TOOL_FILE_KEYS = [
  'path',
  'filePath',
  'file_path',
  'target_file',
  'targetFile',
  'filename',
  'file'
] as const

const TOOL_SUMMARY_KEYS = ['command', 'cmd', 'query', 'pattern', 'url'] as const

function parseToolLocation(location: string): { path: string; line?: number } {
  const stripped = stripLineSuffix(location.trim())
  return stripped
}

export function extractToolTargetSummary(
  part: Pick<ToolCallPart, 'toolName' | 'title' | 'locations' | 'rawInputPreview'>
): { primary: string | null; filePath: string | null; line?: number } {
  if (part.locations && part.locations.length > 0) {
    const first = part.locations[0].trim()
    if (first) {
      const parsed = parseToolLocation(first)
      const isDirLike = parsed.path === '.' || parsed.path.endsWith('/')
      return {
        primary: first,
        filePath: isDirLike ? null : parsed.path,
        ...(parsed.line !== undefined ? { line: parsed.line } : {})
      }
    }
  }

  if (part.rawInputPreview) {
    try {
      const parsed = JSON.parse(part.rawInputPreview) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        const lineRaw = record.line ?? record.startLine ?? record.start_line
        const line =
          typeof lineRaw === 'number' && Number.isFinite(lineRaw) && lineRaw >= 1
            ? Math.floor(lineRaw)
            : undefined
        for (const key of TOOL_FILE_KEYS) {
          const val = record[key]
          if (typeof val === 'string' && val.trim() && val.trim() !== '.') {
            const clean = val.trim()
            return {
              primary: line !== undefined ? `${clean}:${line}` : clean,
              filePath: clean,
              ...(line !== undefined ? { line } : {})
            }
          }
        }
        for (const key of TOOL_SUMMARY_KEYS) {
          const val = record[key]
          if (typeof val === 'string' && val.trim()) {
            const oneLine = val.replace(/\s+/g, ' ').trim()
            return {
              primary: oneLine.length > 80 ? `${oneLine.slice(0, 79)}…` : oneLine,
              filePath: null
            }
          }
        }
      }
    } catch {
      // Raw input preview may be truncated or non-JSON text.
    }
  }

  return { primary: null, filePath: null }
}

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution'

const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution'
}

const CALLOUT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([\s\S]*)$/i

export function detectCalloutKind(
  text: string
): { kind: CalloutKind; label: string; remainder: string } | null {
  const match = CALLOUT_RE.exec(text.trimStart())
  if (!match) {
    return null
  }
  const kind = match[1].toLowerCase() as CalloutKind
  return {
    kind,
    label: CALLOUT_LABELS[kind],
    remainder: (match[2] ?? '').replace(/^\r?\n/, '')
  }
}
