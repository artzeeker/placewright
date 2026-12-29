import type {
  ScriptSafetyBadge,
  ScriptSafetyFinding,
  ScriptSafetyReport,
  ScriptSafetySeverity
} from '@shared/contracts'

export interface ExtractedScriptEntry {
  path: string
  source: string
}

export interface ScanScriptsInput {
  scripts: ExtractedScriptEntry[]
  hasScriptsFlag?: boolean
  isVerifiedCreator: boolean
  sourceUnavailableNote?: string | null
}

interface SafetyRule {
  id: string
  title: string
  severity: ScriptSafetySeverity
  explanation: string
  matchLine: (line: string) => boolean
}

const MAX_SNIPPET_LENGTH = 160
const BASE64_BLOB_PATTERN = /[A-Za-z0-9+/]{180,}={0,2}/
const BYTE_ESCAPE_PATTERN = /(?:\\(?:x[0-9a-fA-F]{2}|\d{1,3})){8,}/
const MINIFIED_LINE_THRESHOLD = 600

const LINE_RULES: SafetyRule[] = [
  {
    id: 'external-require',
    title: 'External asset require()',
    severity: 'high',
    explanation:
      'Loads external Lua code by numeric asset ID at runtime, which is commonly used to pull hidden backdoors.',
    matchLine: (line) => /\brequire\s*\(\s*\d{5,}\s*\)/.test(line)
  },
  {
    id: 'getfenv-setfenv',
    title: 'Environment manipulation (getfenv/setfenv)',
    severity: 'high',
    explanation:
      'Dynamically reads or replaces the Luau function environment, frequently used to hide payloads or hijack globals.',
    matchLine: (line) => /\b(?:getfenv|setfenv)\s*\(/.test(line)
  },
  {
    id: 'loadstring',
    title: 'Dynamic code execution (loadstring)',
    severity: 'high',
    explanation:
      'Compiles and executes arbitrary code strings at runtime, bypassing static review.',
    matchLine: (line) => /\bloadstring\s*\(/.test(line)
  },
  {
    id: 'insert-service-load',
    title: 'InsertService:LoadAsset()',
    severity: 'high',
    explanation:
      'Dynamically inserts external Roblox assets at runtime; verify the asset ID and purpose before trusting.',
    matchLine: (line) =>
      /\bInsertService\b[\s\S]{0,60}:LoadAsset\s*\(/.test(line) ||
      /:LoadAsset\s*\(\s*\d+/.test(line)
  },
  {
    id: 'http-service',
    title: 'HttpService network access',
    severity: 'warning',
    explanation:
      'Makes outbound HTTP requests when HTTP Requests are enabled in the experience; verify target endpoints.',
    matchLine: (line) =>
      /\bHttpService\b|\b(?:GetAsync|PostAsync|RequestAsync)\s*\(/.test(line)
  },
  {
    id: 'obfuscated-bytes',
    title: 'Obfuscated byte/base64 string',
    severity: 'high',
    explanation:
      'Contains long escaped byte sequences or encoded blobs commonly used to conceal malicious script logic.',
    matchLine: (line) =>
      BYTE_ESCAPE_PATTERN.test(line) || BASE64_BLOB_PATTERN.test(line)
  },
  {
    id: 'minified-line',
    title: 'Excessively long minified line',
    severity: 'warning',
    explanation:
      'A very long single line of dense code makes manual security review difficult; inspect carefully.',
    matchLine: (line) => {
      if (line.length < MINIFIED_LINE_THRESHOLD) return false
      const semicolons = (line.match(/;/g) ?? []).length
      const hasKeywords = /\b(?:local|function|return|end|require)\b/.test(line)
      return semicolons >= 3 || (hasKeywords && line.length >= 800)
    }
  }
]

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_match, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10))
    )
    .replace(/&amp;/g, '&')
}

function formatSnippet(line: string): string {
  const trimmed = line.trim()
  if (trimmed.length <= MAX_SNIPPET_LENGTH) {
    return trimmed
  }
  return `${trimmed.slice(0, MAX_SNIPPET_LENGTH - 1)}…`
}

export function extractScriptsFromRbxmxXml(xml: string): ExtractedScriptEntry[] {
  if (!xml || !/<roblox\b/i.test(xml)) {
    return []
  }

  const results: ExtractedScriptEntry[] = []
  const tokenPattern = /<Item\b([^>]*)>|<\/Item>/g
  const stack: Array<{ isScript: boolean; name: string; contentStart: number }> = []
  let scriptIndex = 0

  const extractProperty = (
    body: string,
    tagName: string,
    propName: string
  ): string | null => {
    const pattern = new RegExp(
      `<${tagName}\\s+name="${propName}"[^>]*>([\\s\\S]*?)<\\/${tagName}>`
    )
    const match = pattern.exec(body)
    return match ? decodeXmlEntities(match[1]) : null
  }

  const ownPropertiesSlice = (rawBody: string): string => {
    const nestedIdx = rawBody.indexOf('<Item')
    const slice = nestedIdx >= 0 ? rawBody.slice(0, nestedIdx) : rawBody
    const propsMatch = /<Properties>([\s\S]*?)<\/Properties>/.exec(slice)
    return propsMatch ? propsMatch[1] : ''
  }

  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(xml)) !== null) {
    const full = match[0]
    if (full.startsWith('</')) {
      const opened = stack.pop()
      if (!opened) continue
      const inner = xml.slice(opened.contentStart, match.index)
      const props = ownPropertiesSlice(inner)
      const explicitName = extractProperty(props, 'string', 'Name')?.trim()
      if (opened.isScript) {
        const source = extractProperty(props, 'ProtectedString', 'Source') ?? ''
        scriptIndex += 1
        const leafName = explicitName || `Script${scriptIndex}`
        const parentNames = stack
          .map((item) => item.name)
          .filter((name) => name.length > 0)
        const scriptPath = [...parentNames, leafName].join('.')
        results.push({ path: scriptPath, source })
      }
      continue
    }

    const attrs = match[1] ?? ''
    const classMatch = /\bclass="([^"]+)"/.exec(attrs)
    const className = classMatch ? classMatch[1] : ''
    const isScript =
      className === 'Script' ||
      className === 'LocalScript' ||
      className === 'ModuleScript'

    // Peek at the opening item's own <Properties> block so nested child paths have names.
    const peekEnd = Math.min(xml.length, tokenPattern.lastIndex + 2048)
    const peekSlice = ownPropertiesSlice(xml.slice(tokenPattern.lastIndex, peekEnd))
    const name =
      extractProperty(peekSlice, 'string', 'Name')?.trim() || className || 'Instance'

    stack.push({
      isScript,
      name,
      contentStart: tokenPattern.lastIndex
    })
  }

  return results
}

