import { randomUUID } from 'node:crypto'
import type {
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
  ToolCallUpdate
} from '@agentclientprotocol/sdk'
import {
  AGENT_IDS,
  isAgentId,
  type AgentId,
  type AgentMessagePart,
  type ChangeFileEntry,
  type ChatEvent,
  type ChangesPart,
  type ChatSessionDetail,
  type ChatSessionState,
  type ChatSessionSummary,
  type ErrorPart,
  type PermissionOptionView,
  type PermissionPart,
  type ThinkingPart,
  type TimelinePart,
  type ToolCallPart,
  type UserMessagePart
} from '@shared/contracts'
import type { ChatRepository, StoredChatSession } from '../database/chatRepository'
import type { ProjectService } from '../projects/projectService'
import type { SettingsService } from '../settings/settingsService'
import type { AgentService } from '../agents/agentService'
import { pickAutoAuthenticateMethod } from '../agents/agentService'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { Logger } from '../logging/logger'
import { redactText } from '../logging/logger'
import { AcpClient } from '../acp/acpClient'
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
  supervisor: ProcessSupervisor
  logger: Logger
  emitEvent: (event: ChatEvent) => void
  appVersion?: string
  flushDelayMs?: number
  snapshotRoot: string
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
  client: AcpClient | null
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
}

const DEFAULT_FLUSH_DELAY_MS = 200
const MAX_MESSAGE_LENGTH = 100_000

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
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n… (truncated)` : text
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
      hint: `${agentName} rejected its model credentials. Check the agent's model or sign-in settings outside Placewright, then try again.`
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

export class ChatService {
  private readonly runtimes = new Map<string, RuntimeSession>()
  private readonly pendingPermissions = new Map<string, PendingPermission>()
  private readonly flushDelayMs: number
  private readonly changeTracker: ChangeTracker

  constructor(private readonly deps: ChatServiceDeps) {
    this.flushDelayMs = deps.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS
    this.changeTracker = new ChangeTracker(deps.snapshotRoot, deps.logger)
  }

  listSessions(projectId?: string): ChatSessionSummary[] {
    return this.deps.repository.listSessions(projectId).map((record) => {
      const runtime = this.runtimes.get(record.id)
      return runtime ? this.summaryFromRuntime(runtime) : this.detachedSummary(record)
    })
  }

