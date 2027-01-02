import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentCapabilities,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionNotification,
  ToolCallUpdate
} from '@agentclientprotocol/sdk'
import {
  AGENT_IDS,
  agentDisplayName,
  isAgentId,
  isChatPermissionMode,
  type AgentId,
  type AttachQaSnapshotRequest,
  type DirectApiProviderId,
  type AgentMessagePart,
  type ChangeFileEntry,
  type ChatEvent,
  type ChangesPart,
  type ChatConfigOptionView,
  type ChatPermissionMode,
  type ChatSendMessageOptions,
  type ChatSessionDetail,
  type ChatSessionState,
  type ChatSessionSummary,
  type ChatSessionUsage,
  type CreateChatSessionOptions,
  type ErrorPart,
  type PermissionAuditDecision,
  type PermissionAuditEntry,
  type PermissionAuditScope,
  type PermissionOptionView,
  type PermissionPart,
  type PlanEntryView,
  type PlanPart,
  type RequestChangesInput,
  type RequestChangesResult,
  type RunQaPlaytestRequest,
  type ThinkingPart,
  type TimelinePart,
  type ToolCallPart,
  type UserMessagePart
} from '@shared/contracts'
import type { ChatRepository, StoredChatSession } from '../database/chatRepository'
import type { ProjectService } from '../projects/projectService'
import type { SettingsService } from '../settings/settingsService'
import {
  pickAutoAuthenticateMethod,
  type AgentService
} from '../agents/agentService'
import {
  applyDesiredEffortToAcpSession,
  applyDesiredModelToAcpSession,
  isEffortConfigOption
} from '../agents/agentModelsService'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { Logger } from '../logging/logger'
import { redactText } from '../logging/logger'
import { AcpClient } from '../acp/acpClient'
import { DirectApiClient } from '../agents/directApiClient'
import type { ResolvedMcpBundle } from '../mcp/mcpService'
import type { PlaybookService } from '../playbook/playbookService'
import { QaPlaytestRunner } from '../studio/qaPlaytestRunner'
import type { StudioService } from '../studio/studioService'
import {
  ChangeTracker,
  type BaselineSnapshot,
  type FinalizedTurnChanges
} from '../changes/changeTracker'

export interface ChatServiceDeps {
  repository: ChatRepository
  projectService: ProjectService
  settingsService: SettingsService
  agents: AgentService
  getDirectApiAuth?: () => {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null
  mcpService?: {
    resolveForAgent(
      capabilities?: AgentCapabilities | null
    ): Promise<ResolvedMcpBundle>
  }
  playbookService?: PlaybookService
  studioService?: Pick<
    StudioService,
    'getCockpitStatus' | 'setPlay' | 'getConsole' | 'getScreenshot'
  >
  supervisor: ProcessSupervisor
  logger: Logger
  emitEvent: (event: ChatEvent) => void
  onNotify?: (notification: { title: string; body: string }) => void
  appVersion?: string
  flushDelayMs?: number
  cancelGraceMs?: number
  shutdownTimeoutMs?: number
  snapshotRoot: string
}

export interface ProjectChangesEntry {
  sessionId: string
  sessionTitle: string
  sessionState: ChatSessionState
  part: ChangesPart
}

interface PendingPermission {
  permissionId: string
  runtime: RuntimeSession
  part: PermissionPart
  options: PermissionOptionView[]
  resolve: (response: RequestPermissionResponse) => void
  cleanup: () => void
}

interface RuntimeSession {
  record: StoredChatSession
  parts: TimelinePart[]
  nextSeq: number
  state: ChatSessionState
  client: AcpClient | DirectApiClient | null
  acpSessionId: string | null
  pendingPermissions: Set<string>
  running: boolean
  cancelRequested: boolean
  closed: boolean
  error: string | null
  dirtyParts: Set<string>
  flushTimer: NodeJS.Timeout | null
  toolParts: Map<string, ToolCallPart>
  busy: boolean
  currentTurn: { turnId: string; baseline: BaselineSnapshot } | null
  finalizePromise: Promise<void> | null
  cancelTimer: NodeJS.Timeout | null
  closingClient: Promise<void> | null
  usage: ChatSessionUsage | null
  configOptions: ChatConfigOptionView[]
  planPart: PlanPart | null
}

const DEFAULT_FLUSH_DELAY_MS = 200
const DEFAULT_CANCEL_GRACE_MS = 2_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000
const SESSION_RESTORE_TIMEOUT_MS = 2_500
const MAX_GUIDANCE_BYTES = 128 * 1024
const MAX_MESSAGE_LENGTH = 100_000
const MAX_SESSION_TITLE_LENGTH = 120

function deriveChatTitle(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= 48) {
    return oneLine
  }
  return `${oneLine.slice(0, 47).trimEnd()}…`
}

function previewValue(value: unknown, maxLength = 4000): string | null {
  if (value === undefined || value === null) {
    return null
  }
  let text: string
  if (typeof value === 'string') {
    text = value
  } else {
    try {
      text = JSON.stringify(value, null, 2)
    } catch {
      text = String(value)
    }
  }
  if (!text) {
    return null
  }
  const redacted = redactText(text)
  return redacted.length > maxLength
    ? `${redacted.slice(0, maxLength)}\n… (truncated)`
    : redacted
}

function extractToolContentText(value: unknown): string | null {
  if (!Array.isArray(value)) {
    return null
  }
  const chunks: string[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record.type === 'content') {
      const inner = record.content
      if (inner && typeof inner === 'object') {
        const content = inner as Record<string, unknown>
        if (content.type === 'text' && typeof content.text === 'string') {
          chunks.push(content.text)
        }
      }
    } else if (record.type === 'diff') {
      const filePath = typeof record.path === 'string' ? record.path : 'file'
      chunks.push(`Diff: ${filePath}`)
    } else if (record.type === 'terminal') {
      const terminalId = typeof record.terminalId === 'string' ? record.terminalId : ''
      chunks.push(`Terminal: ${terminalId}`.trim())
    }
  }
  if (chunks.length === 0) {
    return null
  }
  return previewValue(chunks.join('\n'))
}

function extractToolLocations(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const result: string[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.path !== 'string') continue
    const line = typeof record.line === 'number' ? `:${record.line}` : ''
    result.push(`${record.path}${line}`)
  }
  return result.slice(0, 20)
}

function extractTextContent(value: unknown): string | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as Record<string, unknown>
  return record.type === 'text' && typeof record.text === 'string' ? record.text : null
}

function describeAgentError(
  error: unknown,
  agentName: string
): { message: string; hint: string | null } {
  const raw = error instanceof Error ? error.message : String(error)
  const message = redactText(raw || 'The agent returned an unknown error.')

  if (/authentication|unauthorized|api key.*invalid|\b401\b/i.test(message)) {
    return {
      message,
      hint: `${agentName} rejected its model credentials. Check the agent's model or sign-in settings outside Roblue, then try again.`
    }
  }

  if (/closed|disconnected|exited|EPIPE|ECONNRESET/i.test(message)) {
    return {
      message,
      hint: `The agent process stopped. Check ${agentName} in Agent & Settings, or start a new chat.`
    }
  }

  if (/timed? ?out/i.test(message)) {
    return {
      message,
      hint: 'The agent took too long to respond. Try again or start a new chat.'
    }
  }

  return { message, hint: null }
}

function resolveAgentId(record: StoredChatSession): AgentId {
  return isAgentId(record.agentId) ? record.agentId : AGENT_IDS.deepseekHarness
}

const READ_ONLY_TOOL_PATTERN =
  /^(?:read|view|list|search|grep|find|glob|stat|inspect|get_console_output|get_studio_state|list_roblox_studios|screen_capture|get_permissions|search_asset)\b/i
const EDIT_TOOL_PATTERN =
  /^(?:write|edit|patch|create|update|replace|save|format|insert_text|apply_patch)\b/i
const DANGEROUS_TOOL_PATTERN =
  /\b(?:execute|bash|shell|terminal|powershell|cmd|sh|run_command|delete|remove|rm|rmdir|unlink|execute_luau|open_cloud_invoke|upload|publish|install|git_push|force)\b/i

export function shouldAutoApprovePermission(
  mode: ChatPermissionMode,
  toolCall: RequestPermissionRequest['toolCall'],
  relatedTool?: ToolCallPart | null
): boolean {
  if (mode === 'ask') return false
  if (mode === 'full-auto') return true

  const kind = String(toolCall.kind ?? relatedTool?.toolKind ?? '')
    .trim()
    .toLowerCase()
  const nameOrTitle = String(
    relatedTool?.toolName ?? toolCall.title ?? relatedTool?.title ?? ''
  ).trim()

  if (mode === 'auto-read') {
    if (kind === 'read' || kind === 'search' || kind === 'fetch') {
      return true
    }
    if (kind && kind !== 'other') {
      return false
    }
    return (
      READ_ONLY_TOOL_PATTERN.test(nameOrTitle) &&
      !DANGEROUS_TOOL_PATTERN.test(nameOrTitle)
    )
  }

  if (mode === 'auto-edit') {
    if (
      kind === 'read' ||
      kind === 'search' ||
      kind === 'fetch' ||
      kind === 'edit' ||
      kind === 'move'
    ) {
      return true
    }
    if (kind === 'execute' || kind === 'delete') {
      return false
    }
    if (DANGEROUS_TOOL_PATTERN.test(nameOrTitle)) {
      return false
    }
    return (
      READ_ONLY_TOOL_PATTERN.test(nameOrTitle) ||
      EDIT_TOOL_PATTERN.test(nameOrTitle)
    )
  }

  return false
}

export function pickAutoAllowOption(
  options: readonly PermissionOptionView[]
): PermissionOptionView | null {
  return (
    options.find((option) => option.kind === 'allow_once') ??
    options.find((option) => option.kind === 'allow_always') ??
    null
  )
}

const KNOWN_PERMISSION_SCOPES: ReadonlySet<string> = new Set([
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always'
])

function toFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function mapConfigOption(option: SessionConfigOption): ChatConfigOptionView {
  const record = option as unknown as Record<string, unknown>
  const rawCurrent = record.currentValue
  const currentValue =
    typeof rawCurrent === 'string'
      ? rawCurrent
      : typeof rawCurrent === 'boolean'
        ? String(rawCurrent)
        : rawCurrent === null || rawCurrent === undefined
          ? ''
          : String(rawCurrent)

  const choices: Array<{ value: string; name: string }> = []
  if (Array.isArray(record.options)) {
    for (const entry of record.options) {
      if (!entry || typeof entry !== 'object') continue
      const entryRecord = entry as Record<string, unknown>
      if (Array.isArray(entryRecord.options)) {
        for (const grouped of entryRecord.options) {
          if (!grouped || typeof grouped !== 'object') continue
          const groupedRecord = grouped as Record<string, unknown>
          if (groupedRecord.value === undefined || groupedRecord.value === null) continue
          choices.push({
            value: String(groupedRecord.value),
            name:
              typeof groupedRecord.name === 'string'
                ? groupedRecord.name
                : String(groupedRecord.value)
          })
        }
      } else if (entryRecord.value !== undefined && entryRecord.value !== null) {
        choices.push({
          value: String(entryRecord.value),
          name:
            typeof entryRecord.name === 'string'
              ? entryRecord.name
              : String(entryRecord.value)
        })
      }
    }
  }
  if (record.type === 'boolean' && choices.length === 0) {
    choices.push({ value: 'true', name: 'On' }, { value: 'false', name: 'Off' })
  }

  return {
    id: typeof record.id === 'string' ? record.id : String(record.id ?? ''),
    name: typeof record.name === 'string' ? record.name : String(record.id ?? ''),
    category: typeof record.category === 'string' ? record.category : null,
    currentValue,
    options: choices
  }
}

function mapConfigOptions(
  options: readonly SessionConfigOption[] | null | undefined
): ChatConfigOptionView[] {
  if (!Array.isArray(options)) {
    return []
  }
  const mapped: ChatConfigOptionView[] = []
  for (const option of options) {
    if (!option || typeof option !== 'object') continue
    const view = mapConfigOption(option)
    if (view.id) {
      mapped.push(view)
    }
  }
  return mapped
}

export class ChatService {
  private readonly runtimes = new Map<string, RuntimeSession>()
  private readonly pendingPermissions = new Map<string, PendingPermission>()
  private readonly sessionLocks = new Map<string, Promise<void>>()
  private readonly activeSnapshotTurns: Set<string>
  private readonly flushDelayMs: number
  private readonly cancelGraceMs: number
  private readonly shutdownTimeoutMs: number
  private readonly changeTracker: ChangeTracker
  private readonly qaRunner: QaPlaytestRunner | null
  private shuttingDown = false

  constructor(private readonly deps: ChatServiceDeps) {
    this.flushDelayMs = deps.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS
    this.cancelGraceMs = deps.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS
    this.shutdownTimeoutMs = deps.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS
    this.changeTracker = new ChangeTracker(deps.snapshotRoot, deps.logger)
    this.qaRunner = deps.studioService
      ? new QaPlaytestRunner({
          studioService: deps.studioService,
          changeTracker: this.changeTracker,
          logger: deps.logger
        })
      : null
    this.activeSnapshotTurns = new Set(this.deps.repository.listActiveChangeTurnIds())
    void this.changeTracker
      .cleanupOrphanSnapshots(this.activeSnapshotTurns)
      .then((removed) => {
        if (removed > 0) {
          this.deps.logger.info('Removed orphaned change snapshots', { removed })
        }
      })
      .catch((error: unknown) => {
        this.deps.logger.warn('Failed to clean up orphaned change snapshots', {
          error: error instanceof Error ? error.message : String(error)
        })
      })
  }

  listSessions(projectId?: string): ChatSessionSummary[] {
    return this.deps.repository.listSessions(projectId).map((record) => {
      const runtime = this.runtimes.get(record.id)
      return runtime ? this.summaryFromRuntime(runtime) : this.detachedSummary(record)
    })
  }

  listChangesByProject(projectId: string): ProjectChangesEntry[] {
    return this.deps.repository
      .listChangesByProject(projectId)
      .map((entry) => {
        const runtime = this.runtimes.get(entry.sessionId)
        const runtimePart = runtime?.parts.find(
          (part): part is ChangesPart => part.kind === 'changes' && part.id === entry.part.id
        )
        return {
          sessionId: entry.sessionId,
          sessionTitle: runtime?.record.title ?? entry.sessionTitle,
          sessionState: runtime ? runtime.state : 'detached',
          part: structuredClone(runtimePart ?? entry.part)
        }
      })
      .sort((left, right) => right.part.createdAt.localeCompare(left.part.createdAt))
  }

  async readProjectGuidance(projectId: string): Promise<string | null> {
    const project = this.deps.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      return null
    }

    const guidancePath = path.join(path.resolve(project.path), 'AGENTS.md')
    try {
      const info = await lstat(guidancePath)
      if (!info.isFile() || info.isSymbolicLink()) {
        return null
      }
      if (info.size > MAX_GUIDANCE_BYTES) {
        this.deps.logger.warn('Project guidance file is too large to read', {
          projectId,
          size: info.size
        })
        return null
      }
      const text = await readFile(guidancePath, 'utf8')
      return text.trim().length > 0 ? text : null
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return null
      }
      this.deps.logger.warn('Could not read project guidance file', {
        projectId,
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    }
  }

  createSession(
    projectId: string,
    options?: CreateChatSessionOptions
  ): ChatSessionDetail {
    this.assertNotShuttingDown()
    const project = this.deps.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const selection = this.deps.settingsService.resolveAgentSelection('chat', {
      agentId: options?.agentId,
      modelId: options?.modelId,
      effort: options?.effort
    })

    const now = new Date().toISOString()
    const record: StoredChatSession = {
      id: randomUUID(),
      projectId,
      title: 'New chat',
      agentId: selection.agentId,
      acpSessionId: null,
      createdAt: now,
      updatedAt: now,
      pinned: false,
      permissionMode: this.deps.settingsService.resolvePermissionModeForAgent(
        selection.agentId
      ),
      modelId: selection.modelId,
      effort: selection.effort
    }

    this.deps.repository.insertSession(record)
    const runtime = this.createRuntime(record, [])
    this.runtimes.set(record.id, runtime)
    this.emitSession(runtime)
    return this.detailFromRuntime(runtime)
  }

  getSession(sessionId: string): ChatSessionDetail {
    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }

    const runtime = this.runtimes.get(sessionId)
    if (runtime) {
      return this.detailFromRuntime(runtime)
    }

