import type {
  ChatAvailableCommand,
  ChatBackgroundCommandStatus,
  ChatBackgroundCommandView,
  ChatSessionUsage,
  TimelinePart
} from '@shared/contracts'

export interface SlashCommandMatch {
  start: number
  end: number
  query: string
}

export interface SlashCommandItem {
  name: string
  description: string
  inputHint: string | null
  source: 'workspace' | 'agent'
}

export interface UnifiedBackgroundCommand {
  id: string
  commandLine: string
  cwd: string | null
  source: 'acp-terminal' | 'direct-api' | 'tool-call'
  status: ChatBackgroundCommandStatus
  startedAt: string
  finishedAt: string | null
  exitCode: number | null
  signal: string | null
  output: string
  truncated: boolean
  killable: boolean
  dismissible: boolean
}

export interface ContextMeterView {
  percent: number
  tone: 'normal' | 'warning' | 'danger'
  label: string
  title: string
}

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { name: 'new', description: 'Start a new draft chat', inputHint: null, source: 'workspace' },
  { name: 'diff', description: 'Open Quick Diff viewer', inputHint: null, source: 'workspace' },
  { name: 'editor', description: 'Open Quick Editor', inputHint: null, source: 'workspace' },
  {
    name: 'context',
    description: 'Open Playbook, Guidance & Audit modal',
    inputHint: null,
    source: 'workspace'
  },
  {
    name: 'tasks',
    description: 'Toggle Tasks checklist dock',
    inputHint: null,
    source: 'workspace'
  },
  {
    name: 'export',
    description: 'Export chat transcript to Markdown',
    inputHint: null,
    source: 'workspace'
  },
  { name: 'pin', description: 'Pin or unpin this chat', inputHint: null, source: 'workspace' },
  { name: 'rename', description: 'Rename this chat', inputHint: null, source: 'workspace' },
  {
    name: 'stop',
    description: 'Stop the active agent turn',
    inputHint: null,
    source: 'workspace'
  },
  {
    name: 'clear-queue',
    description: 'Clear queued follow-up messages',
    inputHint: null,
    source: 'workspace'
  }
]

const BUILTIN_NAME_SET = new Set(BUILTIN_SLASH_COMMANDS.map((cmd) => cmd.name.toLowerCase()))

export function isBuiltinSlashCommand(name: string): boolean {
  return BUILTIN_NAME_SET.has(name.trim().replace(/^\/+/, '').toLowerCase())
}

export function findSlashCommand(value: string, caret: number): SlashCommandMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, value.length))
  const before = value.slice(0, safeCaret)
  const match = /^(\s*)\/([^\s/]*)$/.exec(before)
  if (!match) {
    return null
  }
  const start = match[1].length
  return { start, end: safeCaret, query: match[2] }
}

export function mergeAndFilterSlashCommands(
  agentCommands: readonly ChatAvailableCommand[],
  query: string,
  options?: {
    hasQueue?: boolean
    isRunning?: boolean
    hasTasks?: boolean
  }
): SlashCommandItem[] {
  const normalizedQuery = query.trim().toLowerCase()
  const byName = new Map<string, SlashCommandItem>()

  for (const cmd of BUILTIN_SLASH_COMMANDS) {
    if (cmd.name === 'stop' && options?.isRunning === false) {
      continue
    }
    if (cmd.name === 'clear-queue' && options?.hasQueue === false) {
      continue
    }
    if (cmd.name === 'tasks' && options?.hasTasks === false) {
      continue
    }
    byName.set(cmd.name.toLowerCase(), cmd)
  }

  for (const cmd of agentCommands) {
    const cleanName = cmd.name.trim().replace(/^\/+/, '')
    if (!cleanName) {
      continue
    }
    byName.set(cleanName.toLowerCase(), {
      name: cleanName,
      description: cmd.description?.trim() || 'Agent command',
      inputHint: cmd.inputHint?.trim() || null,
      source: 'agent'
    })
  }

  const all = [...byName.values()]
  if (!normalizedQuery) {
    return all
  }

  const prefix: SlashCommandItem[] = []
  const substring: SlashCommandItem[] = []
  for (const item of all) {
    const nameLower = item.name.toLowerCase()
    const descLower = item.description.toLowerCase()
    if (nameLower.startsWith(normalizedQuery)) {
      prefix.push(item)
    } else if (nameLower.includes(normalizedQuery) || descLower.includes(normalizedQuery)) {
      substring.push(item)
    }
  }
  return [...prefix, ...substring]
}

