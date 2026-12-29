import type {
  AuditCategory,
  AuditFinding,
  AuditRuleId,
  AuditSeverity
} from '@shared/contracts'

const MAX_SNIPPET_LENGTH = 160

interface SuppressionMap {
  byLine: Map<number, Set<string>>
}

function stripCommentsAndRecordSuppressions(source: string): {
  codeOnly: string
  codeNoStrings: string
  suppressions: SuppressionMap
  rawLines: string[]
} {
  const normalized = source.replace(/\r\n/g, '\n')
  const rawLines = normalized.split('\n')
  const byLine = new Map<number, Set<string>>()

  const recordSuppression = (lineNumber: number, commentText: string): void => {
    const match = /roblue-audit-ignore:\s*([a-z0-9_,\s-]+)/i.exec(commentText)
    if (!match) return
    const rules = match[1]
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
    if (rules.length === 0) return
    let set = byLine.get(lineNumber)
    if (!set) {
      set = new Set<string>()
      byLine.set(lineNumber, set)
    }
    for (const rule of rules) {
      set.add(rule)
    }
  }

  let codeOnly = ''
  let codeNoStrings = ''
  let i = 0
  let line = 1

  const pushBoth = (ch: string): void => {
    codeOnly += ch
    codeNoStrings += ch
    if (ch === '\n') line += 1
  }

  const pushCodeOnly = (ch: string): void => {
    codeOnly += ch
    codeNoStrings += ch === '\n' ? '\n' : ' '
    if (ch === '\n') line += 1
  }

  const pushBlank = (ch: string): void => {
    const blank = ch === '\n' ? '\n' : ' '
    codeOnly += blank
    codeNoStrings += blank
    if (ch === '\n') line += 1
  }

  const readLongBracketLevel = (pos: number): number | null => {
    if (normalized[pos] !== '[') return null
    let j = pos + 1
    while (normalized[j] === '=') j += 1
    if (normalized[j] !== '[') return null
    return j - pos - 1
  }

  const skipLongBracket = (pos: number, level: number, keepInCodeOnly: boolean): number => {
    const closer = `]${'='.repeat(level)}]`
    let cursor = pos
    while (cursor < normalized.length) {
      if (normalized.startsWith(closer, cursor)) {
        for (let k = 0; k < closer.length; k += 1) {
          if (keepInCodeOnly) pushCodeOnly(normalized[cursor + k])
          else pushBlank(normalized[cursor + k])
        }
        return cursor + closer.length
      }
      if (keepInCodeOnly) pushCodeOnly(normalized[cursor])
      else pushBlank(normalized[cursor])
      cursor += 1
    }
    return cursor
  }

  while (i < normalized.length) {
    // Comments
    if (normalized[i] === '-' && normalized[i + 1] === '-') {
      const commentLine = line
      const level = readLongBracketLevel(i + 2)
      if (level !== null) {
        const start = i
        pushBlank('-')
        pushBlank('-')
        i = skipLongBracket(i + 2, level, false)
        recordSuppression(commentLine, normalized.slice(start, i))
        continue
      }
      const start = i
      while (i < normalized.length && normalized[i] !== '\n') {
        pushBlank(normalized[i])
        i += 1
      }
      recordSuppression(commentLine, normalized.slice(start, i))
      continue
    }

    // Long string literal
    const strLevel = readLongBracketLevel(i)
    if (strLevel !== null) {
      i = skipLongBracket(i, strLevel, true)
      continue
    }

    // Quoted string literal
    if (normalized[i] === '"' || normalized[i] === "'") {
      const quote = normalized[i]
      pushCodeOnly(normalized[i])
      i += 1
      while (i < normalized.length) {
        const ch = normalized[i]
        pushCodeOnly(ch)
        i += 1
        if (ch === '\\' && i < normalized.length) {
          pushCodeOnly(normalized[i])
          i += 1
          continue
        }
        if (ch === quote || ch === '\n') break
      }
      continue
    }

    pushBoth(normalized[i])
    i += 1
  }

  return {
    codeOnly,
    codeNoStrings,
    suppressions: { byLine },
    rawLines
  }
}

function isSuppressed(
  suppressions: SuppressionMap,
  lineNumber: number,
  ruleId: AuditRuleId
): boolean {
  const check = (ln: number): boolean => {
    const set = suppressions.byLine.get(ln)
    return Boolean(set && (set.has('all') || set.has(ruleId)))
  }
  return check(lineNumber) || check(lineNumber - 1)
}