    return {
      ...this.detachedSummary(record),
      parts: this.deps.repository.listParts(sessionId)
    }
  }

  renameSession(sessionId: string, title: string): ChatSessionSummary {
    this.assertNotShuttingDown()
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Chat session id is required.')
    }
    if (typeof title !== 'string') {
      throw new Error('Chat title must be a string.')
    }
    const trimmed = title.trim()
    if (!trimmed) {
      throw new Error('Chat title cannot be empty.')
    }
    if (trimmed.length > MAX_SESSION_TITLE_LENGTH) {
      throw new Error(
        `Chat title is too long (max ${MAX_SESSION_TITLE_LENGTH} characters).`
      )
    }

    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }

    this.deps.repository.updateSessionTitle(sessionId, trimmed)
    record.title = trimmed

    const runtime = this.runtimes.get(sessionId)
    if (runtime) {
      runtime.record.title = trimmed
    }
    const summary = runtime
      ? this.summaryFromRuntime(runtime)
      : this.detachedSummary(record)
    this.emit({ type: 'session_updated', session: structuredClone(summary) })
    return summary
  }

  setSessionPinned(sessionId: string, pinned: boolean): ChatSessionSummary {
    this.assertNotShuttingDown()
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Chat session id is required.')
    }
    if (typeof pinned !== 'boolean') {
      throw new Error('Pinned must be a boolean.')
    }

    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }

    this.deps.repository.setSessionPinned(sessionId, pinned)
    record.pinned = pinned
    const runtime = this.runtimes.get(sessionId)
    if (runtime) {
      runtime.record.pinned = pinned
    }
    const summary = runtime
      ? this.summaryFromRuntime(runtime)
      : this.detachedSummary(record)
    this.emit({ type: 'session_updated', session: structuredClone(summary) })
    return summary
  }

  setSessionPermissionMode(
    sessionId: string,
    mode: ChatPermissionMode
  ): ChatSessionSummary {
    this.assertNotShuttingDown()
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Chat session id is required.')
    }
    if (!isChatPermissionMode(mode)) {
      throw new Error('Invalid chat permission mode.')
    }

    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }

    this.deps.repository.updateSessionPermissionMode(sessionId, mode)
    record.permissionMode = mode
    const runtime = this.runtimes.get(sessionId)
    if (runtime) {
      runtime.record.permissionMode = mode
      const matchingPending = [...this.pendingPermissions.values()].filter(
        (entry) => entry.runtime === runtime
      )
      for (const pending of matchingPending) {
        const relatedTool = runtime.toolParts.get(pending.part.toolCallId)
        if (
          shouldAutoApprovePermission(
            mode,
            { toolCallId: pending.part.toolCallId, title: pending.part.title },
            relatedTool
          )
        ) {
          const allow = pickAutoAllowOption(pending.options)
          if (allow) {
            this.settlePermission(pending, allow.optionId)
          }
        }
      }
    }
    const summary = runtime
      ? this.summaryFromRuntime(runtime)
      : this.detachedSummary(record)
    this.emit({ type: 'session_updated', session: structuredClone(summary) })
    return summary
  }

  listPermissionAudit(projectId: string, limit = 100): PermissionAuditEntry[] {
    if (typeof projectId !== 'string' || projectId.trim() === '') {
      throw new Error('Project id is required.')
    }
    return this.deps.repository.listPermissionAudit(projectId, limit)
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Promise<ChatSessionDetail> {
    this.assertNotShuttingDown()
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Chat session id is required.')
    }
    if (typeof configId !== 'string' || configId.trim() === '') {
      throw new Error('Config option id is required.')
    }
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error('Config option value is required.')
    }
    const runtime = this.runtimes.get(sessionId)
    if (!runtime) {
      throw new Error(
        'This chat is from a previous app session. Start a new chat to continue.'
      )
    }
    const trimmedConfigId = configId.trim()
    const trimmedValue = value.trim()

    return this.withSessionLock(sessionId, async () => {
      this.assertNotShuttingDown()
      const activeRuntime = this.runtimes.get(sessionId)
      if (!activeRuntime || activeRuntime !== runtime) {
        throw new Error(
          'This chat is from a previous app session. Start a new chat to continue.'
        )
      }
      if (runtime.closed) {
        throw new Error('This chat is closed. Start a new chat to continue.')
      }

      const project = this.deps.projectService.findById(runtime.record.projectId)
      if (!project) {
        throw new Error('Project not found.')
      }
      if (!project.exists) {
        throw new Error(`Project folder not found: ${project.path}`)
      }

      await this.ensureConnected(runtime, project.path)
      const client = runtime.client
      const acpSessionId = runtime.acpSessionId
      if (!client || !acpSessionId || !client.isConnected) {
        throw new Error('The agent connection was not ready.')
      }

      const options = await client.setConfigOption(
        acpSessionId,
        trimmedConfigId,
        trimmedValue
      )
      runtime.configOptions = mapConfigOptions(options)
      const changedOpt = runtime.configOptions.find(
        (entry) => entry.id === trimmedConfigId
      )
      if (
        changedOpt &&
        (changedOpt.category === 'model' || changedOpt.id === 'model')
      ) {
        runtime.record.modelId = trimmedValue
        this.deps.repository.updateSessionModelId(sessionId, trimmedValue)
      } else if (
        changedOpt &&
        isEffortConfigOption(changedOpt as unknown as Record<string, unknown>)
      ) {
        runtime.record.effort = trimmedValue
        this.deps.repository.updateSessionEffort(sessionId, trimmedValue)
      }
      this.emitSession(runtime)
      return this.detailFromRuntime(runtime)
    })
  }

  exportSessionMarkdown(sessionId: string): string {
    this.assertNotShuttingDown()
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('Chat session id is required.')
    }
    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }
    const runtime = this.runtimes.get(sessionId)
    const parts = runtime
      ? runtime.parts
      : this.deps.repository.listParts(sessionId)
    const project = this.deps.projectService.findById(record.projectId)
    const agentName = agentDisplayName(record.agentId)
    const safe = (value: string): string => redactText(value)
    const lines: string[] = []

    lines.push(`# ${safe(record.title)}`, '')
    lines.push(`- **Project:** ${safe(project?.name ?? record.projectId)}`)
    lines.push(`- **Agent:** ${safe(agentName)} (\`${record.agentId}\`)`)
    lines.push(`- **Created:** ${record.createdAt}`)
    lines.push(`- **Updated:** ${record.updatedAt}`)
    lines.push(
      `- **Messages:** ${parts.filter((part) => part.kind === 'user_message').length} user / ${parts.filter((part) => part.kind === 'agent_message').length} agent`
    )
    lines.push('')

    for (const part of parts) {
      switch (part.kind) {
        case 'user_message':
          lines.push('## User', '', safe(part.text), '')
          break
        case 'agent_message':
          lines.push(`## ${safe(agentName)}`, '', safe(part.text), '')
          break
        case 'thinking':
          lines.push(
            '<details>',
            '<summary>Reasoning</summary>',
            '',
            safe(part.text),
            '',
            '</details>',
            ''
          )
          break
        case 'tool_call': {
          lines.push(`### Tool call: ${safe(part.title)}`, '')
          lines.push(`- **Status:** ${part.status}`)
          const toolLabel = part.toolName ?? part.toolKind
          if (toolLabel) {
            lines.push(`- **Tool:** ${safe(toolLabel)}`)
          }
          if (part.locations.length > 0) {
            lines.push(
              `- **Locations:** ${part.locations.map((location) => `\`${safe(location)}\``).join(', ')}`
            )
          }
          lines.push('')
          if (part.rawInputPreview) {
            lines.push('**Input**', '', '```', safe(part.rawInputPreview), '```', '')
          }
          if (part.contentText) {
            lines.push('**Output**', '', '```', safe(part.contentText), '```', '')
          }
          if (part.rawOutputPreview) {
            lines.push(
              '**Raw output**',
              '',
              '```',
              safe(part.rawOutputPreview),
              '```',
              ''
            )
          }
          break
        }
        case 'permission':
          lines.push(`### Permission: ${safe(part.title)}`, '')
          lines.push(`- **Status:** ${part.status}`)
          lines.push(`- **Decision:** ${part.decision ?? 'pending'}`)
          if (part.selectedOptionName) {
            lines.push(`- **Selected:** ${safe(part.selectedOptionName)}`)
          }
          lines.push('')
          break
        case 'plan':
          lines.push('## Plan', '')
          for (const entry of part.entries) {
            const marker = entry.status === 'completed' ? 'x' : ' '
            const details = [
              entry.status,
              ...(entry.priority ? [entry.priority] : [])
            ].join(', ')
            lines.push(`- [${marker}] ${safe(entry.content)} _(${details})_`)
          }
          lines.push('')
          break
        case 'changes':
          lines.push(`### File changes (${part.files.length})`, '')
          for (const file of part.files) {
            lines.push(
              `- \`${safe(file.path)}\` — ${file.status}, ${file.decision}, +${file.additions} −${file.deletions}${file.binary ? ', binary' : ''}`
            )
          }
          lines.push('')
          break
        case 'error':
          lines.push('### Error', '', safe(part.message), '')
          if (part.hint) {
            lines.push(safe(part.hint), '')
          }
          break
        default:
          break
      }
    }

    return `${lines.join('\n').trimEnd()}\n`
  }

  async sendMessage(
    sessionId: string,
    text: string,
    options?: ChatSendMessageOptions
  ): Promise<void> {
    this.assertNotShuttingDown()
    const content = typeof text === 'string' ? text.trim() : ''
    if (!content) {
      throw new Error('Message cannot be empty.')
    }
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new Error('Message is too long.')
    }

    await this.withSessionLock(sessionId, async () => {
      this.assertNotShuttingDown()
      let runtime = this.runtimes.get(sessionId)
      let hydratedFromDetached = false
      if (!runtime) {
        const record = this.deps.repository.findSession(sessionId)
        if (!record) {
          throw new Error('Chat session not found.')
        }
        runtime = this.createRuntime(record, this.deps.repository.listParts(sessionId))
        this.runtimes.set(sessionId, runtime)
        hydratedFromDetached = true
      }
      if (runtime.closed) {
        throw new Error('This chat is closed. Start a new chat to continue.')
      }
      if (
        runtime.running ||
        runtime.busy ||
        runtime.state === 'starting' ||
        runtime.state === 'cancelling'
      ) {
        throw new Error('The agent is already working on this chat.')
      }

      const project = this.deps.projectService.findById(runtime.record.projectId)
      if (!project) {
        throw new Error('Project not found.')
      }
      if (!project.exists) {
        throw new Error(`Project folder not found: ${project.path}`)
      }

      if (
        runtime.parts.length === 0 &&
        !runtime.client &&
        options &&
        (options.agentId !== undefined ||
          options.modelId !== undefined ||
          options.effort !== undefined)
      ) {
        const nextAgentId =
          options.agentId && isAgentId(options.agentId)
            ? options.agentId
            : runtime.record.agentId
        const nextModelId =
          options.modelId !== undefined
            ? options.modelId?.trim() || null
            : (runtime.record.modelId ?? null)
        const nextEffort =
          options.effort !== undefined
            ? options.effort?.trim() || null
            : (runtime.record.effort ?? null)
        runtime.record.agentId = nextAgentId
        runtime.record.modelId = nextModelId
        runtime.record.effort = nextEffort
        this.deps.repository.updateSessionAgentConfig(
          runtime.record.id,
          nextAgentId,
          nextModelId,
          nextEffort
        )
      }

      const hadPreviousParts = runtime.parts.length > 0
      const previousAcpSessionId = runtime.acpSessionId ?? runtime.record.acpSessionId
      const wasDisconnected = !runtime.client?.isConnected || !runtime.acpSessionId

      runtime.busy = true

      try {
        const connectResult = await this.ensureConnected(runtime, project.path, {
          resumeSessionId: wasDisconnected ? (previousAcpSessionId ?? null) : null
        })

        if (runtime.closed || this.shuttingDown) {
          throw new Error('This chat was closed while connecting to the agent.')
        }

        const client = runtime.client
        const acpSessionId = runtime.acpSessionId
        if (!client || !acpSessionId || !client.isConnected) {
          throw new Error('The agent connection was not ready.')
        }

        const turnId = randomUUID()
        this.activeSnapshotTurns.add(turnId)
        let baseline: BaselineSnapshot
        try {
          baseline = await this.changeTracker.captureBaseline(project.path, turnId)
        } catch (error) {
          this.activeSnapshotTurns.delete(turnId)
          throw new Error(
            `Could not capture a change baseline before sending: ${redactText(
              error instanceof Error ? error.message : String(error)
            )}`
          )
        }

        if (
          runtime.closed ||
          this.shuttingDown ||
          runtime.client !== client ||
          !client.isConnected
        ) {
          await this.changeTracker.discardBaseline(baseline)
          this.activeSnapshotTurns.delete(turnId)
          throw new Error(
            runtime.closed || this.shuttingDown
              ? 'This chat was closed while preparing the message.'
              : 'The agent disconnected while preparing the message. Please try again.'
          )
        }

        runtime.currentTurn = { turnId, baseline }

        const resumePrefix =
          wasDisconnected && hadPreviousParts && !connectResult.resumedNative
            ? this.buildResumeContextPrefix(runtime.parts)
            : null

        const turnContext = this.deps.playbookService
          ? this.deps.playbookService.buildTurnContext({
              projectId: project.id,
              roleId: options?.roleId,
              explicitChapterIds: options?.chapterIds,
              userMessage: content
            })
          : null

        const promptSections: string[] = []
        if (resumePrefix) {
          promptSections.push(resumePrefix)
        }
        if (turnContext?.promptPrefix) {
          promptSections.push(turnContext.promptPrefix)
        }
        const promptForAgent =
          promptSections.length > 0
            ? `${promptSections.join('\n\n---\n\n')}\n\n---\n\nUser request:\n${content}`
            : content

        const now = new Date().toISOString()
        const userPart: UserMessagePart = {
          id: randomUUID(),
          sessionId: runtime.record.id,
          seq: runtime.nextSeq++,
          kind: 'user_message',
          text: content,
          ...(turnContext?.roleId ? { roleId: turnContext.roleId } : {}),
          ...(turnContext?.roleLabel ? { roleLabel: turnContext.roleLabel } : {}),
          ...(turnContext && turnContext.appliedChapters.length > 0
            ? {
                playbookChapters: turnContext.appliedChapters.map(
                  (chapter) => chapter.title
                )
              }
            : {}),
          createdAt: now,
          updatedAt: now
        }
        this.appendPart(runtime, userPart, true)

        if (runtime.record.title === 'New chat') {
          const title = deriveChatTitle(content)
          runtime.record.title = title
          this.deps.repository.updateTitle(runtime.record.id, title, now)
        } else {
          this.deps.repository.touchSession(runtime.record.id, now)
        }
        runtime.record.updatedAt = now
        runtime.running = true
        runtime.cancelRequested = false
        runtime.error = null
        runtime.state = 'running'
        this.emitSession(runtime)

        void client
          .prompt(acpSessionId, promptForAgent)
          .then(
            (result) => this.handlePromptFinished(runtime, result),
            (error: unknown) => this.handlePromptError(runtime, error)
          )
          .catch((error: unknown) => {
            this.deps.logger.error('Chat prompt handler failed', error, {
              sessionId: runtime.record.id
            })
          })
      } catch (error) {
        if (runtime.currentTurn) {
          const turn = runtime.currentTurn
          runtime.currentTurn = null
          await this.changeTracker.discardBaseline(turn.baseline)
          this.activeSnapshotTurns.delete(turn.turnId)
        }
        if (runtime.running) {
          runtime.running = false
          runtime.cancelRequested = false
          if (!runtime.closed) {
            runtime.state = runtime.client?.isConnected ? 'ready' : 'error'
            this.emitSession(runtime)
          }
        } else if (hydratedFromDetached && this.runtimes.get(sessionId) === runtime) {
          this.runtimes.delete(sessionId)
          this.emit({ type: 'session_updated', session: this.detachedSummary(runtime.record) })
        }
        throw error
      } finally {
        runtime.busy = false
      }
    })
  }

  async cancelTurn(sessionId: string): Promise<void> {
    this.assertNotShuttingDown()
    const runtime = this.runtimes.get(sessionId)
    if (!runtime || runtime.closed || !runtime.running) {
      return
    }
    if (runtime.cancelRequested) {
      // A second cancel request stops waiting for a graceful cancel and
      // force-closes the stuck connection.
      this.escalateCancel(runtime)
      return
    }

    runtime.cancelRequested = true
    runtime.state = 'cancelling'
    this.emitSession(runtime)
    this.settleAllPendingPermissions(runtime)
    this.scheduleCancelEscalation(runtime)

    const client = runtime.client
    const acpSessionId = runtime.acpSessionId
    if (client && acpSessionId) {
      try {
        await client.cancel(acpSessionId)
      } catch (error) {
        this.deps.logger.warn('Failed to send ACP cancel notification', {
          sessionId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    } else if (!client) {
      this.escalateCancel(runtime)
      return
    }

    if (runtime.running && runtime.cancelRequested) {
      this.settleRunningTools(runtime, 'cancelled')
    }
  }

  respondPermission(permissionId: string, optionId: string | null): void {
    this.assertNotShuttingDown()
    const pending = this.pendingPermissions.get(permissionId)
    if (!pending) {
      throw new Error('This permission request is no longer active.')
    }

    if (optionId === null) {
      this.settlePermission(pending, null)
      return
    }

    if (typeof optionId !== 'string' || !pending.options.some((option) => option.optionId === optionId)) {
      throw new Error('Unknown permission option.')
    }

    this.settlePermission(pending, optionId)
  }

  async decideChanges(
    sessionId: string,
    turnId: string,
    action: 'accept' | 'revert',
    paths: string[] | null = null
  ): Promise<ChangesPart> {
    this.assertNotShuttingDown()
    if (action !== 'accept' && action !== 'revert') {
      throw new Error('Unknown change action.')
    }
    if (
      paths !== null &&
      (!Array.isArray(paths) || paths.some((filePath) => typeof filePath !== 'string'))
    ) {
      throw new Error('Change paths must be a list of file paths.')
    }

    return this.withSessionLock(sessionId, async () => {
      this.assertNotShuttingDown()
      const record = this.deps.repository.findSession(sessionId)
      if (!record) {
        throw new Error('Chat session not found.')
      }

      const runtime = this.runtimes.get(sessionId)
      if (
        runtime &&
        (runtime.running || runtime.busy || runtime.state === 'cancelling')
      ) {
        throw new Error('Wait for the current turn to finish before accepting or reverting changes.')
      }

      const parts = runtime ? runtime.parts : this.deps.repository.listParts(sessionId)
      const part = parts.find(
        (candidate): candidate is ChangesPart =>
          candidate.kind === 'changes' && candidate.turnId === turnId
      )
      if (!part) {
        throw new Error('Change set not found.')
      }

      const pendingFiles = part.files.filter((file) => file.decision === 'pending')
      let targets: ChangeFileEntry[]

      if (paths === null) {
        targets = pendingFiles
      } else {
        const uniquePaths = [...new Set(paths)]
        targets = uniquePaths.map((filePath) => {
          const entry = part.files.find((file) => file.path === filePath)
          if (!entry) {
            throw new Error(`File is not part of this change set: ${filePath}`)
          }
          if (entry.decision !== 'pending') {
            throw new Error(`Change for "${filePath}" is already ${entry.decision}.`)
          }
          return entry
        })
      }

      if (targets.length === 0) {
        return structuredClone(part)
      }

      if (action === 'revert') {
        if (!part.snapshotDir) {
          throw new Error(
            'The baseline for this turn is no longer available, so it cannot be reverted.'
          )
        }
        const project = this.deps.projectService.findById(record.projectId)
        if (!project) {
          throw new Error('Project not found.')
        }
        if (!project.exists) {
          throw new Error(`Project folder not found: ${project.path}`)
        }
        await this.changeTracker.revertFiles(part.snapshotDir, project.path, targets)
        for (const file of targets) {
          file.decision = 'reverted'
        }
      } else {
        for (const file of targets) {
          file.decision = 'accepted'
        }
      }

      part.updatedAt = new Date().toISOString()
      const hasPending = part.files.some((file) => file.decision === 'pending')
      if (!hasPending && part.snapshotDir) {
        const snapshotDir = part.snapshotDir
        const hasQaImages = Boolean(
          part.qaReport?.beforeScreenshotPath || part.qaReport?.afterScreenshotPath
        )
        if (hasQaImages) {
          await this.changeTracker.removeBeforeBaseline(snapshotDir)
        } else {
          await this.changeTracker.removeSnapshotDir(snapshotDir)
          this.activeSnapshotTurns.delete(part.turnId)
        }
        part.snapshotDir = null
      }

      this.deps.repository.upsertPart(part)
      this.emit({ type: 'part_updated', sessionId, part: structuredClone(part) })
      return structuredClone(part)
    })
  }

  async runQaPlaytest(input: RunQaPlaytestRequest): Promise<ChangesPart> {
    this.assertNotShuttingDown()
    if (!this.qaRunner) {
      throw new Error('Roblox Studio service is unavailable for QA playtests.')
    }
    const record = this.deps.repository.findSession(input.sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }
    const runtime = this.runtimes.get(input.sessionId)
    const parts = runtime ? runtime.parts : this.deps.repository.listParts(input.sessionId)
    const part = parts.find(
      (candidate): candidate is ChangesPart =>
        candidate.kind === 'changes' && candidate.turnId === input.turnId
    )
    if (!part) {
      throw new Error('Change set not found.')
    }

    const report = await this.qaRunner.runPlaytest({
      projectId: record.projectId,
      sessionId: input.sessionId,
      turnId: input.turnId,
      studioId: input.studioId,
      durationMs: input.durationMs,
      captureBefore: input.captureBefore
    })

    return this.withSessionLock(input.sessionId, async () => {
      const activeRuntime = this.runtimes.get(input.sessionId)
      const targetParts = activeRuntime
        ? activeRuntime.parts
        : this.deps.repository.listParts(input.sessionId)
      const target = targetParts.find(
        (candidate): candidate is ChangesPart =>
          candidate.kind === 'changes' && candidate.turnId === input.turnId
      )
      if (!target) {
        throw new Error('Change set was removed before the QA report could be saved.')
      }
      target.qaReport = report
      target.updatedAt = new Date().toISOString()
      if (report.beforeScreenshotPath || report.afterScreenshotPath) {
        this.activeSnapshotTurns.add(target.turnId)
      }
      this.deps.repository.upsertPart(target)
      this.emit({
        type: 'part_updated',
        sessionId: input.sessionId,
        part: structuredClone(target)
      })
      return structuredClone(target)
    })
  }

  cancelQaPlaytest(sessionId: string, turnId: string): void {
    this.qaRunner?.cancel(sessionId, turnId)
  }

  async attachQaSnapshot(input: AttachQaSnapshotRequest): Promise<ChangesPart> {
    this.assertNotShuttingDown()
    if (!this.qaRunner) {
      throw new Error('Roblox Studio service is unavailable for QA snapshots.')
    }
    const record = this.deps.repository.findSession(input.sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }
    const report = await this.qaRunner.captureSnapshot({
      projectId: record.projectId,
      turnId: input.turnId,
      studioId: input.studioId
    })

    return this.withSessionLock(input.sessionId, async () => {
      const activeRuntime = this.runtimes.get(input.sessionId)
      const targetParts = activeRuntime
        ? activeRuntime.parts
        : this.deps.repository.listParts(input.sessionId)
      const target = targetParts.find(
        (candidate): candidate is ChangesPart =>
          candidate.kind === 'changes' && candidate.turnId === input.turnId
      )
      if (!target) {
        throw new Error('Change set not found.')
      }
      target.qaReport = report
      target.updatedAt = new Date().toISOString()
      if (report.afterScreenshotPath) {
        this.activeSnapshotTurns.add(target.turnId)
      }
      this.deps.repository.upsertPart(target)
      this.emit({
        type: 'part_updated',
        sessionId: input.sessionId,
        part: structuredClone(target)
      })
      return structuredClone(target)
    })
  }

  async readQaImage(imagePath: string): Promise<string> {
    return this.changeTracker.readQaImageDataUrl(imagePath)
  }

  async requestChanges(input: RequestChangesInput): Promise<RequestChangesResult> {
    this.assertNotShuttingDown()
    const feedback = typeof input.feedback === 'string' ? input.feedback.trim() : ''
    if (!feedback) {
      throw new Error('Enter a change request note first.')
    }
    if (feedback.length > 8_000) {
      throw new Error('Change request note is too long.')
    }

    const record = this.deps.repository.findSession(input.sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }
    const runtime = this.runtimes.get(input.sessionId)
    const parts = runtime ? runtime.parts : this.deps.repository.listParts(input.sessionId)
    const part = parts.find(
      (candidate): candidate is ChangesPart =>
        candidate.kind === 'changes' && candidate.turnId === input.turnId
    )
    if (!part) {
      throw new Error('Change set not found.')
    }

    const fileLines = part.files.map((file) => `- ${file.path} (${file.status})`)
    const sections = [
      'Please revise the changes from the previous review turn:',
      feedback,
      '',
      'Changed files:',
      ...fileLines
    ]
    if (input.includeConsole !== false && part.qaReport?.consoleExcerpt) {
      sections.push(
        '',
        `QA Playtest status: ${part.qaReport.status} (${part.qaReport.consoleErrorCount} error(s), ${part.qaReport.consoleWarningCount} warning(s))`,
        'Studio console output:',
        '```',
        part.qaReport.consoleExcerpt,
        '```'
      )
    }
    const prompt = sections.join('\n')

    if (!runtime || runtime.closed) {
      return {
        dispatched: false,
        sessionId: input.sessionId,
        prompt,
        reason: 'This session is from a previous run. The feedback prompt was copied to Chat.'
      }
    }
    if (
      runtime.running ||
      runtime.busy ||
      runtime.state === 'starting' ||
      runtime.state === 'cancelling'
    ) {
      return {
        dispatched: false,
        sessionId: input.sessionId,
        prompt,
        reason: 'The session is currently busy. The feedback prompt was copied to Chat.'
      }
    }

    await this.sendMessage(input.sessionId, prompt)
    return {
      dispatched: true,
      sessionId: input.sessionId,
      prompt,
      reason: null
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    this.assertNotShuttingDown()
    await this.withSessionLock(sessionId, async () => {
      const runtime = this.runtimes.get(sessionId)
      if (!runtime) {
        return
      }

      this.clearCancelEscalation(runtime)
      await this.disposeRuntime(runtime)
      await this.finalizeTurn(runtime)
      this.runtimes.delete(sessionId)
      this.emit({ type: 'session_updated', session: this.detachedSummary(runtime.record) })
    })
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.assertNotShuttingDown()
    await this.withSessionLock(sessionId, async () => {
      const runtime = this.runtimes.get(sessionId)
      const record = this.deps.repository.findSession(sessionId)
      if (!record && !runtime) {
        throw new Error('Chat session not found.')
      }

      if (runtime) {
        this.clearCancelEscalation(runtime)
        await this.disposeRuntime(runtime)
        if (runtime.finalizePromise) {
          await runtime.finalizePromise.catch(() => undefined)
        }
        if (runtime.currentTurn) {
          const turn = runtime.currentTurn
          runtime.currentTurn = null
          await this.changeTracker.discardBaseline(turn.baseline)
          this.activeSnapshotTurns.delete(turn.turnId)
        }
        this.runtimes.delete(sessionId)
      }

      await this.cleanupSnapshotsForParts(this.deps.repository.listParts(sessionId))
      this.deps.repository.deleteSession(sessionId)
      this.emit({ type: 'session_removed', sessionId })
    })
  }

  async closeProjectSessions(projectId: string): Promise<void> {
    this.assertNotShuttingDown()
    const matching = [...this.runtimes.values()].filter(
      (runtime) => runtime.record.projectId === projectId
    )
    for (const runtime of matching) {
      await this.withSessionLock(runtime.record.id, async () => {
        this.clearCancelEscalation(runtime)
        await this.disposeRuntime(runtime)
        if (runtime.finalizePromise) {
          await runtime.finalizePromise.catch(() => undefined)
        }
        if (runtime.currentTurn) {
          const turn = runtime.currentTurn
          runtime.currentTurn = null
          await this.changeTracker.discardBaseline(turn.baseline)
          this.activeSnapshotTurns.delete(turn.turnId)
        }
        this.runtimes.delete(runtime.record.id)
        this.emit({ type: 'session_removed', sessionId: runtime.record.id })
      })
    }

    for (const record of this.deps.repository.listSessions(projectId)) {
      await this.cleanupSnapshotsForParts(this.deps.repository.listParts(record.id))
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    const active = [...this.runtimes.values()]
    this.runtimes.clear()
    await Promise.all(
      active.map(async (runtime) => {
        this.clearCancelEscalation(runtime)
        try {
          await this.withTimeout(
            (async () => {
              await this.disposeRuntime(runtime)
              await this.finalizeTurn(runtime).catch((error: unknown) => {
                this.deps.logger.warn('Failed to finalize turn changes during shutdown', {
                  sessionId: runtime.record.id,
                  error: error instanceof Error ? error.message : String(error)
                })
              })
            })(),
            this.shutdownTimeoutMs,
            'Timed out closing chat agent process.'
          )
        } catch (error) {
          this.deps.logger.warn('Chat runtime shutdown did not finish cleanly', {
            sessionId: runtime.record.id,
            error: error instanceof Error ? error.message : String(error)
          })
          await this.deps.supervisor
            .terminate(`chat-${runtime.record.id}`)
            .catch(() => undefined)
        }
      })
    )
    this.pendingPermissions.clear()
  }

  private createRuntime(record: StoredChatSession, parts: TimelinePart[]): RuntimeSession {
    const maxSeq = parts.reduce((max, part) => Math.max(max, part.seq), 0)
    const nextSeqFromDatabase = this.deps.repository.getNextSeq(record.id)
    return {
      record: { ...record },
      parts,
      nextSeq: Math.max(maxSeq + 1, nextSeqFromDatabase),
      state: 'ready',
      client: null,
      acpSessionId: null,
      pendingPermissions: new Set(),
      running: false,
      cancelRequested: false,
      closed: false,
      error: null,
      dirtyParts: new Set(),
      flushTimer: null,
      toolParts: new Map(),
      busy: false,
      currentTurn: null,
      finalizePromise: null,
      cancelTimer: null,
      closingClient: null,
      usage: null,
      configOptions: [],
      planPart: null
    }
  }

  private summaryFromRuntime(runtime: RuntimeSession): ChatSessionSummary {
    const record = runtime.record
    return {
      id: record.id,
      projectId: record.projectId,
      title: record.title,
      agentId: record.agentId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      state: runtime.state,
      error: runtime.error,
      pinned: record.pinned,
      hasMessages: runtime.parts.length > 0,
      permissionMode: isChatPermissionMode(record.permissionMode)
        ? record.permissionMode
        : 'ask',
      modelId: record.modelId ?? null,
      effort: record.effort ?? null,
      usage: runtime.usage ? structuredClone(runtime.usage) : null,
      configOptions: structuredClone(runtime.configOptions)
    }
  }

  private detachedSummary(record: StoredChatSession): ChatSessionSummary {
    return {
      id: record.id,
      projectId: record.projectId,
      title: record.title,
      agentId: record.agentId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      state: 'detached',
      error: null,
      pinned: record.pinned,
      hasMessages: Boolean(record.hasMessages),
      permissionMode: isChatPermissionMode(record.permissionMode)
        ? record.permissionMode
        : 'ask',
      modelId: record.modelId ?? null,
      effort: record.effort ?? null,
      usage: null,
      configOptions: []
    }
  }

  private detailFromRuntime(runtime: RuntimeSession): ChatSessionDetail {
    return {
      ...this.summaryFromRuntime(runtime),
      parts: runtime.parts.map((part) => structuredClone(part))
    }
  }

  private emit(event: ChatEvent): void {
    try {
      this.deps.emitEvent(structuredClone(event))
    } catch (error) {
      this.deps.logger.warn('Failed to emit chat event', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private emitSession(runtime: RuntimeSession): void {
    this.emit({ type: 'session_updated', session: this.summaryFromRuntime(runtime) })
  }

  private persistPart(part: TimelinePart): void {
    try {
      this.deps.repository.upsertPart(part)
    } catch (error) {
      this.deps.logger.error('Failed to persist timeline part', error, {
        sessionId: part.sessionId,
        partId: part.id
      })
    }
  }

  private appendPart(runtime: RuntimeSession, part: TimelinePart, persistNow: boolean): void {
    runtime.parts.push(part)
    if (persistNow) {
      this.persistPart(part)
    } else {
      this.markPartDirty(runtime, part.id)
    }
    this.emit({ type: 'part_created', sessionId: runtime.record.id, part: structuredClone(part) })
  }

  private markPartDirty(runtime: RuntimeSession, partId: string): void {
    runtime.dirtyParts.add(partId)
    if (runtime.flushTimer) {
      return
    }
    runtime.flushTimer = setTimeout(() => {
      runtime.flushTimer = null
      this.flushRuntime(runtime)
    }, this.flushDelayMs)
    runtime.flushTimer.unref?.()
  }

  private flushRuntime(runtime: RuntimeSession): void {
    if (runtime.flushTimer) {
      clearTimeout(runtime.flushTimer)
      runtime.flushTimer = null
    }
    if (runtime.dirtyParts.size === 0) {
      return
    }
    const dirty = [...runtime.dirtyParts]
    runtime.dirtyParts.clear()
    const parts: TimelinePart[] = []
    for (const partId of dirty) {
      const part = runtime.parts.find((candidate) => candidate.id === partId)
      if (part) {
        parts.push(part)
      }
    }
    if (parts.length === 0) {
      return
    }
    try {
      this.deps.repository.upsertPartsBatch(parts)
    } catch (error) {
      for (const part of parts) {
        runtime.dirtyParts.add(part.id)
      }
      this.deps.logger.error('Failed to flush chat timeline parts', error, {
        sessionId: runtime.record.id,
        partCount: parts.length
      })
    }
  }

  private buildResumeContextPrefix(parts: readonly TimelinePart[]): string | null {
    const entries: string[] = []
    for (const part of parts) {
      if (part.kind === 'user_message') {
        const text = part.text.trim()
        if (text) entries.push(`User: ${text}`)
      } else if (part.kind === 'agent_message') {
        const text = part.text.trim()
        if (text) entries.push(`Assistant: ${text}`)
      }
    }
    if (entries.length === 0) {
      return null
    }
    const maxMessages = 12
    const maxChars = 8_000
    const recent = entries.slice(-maxMessages)
    const selected: string[] = []
    let totalChars = 0
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const entry = recent[index]
      if (selected.length > 0 && totalChars + entry.length > maxChars) {
        break
      }
      const trimmed =
        entry.length > maxChars ? `${entry.slice(0, maxChars - 1)}…` : entry
      selected.unshift(trimmed)
      totalChars += trimmed.length
    }
    if (selected.length === 0) {
      return null
    }
    return [
      '[Previous conversation history — continuing this session after reconnect]',
      ...selected,
      '[End of previous conversation history. Respond naturally to the new user request below.]'
    ].join('\n\n')
  }

  private async ensureConnected(
    runtime: RuntimeSession,
    projectPath: string,
    options: { resumeSessionId?: string | null } = {}
  ): Promise<{ resumedNative: boolean }> {
    if (runtime.client?.isConnected && runtime.acpSessionId) {
      return { resumedNative: true }
    }

    if (runtime.client) {
      const stale = runtime.client
      runtime.client = null
      runtime.acpSessionId = null
      try {
        await stale.close()
      } catch {
        // Ignore cleanup errors for a stale connection.
      }
      if (runtime.closed || this.shuttingDown) {
        throw new Error('This chat was closed while connecting to the agent.')
      }
    }

    const agentId = resolveAgentId(runtime.record)
    const provider = this.deps.agents.getProvider(agentId)
    const detection = await this.deps.agents.detect(
      agentId,
      this.deps.settingsService.getAgentOverridePath(agentId)
    )
    if (runtime.closed || this.shuttingDown) {
      throw new Error('This chat was closed while connecting to the agent.')
    }
    if (detection.status !== 'ready' || !detection.commandPath) {
      throw new Error(detection.message ?? `${provider.name} is not available.`)
    }

    // Clear any lingering wrapper process (for example a Windows .cmd host
    // that outlived its agent child) before reusing the per-session process id.
    await this.deps.supervisor.terminate(`chat-${runtime.record.id}`).catch(() => undefined)
    if (runtime.closed || this.shuttingDown) {
      throw new Error('This chat was closed while connecting to the agent.')
    }

    runtime.state = 'starting'
    runtime.error = null
    this.emitSession(runtime)

    let client: AcpClient | DirectApiClient
    if (agentId === AGENT_IDS.directApi) {
      const auth = this.deps.getDirectApiAuth?.()
      if (!auth?.apiKey) {
        throw new Error(
          'Built-in API Agent is not configured. Add an API key in Agent & Settings.'
        )
      }
      client = new DirectApiClient({
        processId: `chat-${runtime.record.id}`,
        provider: auth.provider,
        apiKey: auth.apiKey,
        baseUrl: auth.baseUrl || undefined,
        defaultModel: runtime.record.modelId || auth.customModel || undefined,
        cwd: projectPath,
        supervisor: this.deps.supervisor,
        logger: this.deps.logger,
        allowTools: true,
        onPermissionRequest: (request, signal) =>
          this.handlePermissionRequest(runtime, request, signal),
        onSessionUpdate: (notification) =>
          this.handleSessionUpdate(runtime, notification),
        onClosed: (reason) => this.handleAgentClosed(runtime, reason)
      })
    } else {
      client = new AcpClient({
        processId: `chat-${runtime.record.id}`,
        commandPath: detection.commandPath,
        args: provider.args,
        cwd: projectPath,
        supervisor: this.deps.supervisor,
        logger: this.deps.logger,
        appVersion: this.deps.appVersion,
        onPermissionRequest: (request, signal) => this.handlePermissionRequest(runtime, request, signal),
        onSessionUpdate: (notification) => this.handleSessionUpdate(runtime, notification),
        onStderr: (line) => {
          this.deps.logger.debug('Agent stderr', { sessionId: runtime.record.id, line })
        },
        onClosed: (reason) => this.handleAgentClosed(runtime, reason)
      })
    }
    runtime.client = client

    const assertStillActive = (): void => {
      if (runtime.closed || this.shuttingDown) {
        throw new Error('This chat was closed while connecting to the agent.')
      }
    }

    try {
      const initialize = await client.initialize({ timeoutMs: 20_000 })
      assertStillActive()
      const authMethodId = pickAutoAuthenticateMethod(provider, initialize.authMethods)
      if (authMethodId) {
        await client.authenticate(authMethodId, { timeoutMs: 20_000 })
        assertStillActive()
      }

      const mcpBundle = this.deps.mcpService
        ? await this.deps.mcpService.resolveForAgent(initialize.agentCapabilities)
        : { servers: [], activeNames: [], skipped: [] }
      assertStillActive()
      if (mcpBundle.activeNames.length > 0 || mcpBundle.skipped.length > 0) {
        this.deps.logger.info('Resolved shared MCP servers for ACP session', {
          sessionId: runtime.record.id,
          agentId,
          active: mcpBundle.activeNames,
          skipped: mcpBundle.skipped.map((entry) => ({
            name: entry.name,
            required: entry.required,
            reason: entry.reason
          }))
        })
      }

      const resumeSessionId = options.resumeSessionId ?? null
      let sessionId: string | null = null
      let resumedNative = false
      let initialConfigOptions: ChatConfigOptionView[] | null = null
      if (resumeSessionId) {
        const capabilities = initialize.agentCapabilities
        const sessionCapabilities = capabilities?.sessionCapabilities as
          | { resume?: unknown }
          | null
          | undefined
        if (capabilities?.loadSession) {
          try {
            const loaded = await client.loadSession(
              resumeSessionId,
              projectPath,
              mcpBundle.servers,
              {
                timeoutMs: SESSION_RESTORE_TIMEOUT_MS
              }
            )
            assertStillActive()
            initialConfigOptions = mapConfigOptions(loaded.configOptions)
            sessionId = resumeSessionId
            resumedNative = true
          } catch (error) {
            assertStillActive()
            this.deps.logger.warn('Could not load ACP session; trying another option', {
              sessionId: runtime.record.id,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        if (!sessionId && sessionCapabilities?.resume) {
          try {
            const resumed = await client.resumeSession(
              resumeSessionId,
              projectPath,
              mcpBundle.servers,
              {
                timeoutMs: SESSION_RESTORE_TIMEOUT_MS
              }
            )
            assertStillActive()
            initialConfigOptions = mapConfigOptions(resumed.configOptions)
            sessionId = resumeSessionId
            resumedNative = true
          } catch (error) {
            assertStillActive()
            this.deps.logger.warn('Could not resume ACP session; starting a fresh session', {
              sessionId: runtime.record.id,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
        assertStillActive()
      }

      if (!sessionId) {
        const session = await client.createSession(
          projectPath,
          mcpBundle.servers,
          { timeoutMs: 20_000 }
        )
        assertStillActive()
        initialConfigOptions = mapConfigOptions(session.configOptions)
        sessionId = session.sessionId
      }

      runtime.acpSessionId = sessionId
      runtime.record.acpSessionId = sessionId
      this.deps.repository.updateAcpSessionId(runtime.record.id, sessionId)
      if (initialConfigOptions !== null) {
        runtime.configOptions = initialConfigOptions
      }
      if (runtime.record.modelId && runtime.configOptions.length > 0) {
        const updatedOpts = await applyDesiredModelToAcpSession(
          client,
          sessionId,
          runtime.configOptions,
          runtime.record.modelId,
          this.deps.logger
        )
        assertStillActive()
        if (updatedOpts) {
          runtime.configOptions = mapConfigOptions(updatedOpts)
        }
      }
      if (runtime.record.effort && runtime.configOptions.length > 0) {
        const updatedEffortOpts = await applyDesiredEffortToAcpSession(
          client,
          sessionId,
          runtime.configOptions,
          runtime.record.effort,
          this.deps.logger
        )
        assertStillActive()
        if (updatedEffortOpts) {
          runtime.configOptions = mapConfigOptions(updatedEffortOpts)
        }
      }
      runtime.state = 'ready'
      if (!runtime.closed && !this.shuttingDown) {
        this.emitSession(runtime)
      }
      return { resumedNative }
    } catch (error) {
      runtime.client = null
      runtime.acpSessionId = null
      try {
        await client.close()
      } catch {
        // Ignore cleanup errors for a failed connection.
      }
      if (!runtime.closed && !this.shuttingDown) {
        runtime.state = 'ready'
        runtime.error = null
        this.emitSession(runtime)
      }
      if (runtime.closed || this.shuttingDown) {
        throw new Error('This chat was closed while connecting to the agent.')
      }
      const raw = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Could not start a chat with ${provider.name}: ${redactText(raw)} Check the launcher path in Agent & Settings.`
      )
    }
  }

  private async handlePromptFinished(runtime: RuntimeSession, result: PromptResponse): Promise<void> {
    this.clearCancelEscalation(runtime)
    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    this.settleAllPendingPermissions(runtime)
    this.settleRunningTools(
      runtime,
      result.stopReason === 'cancelled' ? 'cancelled' : 'failed'
    )
    this.flushRuntime(runtime)
    await this.finalizeTurn(runtime)

    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    runtime.running = false
    runtime.cancelRequested = false
    runtime.error = null
    runtime.state = 'ready'
    const now = new Date().toISOString()
    runtime.record.updatedAt = now
    this.deps.repository.touchSession(runtime.record.id, now)
    this.emitSession(runtime)
    this.notify({
      title: 'Turn finished',
      body: `"${runtime.record.title}" is ready.`
    })
    this.deps.logger.info('Chat turn finished', {
      sessionId: runtime.record.id,
      stopReason: result.stopReason
    })
  }

  private async handlePromptError(runtime: RuntimeSession, error: unknown): Promise<void> {
    this.clearCancelEscalation(runtime)
    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    const wasCancelled = runtime.cancelRequested
    this.settleAllPendingPermissions(runtime)
    const provider = this.deps.agents.getProvider(resolveAgentId(runtime.record))
    const info = describeAgentError(error, provider.name)
    this.settleRunningTools(runtime, wasCancelled ? 'cancelled' : 'failed')
    this.flushRuntime(runtime)
    await this.finalizeTurn(runtime)

    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    runtime.running = false
    runtime.cancelRequested = false

    if (wasCancelled) {
      if (runtime.closingClient) {
        await runtime.closingClient.catch(() => undefined)
        if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
          return
        }
      }
      if (!runtime.client?.isConnected) {
        runtime.client = null
        runtime.acpSessionId = null
      }
      runtime.error = null
      runtime.state = 'ready'
      const now = new Date().toISOString()
      runtime.record.updatedAt = now
      this.deps.repository.touchSession(runtime.record.id, now)
      this.emitSession(runtime)
      this.notify({
        title: 'Turn cancelled',
        body: `"${runtime.record.title}" was cancelled.`
      })
      this.deps.logger.info('Chat turn cancelled', { sessionId: runtime.record.id })
      return
    }

    runtime.error = info.message
    runtime.state = runtime.client?.isConnected ? 'ready' : 'error'

    const now = new Date().toISOString()
    const errorPart: ErrorPart = {
      id: randomUUID(),
      sessionId: runtime.record.id,
      seq: runtime.nextSeq++,
      kind: 'error',
      message: info.message,
      hint: info.hint,
      createdAt: now,
      updatedAt: now
    }
    this.appendPart(runtime, errorPart, true)

    runtime.record.updatedAt = now
    this.deps.repository.touchSession(runtime.record.id, now)
    this.emitSession(runtime)
    this.notify({
      title: 'Agent error',
      body: `"${runtime.record.title}" failed: ${info.message}`
    })
    this.deps.logger.warn('Chat turn failed', {
      sessionId: runtime.record.id,
      error: info.message
    })
  }

  private handleAgentClosed(runtime: RuntimeSession, reason: string): void {
    if (runtime.closed || runtime.state === 'starting') {
      return
    }
    if (this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    this.clearCancelEscalation(runtime)
    const safeReason = redactText(reason)
    this.settleAllPendingPermissions(runtime)
    runtime.client = null
    runtime.acpSessionId = null
    runtime.error = safeReason

    if (runtime.running) {
      // The prompt promise will reject because its connection closed; let
      // handlePromptError add the error part.
      return
    }

    this.flushRuntime(runtime)
    runtime.state = 'error'
    const now = new Date().toISOString()
    const errorPart: ErrorPart = {
      id: randomUUID(),
      sessionId: runtime.record.id,
      seq: runtime.nextSeq++,
      kind: 'error',
      message: safeReason,
      hint: 'The agent process stopped unexpectedly. Start a new chat to continue.',
      createdAt: now,
      updatedAt: now
    }
    this.appendPart(runtime, errorPart, true)
    runtime.record.updatedAt = now
    this.deps.repository.touchSession(runtime.record.id, now)
    this.emitSession(runtime)
    this.deps.logger.warn('Agent process disconnected', {
      sessionId: runtime.record.id,
      reason: safeReason
    })
  }

  private finalizeTurn(runtime: RuntimeSession): Promise<void> {
    if (runtime.finalizePromise) {
      return runtime.finalizePromise
    }
    const turn = runtime.currentTurn
    if (!turn) {
      return Promise.resolve()
    }
    runtime.currentTurn = null

    const promise: Promise<void> = this.commitTurnChanges(runtime, turn)
      .catch((error: unknown) => {
        this.deps.logger.error('Failed to commit turn changes', error, {
          sessionId: runtime.record.id
        })
      })
      .finally(() => {
        if (runtime.finalizePromise === promise) {
          runtime.finalizePromise = null
        }
      })

    runtime.finalizePromise = promise
    return promise
  }

  private async commitTurnChanges(
    runtime: RuntimeSession,
    turn: { turnId: string; baseline: BaselineSnapshot }
  ): Promise<void> {
    let changes: FinalizedTurnChanges | null
    try {
      changes = await this.changeTracker.finalizeTurn(turn.baseline)
    } catch (error) {
      await this.changeTracker.discardBaseline(turn.baseline)
      this.activeSnapshotTurns.delete(turn.turnId)
      const now = new Date().toISOString()
      const message = `Could not track file changes for this turn: ${redactText(
        error instanceof Error ? error.message : String(error)
      )}`
      const errorPart: ErrorPart = {
        id: randomUUID(),
        sessionId: runtime.record.id,
        seq: runtime.nextSeq++,
        kind: 'error',
        message,
        hint: 'Review your project files manually before continuing; automatic revert is unavailable for this turn.',
        createdAt: now,
        updatedAt: now
      }
      this.appendPart(runtime, errorPart, true)
      return
    }

    if (!changes) {
      await this.changeTracker.discardBaseline(turn.baseline)
      this.activeSnapshotTurns.delete(turn.turnId)
      return
    }

    const now = new Date().toISOString()
    const part: ChangesPart = {
      id: randomUUID(),
      sessionId: runtime.record.id,
      seq: runtime.nextSeq++,
      kind: 'changes',
      turnId: turn.turnId,
      snapshotDir: turn.baseline.snapshotDir,
      files: changes.files.map((file) => ({ ...file, diff: redactText(file.diff) })),
      createdAt: now,
      updatedAt: now
    }
    this.appendPart(runtime, part, true)
  }

  private async cleanupSnapshotsForParts(parts: TimelinePart[]): Promise<void> {
    for (const part of parts) {
      if (part.kind === 'changes') {
        const dir =
          part.snapshotDir ??
          (part.qaReport?.beforeScreenshotPath || part.qaReport?.afterScreenshotPath
            ? this.changeTracker.resolveSnapshotDir(part.turnId)
            : null)
        if (dir) {
          await this.changeTracker.removeSnapshotDir(dir)
        }
        this.activeSnapshotTurns.delete(part.turnId)
      }
    }
  }

  private handleSessionUpdate(runtime: RuntimeSession, notification: SessionNotification): void {
    if (runtime.closed) {
      return
    }
    if (
      runtime.acpSessionId !== null &&
      notification.sessionId !== runtime.acpSessionId
    ) {
      return
    }

    const update = notification.update
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        this.handleTextChunk(runtime, 'agent_message', update.content)
        break
      case 'agent_thought_chunk':
        this.handleTextChunk(runtime, 'thinking', update.content)
        break
      case 'tool_call':
      case 'tool_call_update':
        this.applyToolUpdate(runtime, update as ToolCallUpdate)
        break
      case 'plan':
        this.applyPlanUpdate(
          runtime,
          (update as unknown as { entries?: unknown }).entries
        )
        break
      case 'usage_update':
        this.applyUsageUpdate(runtime, update as unknown as Record<string, unknown>)
        break
      case 'config_option_update':
        this.applyConfigOptionUpdate(
          runtime,
          (update as unknown as { configOptions?: unknown }).configOptions
        )
        break
      default:
        break
    }
  }

  private applyPlanUpdate(runtime: RuntimeSession, rawEntries: unknown): void {
    const entries: PlanEntryView[] = []
    if (Array.isArray(rawEntries)) {
      for (const entry of rawEntries) {
        if (!entry || typeof entry !== 'object') continue
        const record = entry as Record<string, unknown>
        if (typeof record.content !== 'string') continue
        entries.push({
          content: record.content,
          priority: typeof record.priority === 'string' ? record.priority : null,
          status: typeof record.status === 'string' ? record.status : 'pending'
        })
      }
    }

    const now = new Date().toISOString()
    if (runtime.planPart) {
      runtime.planPart.entries = entries
      runtime.planPart.updatedAt = now
      this.markPartDirty(runtime, runtime.planPart.id)
      this.emit({
        type: 'part_updated',
        sessionId: runtime.record.id,
        part: structuredClone(runtime.planPart)
      })
      return
    }

    const part: PlanPart = {
      id: randomUUID(),
      sessionId: runtime.record.id,
      seq: runtime.nextSeq++,
      kind: 'plan',
      entries,
      createdAt: now,
      updatedAt: now
    }
    runtime.planPart = part
    this.appendPart(runtime, part, true)
  }

  private applyUsageUpdate(
    runtime: RuntimeSession,
    update: Record<string, unknown>
  ): void {
    const previous = runtime.usage
    const meta =
      update._meta && typeof update._meta === 'object'
        ? (update._meta as Record<string, unknown>)
        : {}
    const pickNumber = (...values: unknown[]): number | null => {
      for (const value of values) {
        const parsed = toFiniteNumberOrNull(value)
        if (parsed !== null) {
          return parsed
        }
      }
      return null
    }
    runtime.usage = {
      inputTokens:
        pickNumber(
          update.inputTokens,
          update.input_tokens,
          meta.inputTokens,
          meta.input_tokens
        ) ??
        previous?.inputTokens ??
        null,
      outputTokens:
        pickNumber(
          update.outputTokens,
          update.output_tokens,
          meta.outputTokens,
          meta.output_tokens
        ) ??
        previous?.outputTokens ??
        null,
      totalTokens:
        pickNumber(
          update.totalTokens,
          update.total_tokens,
          meta.totalTokens,
          meta.total_tokens
        ) ??
        previous?.totalTokens ??
        null,
      contextUsed:
        pickNumber(
          update.used,
          update.contextUsed,
          update.context_used,
          meta.contextUsed,
          meta.context_used
        ) ??
        previous?.contextUsed ??
        null,
      contextSize:
        pickNumber(
          update.size,
          update.contextSize,
          update.context_size,
          meta.contextSize,
          meta.context_size
        ) ??
        previous?.contextSize ??
        null
    }
    this.emitSession(runtime)
  }

  private applyConfigOptionUpdate(runtime: RuntimeSession, rawOptions: unknown): void {
    if (!Array.isArray(rawOptions)) {
      return
    }
    runtime.configOptions = mapConfigOptions(
      rawOptions as SessionConfigOption[]
    )
    this.emitSession(runtime)
  }

  private handleTextChunk(
    runtime: RuntimeSession,
    kind: 'agent_message' | 'thinking',
    content: unknown
  ): void {
    const delta = extractTextContent(content)
    if (!delta) {
      return
    }

    const now = new Date().toISOString()
    const lastPart = runtime.parts[runtime.parts.length - 1]
    if (lastPart && lastPart.kind === kind) {
      const textPart = lastPart as AgentMessagePart | ThinkingPart
      textPart.text += delta
      textPart.updatedAt = now
      this.markPartDirty(runtime, textPart.id)
      this.emit({
        type: 'part_delta',
        sessionId: runtime.record.id,
        partId: textPart.id,
        delta
      })
      return
    }

    const part: AgentMessagePart | ThinkingPart = {
      id: randomUUID(),
      sessionId: runtime.record.id,
      seq: runtime.nextSeq++,
      kind,
      text: delta,
      createdAt: now,
      updatedAt: now
    }
    this.appendPart(runtime, part, false)
  }

  private applyToolUpdate(runtime: RuntimeSession, update: ToolCallUpdate): void {
    let part = runtime.toolParts.get(update.toolCallId)
    const now = new Date().toISOString()

    if (!part) {
      part = {
        id: randomUUID(),
        sessionId: runtime.record.id,
        seq: runtime.nextSeq++,
        kind: 'tool_call',
        toolCallId: update.toolCallId,
        title: update.title ?? 'Tool call',
        toolName: update.name ?? null,
        toolKind: update.kind ?? null,
        status: update.status ?? 'pending',
        rawInputPreview: previewValue(update.rawInput),
        rawOutputPreview: previewValue(update.rawOutput),
        contentText: extractToolContentText(update.content),
        locations: extractToolLocations(update.locations),
        createdAt: now,
        updatedAt: now
      }
      runtime.toolParts.set(update.toolCallId, part)
      this.appendPart(runtime, part, true)
      return
    }

    if (update.title) {
      part.title = update.title
    }
    if (update.name !== undefined && update.name !== null) {
      part.toolName = update.name
    }
    if (update.kind !== undefined && update.kind !== null) {
      part.toolKind = update.kind
    }
    if (update.status !== undefined && update.status !== null) {
      part.status = update.status
    }
    const nextRawInput =
      update.rawInput !== undefined ? previewValue(update.rawInput) : null
    if (nextRawInput) {
      part.rawInputPreview = nextRawInput
    }
    const nextRawOutput =
      update.rawOutput !== undefined ? previewValue(update.rawOutput) : null
    if (nextRawOutput) {
      part.rawOutputPreview = nextRawOutput
    }
    const nextContent =
      update.content !== undefined && update.content !== null
        ? extractToolContentText(update.content)
        : null
    if (nextContent) {
      part.contentText = nextContent
    }
    if (update.locations !== undefined && update.locations !== null) {
      const nextLocations = extractToolLocations(update.locations)
      if (nextLocations.length > 0) {
        part.locations = nextLocations
      }
    }
    part.updatedAt = now
    this.markPartDirty(runtime, part.id)
    this.emit({
      type: 'part_updated',
      sessionId: runtime.record.id,
      part: structuredClone(part)
    })
  }

  private handlePermissionRequest(
    runtime: RuntimeSession,
    request: RequestPermissionRequest,
    signal: AbortSignal
  ): Promise<RequestPermissionResponse> {
    return new Promise<RequestPermissionResponse>((resolve) => {
      if (
        runtime.closed ||
        this.shuttingDown ||
        runtime.cancelRequested ||
        !runtime.running ||
        (runtime.acpSessionId !== null && request.sessionId !== runtime.acpSessionId) ||
        signal.aborted
      ) {
        resolve({ outcome: { outcome: 'cancelled' } })
        return
      }

      const permissionId = randomUUID()
      const toolUpdate = request.toolCall
      const relatedTool = runtime.toolParts.get(toolUpdate.toolCallId)
      const title = toolUpdate.title || relatedTool?.title || 'Agent needs permission'
      const options: PermissionOptionView[] = request.options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind
      }))
      const now = new Date().toISOString()
      const rawInputPreview =
        toolUpdate.rawInput !== undefined
          ? previewValue(toolUpdate.rawInput)
          : relatedTool?.rawInputPreview ?? null

      const part: PermissionPart = {
        id: randomUUID(),
        sessionId: runtime.record.id,
        seq: runtime.nextSeq++,
        kind: 'permission',
        permissionId,
        toolCallId: toolUpdate.toolCallId,
        title,
        options,
        status: 'pending',
        decision: null,
        selectedOptionId: null,
        selectedOptionName: null,
        rawInputPreview,
        resolvedAt: null,
        createdAt: now,
        updatedAt: now
      }

      const mode: ChatPermissionMode = isChatPermissionMode(
        runtime.record.permissionMode
      )
        ? runtime.record.permissionMode
        : 'ask'
      const autoOption = shouldAutoApprovePermission(mode, toolUpdate, relatedTool)
        ? pickAutoAllowOption(options)
        : null

      if (autoOption) {
        part.status = 'resolved'
        part.decision = 'allow'
        part.selectedOptionId = autoOption.optionId
        part.selectedOptionName = `${autoOption.name} (auto)`
        part.resolvedAt = now
        this.appendPart(runtime, part, true)
        const syntheticPending: PendingPermission = {
          permissionId,
          runtime,
          part,
          options,
          resolve,
          cleanup: () => undefined
        }
        this.recordPermissionAudit(syntheticPending, autoOption, now)
        resolve({ outcome: { outcome: 'selected', optionId: autoOption.optionId } })
        return
      }

      runtime.pendingPermissions.add(permissionId)
      this.appendPart(runtime, part, true)
      this.notify({
        title: 'Permission required',
        body: `${runtime.record.title}: ${title}`
      })

      const onAbort = (): void => {
        const current = this.pendingPermissions.get(permissionId)
        if (current) {
          this.settlePermission(current, null)
        }
      }

      const pending: PendingPermission = {
        permissionId,
        runtime,
        part,
        options,
        resolve,
        cleanup: () => {
          signal.removeEventListener('abort', onAbort)
        }
      }
      this.pendingPermissions.set(permissionId, pending)

      if (signal.aborted) {
        queueMicrotask(onAbort)
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  private settlePermission(pending: PendingPermission, optionId: string | null): void {
    if (!this.pendingPermissions.delete(pending.permissionId)) {
      return
    }
    pending.cleanup()

    const { part, runtime } = pending
    const selected = optionId
      ? pending.options.find((option) => option.optionId === optionId) ?? null
      : null
    const now = new Date().toISOString()
    let response: RequestPermissionResponse

    if (selected) {
      const isAllow = selected.kind === 'allow_once' || selected.kind === 'allow_always'
      part.status = 'resolved'
      part.decision = isAllow ? 'allow' : 'reject'
      part.selectedOptionId = selected.optionId
      part.selectedOptionName = selected.name
      part.resolvedAt = now
      part.updatedAt = now
      response = { outcome: { outcome: 'selected', optionId: selected.optionId } }
    } else {
      part.status = 'cancelled'
      part.decision = 'cancelled'
      part.resolvedAt = now
      part.updatedAt = now
      response = { outcome: { outcome: 'cancelled' } }
    }

    runtime.pendingPermissions.delete(pending.permissionId)
    this.persistPart(part)
    this.recordPermissionAudit(pending, selected, now)
    this.emit({
      type: 'part_updated',
      sessionId: runtime.record.id,
      part: structuredClone(part)
    })
    pending.resolve(response)
  }

  private recordPermissionAudit(
    pending: PendingPermission,
    selected: PermissionOptionView | null,
    createdAt: string
  ): void {
    const { part, runtime } = pending
    let decision: PermissionAuditDecision
    let scope: PermissionAuditScope
    if (selected) {
      decision = part.decision === 'allow' ? 'allow' : 'reject'
      scope = KNOWN_PERMISSION_SCOPES.has(selected.kind)
        ? (selected.kind as PermissionAuditScope)
        : decision === 'allow'
          ? 'allow_once'
          : 'reject'
    } else {
      decision = 'cancelled'
      scope = 'cancelled'
    }

    const entry: PermissionAuditEntry = {
      id: randomUUID(),
      projectId: runtime.record.projectId,
      sessionId: runtime.record.id,
      permissionId: part.permissionId,
      toolCallId: part.toolCallId,
      title: part.title,
      decision,
      scope,
      selectedOptionId: selected ? selected.optionId : null,
      selectedOptionName: selected ? selected.name : null,
      createdAt
    }

    try {
      this.deps.repository.insertPermissionAudit(entry)
    } catch (error) {
      this.deps.logger.warn('Failed to record permission decision audit', {
        sessionId: runtime.record.id,
        permissionId: part.permissionId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private notify(notification: { title: string; body: string }): void {
    const callback = this.deps.onNotify
    if (!callback) {
      return
    }
    try {
      if (!this.deps.settingsService.getSettings().desktopNotifications) {
        return
      }
      callback({
        title: redactText(notification.title).slice(0, 120),
        body: redactText(notification.body).slice(0, 300)
      })
    } catch (error) {
      this.deps.logger.warn('Failed to send desktop notification', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private settleAllPendingPermissions(runtime: RuntimeSession): void {
    const pending = [...this.pendingPermissions.values()].filter(
      (entry) => entry.runtime === runtime
    )
    for (const entry of pending) {
      this.settlePermission(entry, null)
    }
  }

  private assertNotShuttingDown(): void {
    if (this.shuttingDown) {
      throw new Error('Roblue is shutting down.')
    }
  }

  private async withSessionLock<T>(
    sessionId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.catch(() => undefined).then(() => gate)
    this.sessionLocks.set(sessionId, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (this.sessionLocks.get(sessionId) === tail) {
        this.sessionLocks.delete(sessionId)
      }
    }
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      timer.unref?.()
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error: unknown) => {
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  private clearCancelEscalation(runtime: RuntimeSession): void {
    if (runtime.cancelTimer) {
      clearTimeout(runtime.cancelTimer)
      runtime.cancelTimer = null
    }
  }

  private scheduleCancelEscalation(runtime: RuntimeSession): void {
    this.clearCancelEscalation(runtime)
    runtime.cancelTimer = setTimeout(() => {
      runtime.cancelTimer = null
      this.escalateCancel(runtime)
    }, this.cancelGraceMs)
    runtime.cancelTimer.unref?.()
  }

  private escalateCancel(runtime: RuntimeSession): void {
    this.clearCancelEscalation(runtime)
    if (runtime.closed || !runtime.running) {
      return
    }

    this.deps.logger.warn('Agent did not finish cancelling; closing the stuck connection', {
      sessionId: runtime.record.id
    })
    this.settleAllPendingPermissions(runtime)
    this.settleRunningTools(runtime, 'cancelled')

    const client = runtime.client
    runtime.client = null
    runtime.acpSessionId = null
    if (client) {
      const closePromise = client.close().catch((error: unknown) => {
        this.deps.logger.warn('Failed to close stuck agent client', {
          sessionId: runtime.record.id,
          error: error instanceof Error ? error.message : String(error)
        })
      })
      runtime.closingClient = closePromise
      void closePromise.finally(() => {
        if (runtime.closingClient === closePromise) {
          runtime.closingClient = null
        }
      })
    } else {
      void this.handlePromptError(runtime, new Error('Agent cancellation timed out.')).catch(
        (error: unknown) => {
          this.deps.logger.error('Failed to finish cancelled turn', error, {
            sessionId: runtime.record.id
          })
        }
      )
    }
  }

  private settleRunningTools(
    runtime: RuntimeSession,
    terminalStatus: 'cancelled' | 'failed'
  ): void {
    const now = new Date().toISOString()
    for (const part of runtime.toolParts.values()) {
      if (part.status !== 'pending' && part.status !== 'in_progress') {
        continue
      }
      part.status = terminalStatus
      part.updatedAt = now
      this.markPartDirty(runtime, part.id)
      this.emit({
        type: 'part_updated',
        sessionId: runtime.record.id,
        part: structuredClone(part)
      })
    }
  }

  async restartSession(sessionId: string): Promise<ChatSessionDetail> {
    this.assertNotShuttingDown()
    return this.withSessionLock(sessionId, async () => {
      this.assertNotShuttingDown()
      let runtime = this.runtimes.get(sessionId)
      let createdFromDetached = false
      if (!runtime) {
        const record = this.deps.repository.findSession(sessionId)
        if (!record) {
          throw new Error('Chat session not found.')
        }
        runtime = this.createRuntime(record, this.deps.repository.listParts(sessionId))
        this.runtimes.set(sessionId, runtime)
        createdFromDetached = true
      }

      if (runtime.closed) {
        throw new Error('This chat is closed. Start a new chat to continue.')
      }
      if (
        runtime.running ||
        runtime.busy ||
        runtime.state === 'starting' ||
        runtime.state === 'cancelling'
      ) {
        throw new Error('The agent is already working on this chat.')
      }

      const project = this.deps.projectService.findById(runtime.record.projectId)
      if (!project) {
        throw new Error('Project not found.')
      }
      if (!project.exists) {
        throw new Error(`Project folder not found: ${project.path}`)
      }

      const previousAcpSessionId = runtime.acpSessionId ?? runtime.record.acpSessionId
      this.clearCancelEscalation(runtime)
      const staleClient = runtime.client
      runtime.client = null
      runtime.acpSessionId = null
      runtime.error = null
      if (staleClient) {
        try {
          await staleClient.close()
        } catch {
          // Ignore cleanup errors for a dead client.
        }
      }
      if (runtime.closingClient) {
        await runtime.closingClient.catch(() => undefined)
      }

      try {
        await this.ensureConnected(runtime, project.path, {
          resumeSessionId: previousAcpSessionId ?? null
        })
        return this.detailFromRuntime(runtime)
      } catch (error) {
        if (createdFromDetached) {
          this.runtimes.delete(sessionId)
          this.emit({ type: 'session_updated', session: this.detachedSummary(runtime.record) })
        } else if (!runtime.closed) {
          runtime.state = 'error'
          runtime.error = redactText(error instanceof Error ? error.message : String(error))
          this.emitSession(runtime)
        }
        throw error
      }
    })
  }

  private async disposeRuntime(runtime: RuntimeSession): Promise<void> {
    if (runtime.closed) {
      return
    }
    this.clearCancelEscalation(runtime)
    runtime.closed = true
    runtime.running = false
    runtime.cancelRequested = false

    this.settleRunningTools(runtime, 'cancelled')
    this.settleAllPendingPermissions(runtime)
    this.flushRuntime(runtime)

    const client = runtime.client
    runtime.client = null
    runtime.acpSessionId = null

    if (client) {
      try {
        await client.close()
      } catch (error) {
        this.deps.logger.warn('Failed to close chat agent process', {
          sessionId: runtime.record.id,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    if (runtime.closingClient) {
      await runtime.closingClient.catch(() => undefined)
      runtime.closingClient = null
    }

    runtime.state = 'detached'
  }
}