function summarizeBadge(
  badge: ScriptSafetyBadge,
  scriptCount: number,
  findingCount: number,
  inspectedSource: boolean
): string {
  switch (badge) {
    case 'no-scripts':
      return 'No scripts detected in this asset.'
    case 'scripts-verified':
      return inspectedSource
        ? `Scanned ${scriptCount} script(s) from a verified creator with no risky patterns.`
        : 'Contains scripts from a verified creator. Review in Studio Explorer after inserting.'
    case 'scripts-inspect':
      if (findingCount > 0) {
        return `Found ${findingCount} warning(s) across ${scriptCount} script(s). Inspect before playtesting.`
      }
      return inspectedSource
        ? `Contains ${scriptCount} script(s) from an unverified creator. Inspect before trusting.`
        : 'Contains scripts whose source could not be inspected anonymously. Review in Studio first.'
    case 'risky':
      return `Detected ${findingCount} suspicious pattern(s) across ${scriptCount} script(s). Verify carefully before inserting.`
  }
}

export function scanScriptsForSafety(input: ScanScriptsInput): ScriptSafetyReport {
  const findings: ScriptSafetyFinding[] = []
  const seenKeys = new Set<string>()
  const inspectedSource = input.scripts.length > 0

  for (const script of input.scripts) {
    const lines = script.source.replace(/\r\n/g, '\n').split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      const lineNumber = index + 1
      for (const rule of LINE_RULES) {
        if (!rule.matchLine(line)) continue
        const dedupeKey = `${rule.id}:${script.path}:${lineNumber}`
        if (seenKeys.has(dedupeKey)) continue
        seenKeys.add(dedupeKey)
        findings.push({
          ruleId: rule.id,
          title: rule.title,
          severity: rule.severity,
          scriptPath: script.path,
          line: lineNumber,
          snippet: formatSnippet(line),
          explanation: rule.explanation
        })
      }
    }

    // Check multi-line InsertService:LoadAsset pattern if not caught on a single line.
    if (
      /\bInsertService\b[\s\S]{0,60}:LoadAsset\s*\(/.test(script.source) &&
      !findings.some(
        (finding) =>
          finding.ruleId === 'insert-service-load' &&
          finding.scriptPath === script.path
      )
    ) {
      const match = /\bInsertService\b[\s\S]{0,60}:LoadAsset\s*\(/.exec(script.source)
      const offset = match?.index ?? 0
      const lineNumber = script.source.slice(0, offset).split('\n').length
      const snippet = (match?.[0] ?? 'InsertService:LoadAsset(').replace(/\s+/g, ' ')
      findings.push({
        ruleId: 'insert-service-load',
        title: 'InsertService:LoadAsset()',
        severity: 'high',
        scriptPath: script.path,
        line: lineNumber,
        snippet: formatSnippet(snippet),
        explanation:
          'Dynamically inserts external Roblox assets at runtime; verify the asset ID and purpose before trusting.'
      })
    }
  }

  const hasHigh = findings.some((finding) => finding.severity === 'high')
  const hasWarning = findings.some((finding) => finding.severity === 'warning')
  const hasScripts = input.scripts.length > 0 || Boolean(input.hasScriptsFlag)

  let badge: ScriptSafetyBadge
  if (hasHigh) {
    badge = 'risky'
  } else if (!hasScripts) {
    badge = 'no-scripts'
  } else if (hasWarning) {
    badge = 'scripts-inspect'
  } else if (input.isVerifiedCreator) {
    badge = 'scripts-verified'
  } else {
    badge = 'scripts-inspect'
  }

  const note =
    input.sourceUnavailableNote ??
    (input.hasScriptsFlag && input.scripts.length === 0
      ? 'Script source was not available anonymously. Insert only into a test place and inspect scripts in Studio Explorer.'
      : null)

  return {
    badge,
    summary: summarizeBadge(
      badge,
      input.scripts.length,
      findings.length,
      inspectedSource
    ),
    scriptCount: input.scripts.length,
    inspectedSource,
    isVerifiedCreator: input.isVerifiedCreator,
    findings,
    note
  }
}