function clipSnippet(line: string): string {
  const trimmed = line.trim()
  if (trimmed.length <= MAX_SNIPPET_LENGTH) return trimmed
  return `${trimmed.slice(0, MAX_SNIPPET_LENGTH - 1)}…`
}

function severityRank(severity: AuditSeverity): number {
  if (severity === 'critical') return 0
  if (severity === 'warning') return 1
  return 2
}

function lineLoopDepths(codeLines: string[]): number[] {
  const depths: number[] = []
  const blockStack: Array<'loop' | 'other'> = []

  for (const line of codeLines) {
    depths.push(blockStack.filter((kind) => kind === 'loop').length)
    const tokens =
      line.match(/\b(?:for|while|repeat|if|function|do|until|end)\b/g) ?? []
    for (const token of tokens) {
      if (token === 'for' || token === 'while' || token === 'repeat') {
        blockStack.push('loop')
      } else if (token === 'if' || token === 'function') {
        blockStack.push('other')
      } else if (token === 'end' || token === 'until') {
        blockStack.pop()
      }
    }
  }
  return depths
}

export function auditLuauSource(
  relativePath: string,
  source: string,
  enabledRules?: AuditRuleId[]
): AuditFinding[] {
  const ruleFilter = enabledRules ? new Set(enabledRules) : null
  const wants = (ruleId: AuditRuleId): boolean =>
    ruleFilter === null || ruleFilter.has(ruleId)

  const { codeOnly, codeNoStrings, suppressions, rawLines } =
    stripCommentsAndRecordSuppressions(source)
  const codeLines = codeNoStrings.split('\n')
  const codeOnlyLines = codeOnly.split('\n')
  const loopDepths = lineLoopDepths(codeLines)

  const findings: AuditFinding[] = []
  const push = (
    ruleId: AuditRuleId,
    severity: AuditSeverity,
    category: AuditCategory,
    lineNumber: number,
    column: number,
    message: string,
    remediation: string
  ): void => {
    if (!wants(ruleId) || isSuppressed(suppressions, lineNumber, ruleId)) return
    findings.push({
      id: `${relativePath}:${ruleId}:${lineNumber}:${column}`,
      ruleId,
      severity,
      category,
      filePath: relativePath,
      line: lineNumber,
      column,
      snippet: clipSnippet(rawLines[lineNumber - 1] ?? ''),
      message,
      remediation
    })
  }

  const normalizedPath = relativePath.replace(/\\/g, '/').toLowerCase()
  const isClientScript =
    normalizedPath.endsWith('.client.luau') ||
    normalizedPath.endsWith('.client.lua') ||
    normalizedPath.includes('/client/') ||
    normalizedPath.includes('starterplayerscripts') ||
    normalizedPath.includes('startergui')

  const fileHasCleanupCue =
    /:Disconnect\s*\(|\b(?:Maid|Trove|Janitor)\b|:Once\s*\(|\.Destroying\b/.test(
      codeNoStrings
    )
  const fileHasUiScale =
    /\b(?:UIScale|UIAspectRatioConstraint)\b/.test(codeNoStrings) ||
    /\b(?:UIScale|UIAspectRatioConstraint)\b/.test(codeOnly)
  const fileHasRootUi = /\b(?:ScreenGui|Frame)\b/.test(codeOnly)

  for (let idx = 0; idx < codeLines.length; idx += 1) {
    const lineNo = idx + 1
    const line = codeLines[idx] ?? ''
    const lineWithStrings = codeOnlyLines[idx] ?? ''

    // 1. remote-no-validation
    const remoteMatch = /\.OnServer(?:Event\s*:\s*Connect|Invoke\s*=)/.exec(line)
    if (remoteMatch) {
      const windowText = codeLines.slice(idx, Math.min(codeLines.length, idx + 25)).join('\n')
      const hasValidation =
        /\b(?:typeof|type|assert|tonumber)\s*\(|\bif\s+not\b|\b(?:==|~=)\s*nil\b|\bIsA\s*\(/.test(
          windowText
        )
      if (!hasValidation) {
        push(
          'remote-no-validation',
          'critical',
          'security',
          lineNo,
          (remoteMatch.index ?? 0) + 1,
          'Remote server handler lacks visible input validation (typeof/type/nil/range checks).',
          'Validate every client-supplied argument type, finite number bounds, ownership, and rate limit before mutating state.'
        )
      }
    }

    // 2. datastore-unsafe
    const dsMatch = /:\s*(?:GetAsync|SetAsync|UpdateAsync|RemoveAsync)\s*\(/.exec(line)
    if (dsMatch) {
      const contextStart = Math.max(0, idx - 6)
      const surrounding = codeLines.slice(contextStart, idx + 1).join('\n')
      const wrappedInPcall = /\b(?:pcall|xpcall)\s*\(/.test(surrounding)
      if (!wrappedInPcall) {
        push(
          'datastore-unsafe',
          'critical',
          'persistence',
          lineNo,
          (dsMatch.index ?? 0) + 1,
          'DataStore call is not wrapped in pcall/xpcall.',
          'Wrap DataStore calls in pcall with bounded exponential backoff retries and session locking for mutable player data.'
        )
      }
    }

    // 3. connection-leak-risk
    const connectMatch = /:\s*Connect\s*\(/.exec(line)
    if (connectMatch) {
      const inLoop = (loopDepths[idx] ?? 0) > 0
      const isPlayerOrChar = /\b(?:PlayerAdded|CharacterAdded)\s*:\s*Connect\s*\(/.test(line)
      if ((inLoop && !fileHasCleanupCue) || (isPlayerOrChar && !fileHasCleanupCue)) {
        push(
          'connection-leak-risk',
          'warning',
          'memory',
          lineNo,
          (connectMatch.index ?? 0) + 1,
          inLoop
            ? 'Event connection created inside a loop without visible Disconnect/Trove/Maid cleanup.'
            : 'PlayerAdded/CharacterAdded connection has no visible Disconnect, Once, or cleanup pattern in this file.',
          'Store returned RBXScriptConnection values and disconnect them on teardown or use Trove/Maid/Janitor (or :Once for one-shot events).'
        )
      }
    }

    // 4. waitforchild-no-timeout
    const wfcPattern = /:WaitForChild\s*\(([^)]*)\)/g
    let wfcMatch: RegExpExecArray | null
    while ((wfcMatch = wfcPattern.exec(lineWithStrings)) !== null) {
      const args = wfcMatch[1] ?? ''
      const hasTimeout = args.includes(',')
      if (!hasTimeout && (isClientScript || (loopDepths[idx] ?? 0) > 0)) {
        push(
          'waitforchild-no-timeout',
          'warning',
          'reliability',
          lineNo,
          (wfcMatch.index ?? 0) + 1,
          'WaitForChild called without a numeric timeout argument.',
          'Pass a timeout (e.g. :WaitForChild("Child", 5)) and handle nil to prevent infinite yield deadlocks.'
        )
      }
    }

    // 5. ui-offset-root
    if (fileHasRootUi && !fileHasUiScale) {
      const offsetMatch =
        /\bUDim2\.fromOffset\s*\(|\bUDim2\.new\s*\(\s*0\s*,\s*[1-9]\d*\s*,\s*0\s*,\s*[1-9]\d*\s*\)/.exec(
          line
        )
      if (offsetMatch) {
        push(
          'ui-offset-root',
          'info',
          'ui',
          lineNo,
          (offsetMatch.index ?? 0) + 1,
          'Fixed pixel Offset sizing/positioning detected on a UI script without UIScale or UIAspectRatioConstraint.',
          'Prefer Scale-based UDim2 layout with UIAspectRatioConstraint/UIScale so HUDs fit mobile, tablet, and desktop screens.'
        )
      }
    }

    // 6. unsafe-dynamic-exec
    const execMatch =
      /\b(?:getfenv|setfenv|loadstring)\s*\(|\brequire\s*\(\s*\d{5,}\s*\)/.exec(line)
    if (execMatch) {
      push(
        'unsafe-dynamic-exec',
        'critical',
        'security',
        lineNo,
        (execMatch.index ?? 0) + 1,
        'Dynamic code execution or numeric asset require() detected.',
        'Replace dynamic execution/external asset require IDs with explicit local ModuleScript imports tracked in Git.'
      )
    }
  }

  return findings.sort((a, b) => {
    const rank = severityRank(a.severity) - severityRank(b.severity)
    if (rank !== 0) return rank
    const fileCmp = a.filePath.localeCompare(b.filePath)
    if (fileCmp !== 0) return fileCmp
    return a.line - b.line
  })
}