  createSession(projectId: string): ChatSessionDetail {
    const project = this.deps.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const now = new Date().toISOString()
    const record: StoredChatSession = {
      id: randomUUID(),
      projectId,
      title: 'New chat',
      agentId: this.deps.settingsService.getActiveAgentId(),
      acpSessionId: null,
      createdAt: now,
      updatedAt: now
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

  async sendMessage(sessionId: string, text: string): Promise<void> {
    const content = typeof text === 'string' ? text.trim() : ''
    if (!content) {
      throw new Error('Message cannot be empty.')
    }
    if (content.length > MAX_MESSAGE_LENGTH) {
      throw new Error('Message is too long.')
    }

    const runtime = this.runtimes.get(sessionId)
    if (!runtime) {
      throw new Error('This chat is from a previous app session. Start a new chat to continue.')
    }
    if (runtime.closed) {
      throw new Error('This chat is closed. Start a new chat to continue.')
    }
    if (runtime.running || runtime.busy || runtime.state === 'starting') {
      throw new Error('The agent is already working on this chat.')
    }

    const project = this.deps.projectService.findById(runtime.record.projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    runtime.busy = true
    let baseline: BaselineSnapshot | null = null

    try {
      await this.ensureConnected(runtime, project.path)

      if (runtime.closed) {
        throw new Error('This chat was closed while connecting to the agent.')
      }

      const client = runtime.client
      const acpSessionId = runtime.acpSessionId
      if (!client || !acpSessionId || !client.isConnected) {
        throw new Error('The agent connection was not ready.')
      }

      const turnId = randomUUID()
      try {
        baseline = await this.changeTracker.captureBaseline(project.path, turnId)
      } catch (error) {
        throw new Error(
          `Could not capture a change baseline before sending: ${redactText(
            error instanceof Error ? error.message : String(error)
          )}`
        )
      }
      if (runtime.closed) {
        await this.changeTracker.discardBaseline(baseline)
        baseline = null
        throw new Error('This chat was closed while preparing the message.')
      }
      runtime.currentTurn = { turnId, baseline }
      baseline = null

      const now = new Date().toISOString()
      const userPart: UserMessagePart = {
        id: randomUUID(),
        sessionId: runtime.record.id,
        seq: runtime.nextSeq++,
        kind: 'user_message',
        text: content,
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
        .prompt(acpSessionId, content)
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
      }
      if (baseline) {
        await this.changeTracker.discardBaseline(baseline)
      }
      if (runtime.running) {
        runtime.running = false
        runtime.cancelRequested = false
        if (!runtime.closed) {
          runtime.state = runtime.client?.isConnected ? 'ready' : 'error'
          this.emitSession(runtime)
        }
      }
      throw error
    } finally {
      runtime.busy = false
    }
  }

  async cancelTurn(sessionId: string): Promise<void> {
    const runtime = this.runtimes.get(sessionId)
    if (!runtime || runtime.closed || !runtime.running) {
      return
    }
    if (runtime.cancelRequested) {
      return
    }

    runtime.cancelRequested = true
    runtime.state = 'cancelling'
    this.emitSession(runtime)
    this.settleAllPendingPermissions(runtime)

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
    }
  }

  respondPermission(permissionId: string, optionId: string | null): void {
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
    if (action !== 'accept' && action !== 'revert') {
      throw new Error('Unknown change action.')
    }
    if (
      paths !== null &&
      (!Array.isArray(paths) || paths.some((filePath) => typeof filePath !== 'string'))
    ) {
      throw new Error('Change paths must be a list of file paths.')
    }

    const record = this.deps.repository.findSession(sessionId)
    if (!record) {
      throw new Error('Chat session not found.')
    }

    const runtime = this.runtimes.get(sessionId)
    if (runtime && (runtime.running || runtime.busy)) {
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
      await this.changeTracker.removeSnapshotDir(snapshotDir)
      part.snapshotDir = null
    }

    this.deps.repository.upsertPart(part)
    this.emit({ type: 'part_updated', sessionId, part: structuredClone(part) })
    return structuredClone(part)
  }

  async closeSession(sessionId: string): Promise<void> {
    const runtime = this.runtimes.get(sessionId)
    if (!runtime) {
      return
    }

    await this.disposeRuntime(runtime)
    await this.finalizeTurn(runtime)
    this.runtimes.delete(sessionId)
    this.emit({ type: 'session_updated', session: this.detachedSummary(runtime.record) })
  }

  async deleteSession(sessionId: string): Promise<void> {
    const runtime = this.runtimes.get(sessionId)
    const record = this.deps.repository.findSession(sessionId)
    if (!record && !runtime) {
      throw new Error('Chat session not found.')
    }

    if (runtime) {
      await this.disposeRuntime(runtime)
      if (runtime.finalizePromise) {
        await runtime.finalizePromise.catch(() => undefined)
      }
      if (runtime.currentTurn) {
        const turn = runtime.currentTurn
        runtime.currentTurn = null
        await this.changeTracker.discardBaseline(turn.baseline)
      }
      this.runtimes.delete(sessionId)
    }

    await this.cleanupSnapshotsForParts(this.deps.repository.listParts(sessionId))
    this.deps.repository.deleteSession(sessionId)
    this.emit({ type: 'session_removed', sessionId })
  }

  async closeProjectSessions(projectId: string): Promise<void> {
    const matching = [...this.runtimes.values()].filter(
      (runtime) => runtime.record.projectId === projectId
    )
    for (const runtime of matching) {
      await this.disposeRuntime(runtime)
      if (runtime.finalizePromise) {
        await runtime.finalizePromise.catch(() => undefined)
      }
      if (runtime.currentTurn) {
        const turn = runtime.currentTurn
        runtime.currentTurn = null
        await this.changeTracker.discardBaseline(turn.baseline)
      }
      this.runtimes.delete(runtime.record.id)
      this.emit({ type: 'session_removed', sessionId: runtime.record.id })
    }

    for (const record of this.deps.repository.listSessions(projectId)) {
      await this.cleanupSnapshotsForParts(this.deps.repository.listParts(record.id))
    }
  }

  async shutdown(): Promise<void> {
    const active = [...this.runtimes.values()]
    this.runtimes.clear()
    for (const runtime of active) {
      await this.disposeRuntime(runtime)
      await this.finalizeTurn(runtime).catch((error: unknown) => {
        this.deps.logger.warn('Failed to finalize turn changes during shutdown', {
          sessionId: runtime.record.id,
          error: error instanceof Error ? error.message : String(error)
        })
      })
    }
    this.pendingPermissions.clear()
  }

  private createRuntime(record: StoredChatSession, parts: TimelinePart[]): RuntimeSession {
    const maxSeq = parts.reduce((max, part) => Math.max(max, part.seq), 0)
    return {
      record: { ...record },
      parts,
      nextSeq: maxSeq + 1,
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
      finalizePromise: null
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
      error: runtime.error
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
      error: null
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
      this.deps.logger.warn('Failed to persist timeline part', {
        sessionId: part.sessionId,
        error: error instanceof Error ? error.message : String(error)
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
    for (const partId of dirty) {
      const part = runtime.parts.find((candidate) => candidate.id === partId)
      if (part) {
        this.persistPart(part)
      }
    }
  }

  private async ensureConnected(runtime: RuntimeSession, projectPath: string): Promise<void> {
    if (runtime.client?.isConnected && runtime.acpSessionId) {
      return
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
    }

    const agentId = resolveAgentId(runtime.record)
    const provider = this.deps.agents.getProvider(agentId)
    const detection = await this.deps.agents.detect(
      agentId,
      this.deps.settingsService.getAgentOverridePath(agentId)
    )
    if (detection.status !== 'ready' || !detection.commandPath) {
      throw new Error(detection.message ?? `${provider.name} is not available.`)
    }

    runtime.state = 'starting'
    runtime.error = null
    this.emitSession(runtime)

    const client = new AcpClient({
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
    runtime.client = client

    try {
      const initialize = await client.initialize({ timeoutMs: 20_000 })
      const authMethodId = pickAutoAuthenticateMethod(provider, initialize.authMethods)
      if (authMethodId) {
        await client.authenticate(authMethodId, { timeoutMs: 20_000 })
      }
      const session = await client.createSession(projectPath, [], { timeoutMs: 20_000 })
      runtime.acpSessionId = session.sessionId
      runtime.record.acpSessionId = session.sessionId
      this.deps.repository.updateAcpSessionId(runtime.record.id, session.sessionId)
      runtime.state = 'ready'
    } catch (error) {
      runtime.client = null
      runtime.acpSessionId = null
      try {
        await client.close()
      } catch {
        // Ignore cleanup errors for a failed connection.
      }
      if (!runtime.closed) {
        runtime.state = 'ready'
        runtime.error = null
        this.emitSession(runtime)
      }
      const raw = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Could not start a chat with ${provider.name}: ${redactText(raw)} Check the launcher path in Agent & Settings.`
      )
    }
  }

  private async handlePromptFinished(runtime: RuntimeSession, result: PromptResponse): Promise<void> {
    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    this.settleAllPendingPermissions(runtime)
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
    this.deps.logger.info('Chat turn finished', {
      sessionId: runtime.record.id,
      stopReason: result.stopReason
    })
  }

  private async handlePromptError(runtime: RuntimeSession, error: unknown): Promise<void> {
    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    this.settleAllPendingPermissions(runtime)
    this.flushRuntime(runtime)

    const provider = this.deps.agents.getProvider(resolveAgentId(runtime.record))
    const info = describeAgentError(error, provider.name)
    await this.finalizeTurn(runtime)

    if (runtime.closed || this.runtimes.get(runtime.record.id) !== runtime) {
      return
    }

    runtime.running = false
    runtime.cancelRequested = false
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

    this.settleAllPendingPermissions(runtime)
    runtime.client = null
    runtime.acpSessionId = null
    runtime.error = reason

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
      message: reason,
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
      reason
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

    let promise: Promise<void>
    promise = this.commitTurnChanges(runtime, turn)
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
      files: changes.files,
      createdAt: now,
      updatedAt: now
    }
    this.appendPart(runtime, part, true)
  }

  private async cleanupSnapshotsForParts(parts: TimelinePart[]): Promise<void> {
    for (const part of parts) {
      if (part.kind === 'changes' && part.snapshotDir) {
        await this.changeTracker.removeSnapshotDir(part.snapshotDir)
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
      default:
        break
    }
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
    if (update.rawInput !== undefined) {
      part.rawInputPreview = previewValue(update.rawInput)
    }
    if (update.rawOutput !== undefined) {
      part.rawOutputPreview = previewValue(update.rawOutput)
    }
    if (update.content !== undefined && update.content !== null) {
      part.contentText = extractToolContentText(update.content)
    }
    if (update.locations !== undefined && update.locations !== null) {
      part.locations = extractToolLocations(update.locations)
    }
    part.updatedAt = now
    this.persistPart(part)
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
      if (runtime.closed) {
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

      runtime.pendingPermissions.add(permissionId)
      this.appendPart(runtime, part, true)

      let pending: PendingPermission
      const onAbort = (): void => {
        const current = this.pendingPermissions.get(permissionId)
        if (current) {
          this.settlePermission(current, null)
        }
      }

      pending = {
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
    this.emit({
      type: 'part_updated',
      sessionId: runtime.record.id,
      part: structuredClone(part)
    })
    pending.resolve(response)
  }

  private settleAllPendingPermissions(runtime: RuntimeSession): void {
    const pending = [...this.pendingPermissions.values()].filter(
      (entry) => entry.runtime === runtime
    )
    for (const entry of pending) {
      this.settlePermission(entry, null)
    }
  }

  private async disposeRuntime(runtime: RuntimeSession): Promise<void> {
    if (runtime.closed) {
      return
    }
    runtime.closed = true
    runtime.running = false
    runtime.cancelRequested = false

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

    runtime.state = 'detached'
  }
}