function formatCommandLine(command: string, args: readonly string[]): string {
  if (args.length === 0) {
    return command
  }
  const formattedArgs = args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))
  return `${command} ${formattedArgs.join(' ')}`
}

export function buildUnifiedBackgroundCommands(
  managed: readonly ChatBackgroundCommandView[],
  parts: readonly TimelinePart[]
): UnifiedBackgroundCommand[] {
  const result: UnifiedBackgroundCommand[] = managed.map((cmd) => ({
    id: cmd.id,
    commandLine: formatCommandLine(cmd.command, cmd.args),
    cwd: cmd.cwd,
    source: cmd.source,
    status: cmd.status,
    startedAt: cmd.startedAt,
    finishedAt: cmd.finishedAt,
    exitCode: cmd.exitCode,
    signal: cmd.signal,
    output: cmd.output,
    truncated: cmd.truncated,
    killable: cmd.status === 'running',
    dismissible: cmd.status !== 'running'
  }))

  const hasManagedRunning = result.some((item) => item.status === 'running')
  if (!hasManagedRunning) {
    for (const part of parts) {
      if (part.kind !== 'tool_call') {
        continue
      }
      if (part.toolKind !== 'execute' || part.status !== 'in_progress') {
        continue
      }
      const commandPreview = part.rawInputPreview ?? ''
      let commandLine = part.title
      if (commandPreview) {
        try {
          const parsed = JSON.parse(commandPreview) as { command?: unknown }
          if (typeof parsed.command === 'string' && parsed.command.trim()) {
            commandLine = parsed.command.trim()
          }
        } catch {
          // Keep tool title when input preview is not JSON.
        }
      }
      result.push({
        id: `tool:${part.toolCallId}`,
        commandLine,
        cwd: null,
        source: 'tool-call',
        status: 'running',
        startedAt: part.createdAt,
        finishedAt: null,
        exitCode: null,
        signal: null,
        output: part.contentText ?? part.rawOutputPreview ?? '',
        truncated: false,
        killable: false,
        dismissible: false
      })
    }
  }

  return result.sort((left, right) => {
    const leftRunning = left.status === 'running' ? 1 : 0
    const rightRunning = right.status === 'running' ? 1 : 0
    if (leftRunning !== rightRunning) {
      return rightRunning - leftRunning
    }
    return right.startedAt.localeCompare(left.startedAt)
  })
}

export function formatElapsedSeconds(
  startedAtIso: string,
  nowMs: number,
  finishedAtIso?: string | null
): string {
  const start = Date.parse(startedAtIso)
  const end = finishedAtIso ? Date.parse(finishedAtIso) : nowMs
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return '0s'
  }
  const totalSec = Math.max(0, Math.floor((end - start) / 1000))
  if (totalSec < 60) {
    return `${totalSec}s`
  }
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return `${minutes}m ${seconds}s`
}

export function computeContextMeter(usage: ChatSessionUsage | null): ContextMeterView | null {
  if (
    !usage ||
    typeof usage.contextUsed !== 'number' ||
    typeof usage.contextSize !== 'number' ||
    !Number.isFinite(usage.contextUsed) ||
    !Number.isFinite(usage.contextSize) ||
    usage.contextSize <= 0
  ) {
    return null
  }
  const percent = Math.max(0, Math.min(100, Math.round((usage.contextUsed / usage.contextSize) * 100)))
  const tone: ContextMeterView['tone'] =
    percent >= 90 ? 'danger' : percent >= 75 ? 'warning' : 'normal'
  return {
    percent,
    tone,
    label: `${percent}%`,
    title: `Context window: ${usage.contextUsed.toLocaleString('en-US')} / ${usage.contextSize.toLocaleString('en-US')} tokens (${percent}%)`
  }
}

export function toWorkspaceMentionPath(absOrName: string, projectPath: string | null): string {
  const trimmed = absOrName.trim()
  if (!trimmed) {
    return ''
  }
  const normInput = trimmed.replace(/\\/g, '/')
  if (!projectPath) {
    return normInput
  }
  const normRoot = projectPath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const isWinPath = /^[a-zA-Z]:\//.test(normRoot)
  const cmpInput = isWinPath ? normInput.toLowerCase() : normInput
  const cmpRoot = isWinPath ? normRoot.toLowerCase() : normRoot
  if (cmpInput.startsWith(`${cmpRoot}/`)) {
    return normInput.slice(normRoot.length + 1)
  }
  return normInput
}
