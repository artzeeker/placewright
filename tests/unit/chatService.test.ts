import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS } from '@shared/contracts'
import type {
  ChangeFileEntry,
  ChangesPart,
  ChatEvent,
  ChatSessionDetail,
  PermissionPart,
  TimelinePart
} from '@shared/contracts'
import { AppDatabase } from '../../src/main/database/database'
import { ChatRepository } from '../../src/main/database/chatRepository'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { ProjectService } from '../../src/main/projects/projectService'
import { SettingsService } from '../../src/main/settings/settingsService'
import { DeepSeekHarnessDetector } from '../../src/main/agents/deepseekHarnessDetector'
import { AgentService, type AgentDetectorLike } from '../../src/main/agents/agentService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { Logger } from '../../src/main/logging/logger'
import { ChatService } from '../../src/main/chat/chatService'

const mockScript = fileURLToPath(new URL('../fixtures/mock-acp-agent.mjs', import.meta.url))

async function waitFor(check: () => boolean, description: string, timeoutMs = 5000): Promise<void> {
  const startedAt = Date.now()
  while (!check()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for: ${description}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

describe('ChatService', () => {
  let tempRoot: string
  let database: AppDatabase
  let repository: ChatRepository
  let projectService: ProjectService
  let settingsService: SettingsService
  let supervisor: ProcessSupervisor
  let events: ChatEvent[]
  let chatService: ChatService
  let launcher: string
  let agents: AgentService
  let projectId: string
  let projectDir: string
  let snapshotRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-chat-test-'))
    projectDir = path.join(tempRoot, 'project')
    snapshotRoot = path.join(tempRoot, 'change-snapshots')
    mkdirSync(projectDir, { recursive: true })

    if (process.platform === 'win32') {
      launcher = path.join(tempRoot, 'mock-acp.cmd')
      writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
    } else {
      launcher = path.join(tempRoot, 'mock-acp.sh')
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`)
      chmodSync(launcher, 0o755)
    }

    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    repository = new ChatRepository(database.connection)
    projectService = new ProjectService(new ProjectRepository(database.connection))
    settingsService = new SettingsService(new SettingsRepository(database.connection))
    supervisor = new ProcessSupervisor()
    events = []
    agents = new AgentService({
      detectors: {
        [AGENT_IDS.deepseekHarness]: new DeepSeekHarnessDetector({
          versionProbe: async () => '1.2.3'
        }),
        [AGENT_IDS.omp]: {
          detect: async () => ({
            id: AGENT_IDS.omp,
            name: 'omp',
            status: 'not-found',
            source: 'none',
            commandPath: null,
            version: null,
            message: 'omp was not found. Install omp or set a custom launcher path.',
            checkedAt: new Date().toISOString()
          })
        }
      }
    })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, launcher)
    projectId = projectService.register(projectDir).id

    chatService = createChatService()
  })

  function createChatService(
    serviceEvents: ChatEvent[] = events,
    serviceAgents: AgentService = agents,
    options: { cancelGraceMs?: number; shutdownTimeoutMs?: number } = {}
  ): ChatService {
    return new ChatService({
      repository,
      projectService,
      settingsService,
      agents: serviceAgents,
      supervisor,
      logger: new Logger(),
      appVersion: '0.1.0',
      emitEvent: (event) => {
        serviceEvents.push(event)
      },
      flushDelayMs: 10,
      ...options,
      snapshotRoot
    })
  }

  function writeCustomAgent(
    name: string,
    options: {
      advertiseResume?: boolean
      advertiseLoad?: boolean
      logPath?: string
    } = {}
  ): string {
    const scriptPath = path.join(tempRoot, `${name}.mjs`)
    const logPath = options.logPath ?? path.join(tempRoot, `${name}.log`)
    const source = `
import fs from 'node:fs'
import path from 'node:path'

const advertiseResume = ${JSON.stringify(Boolean(options.advertiseResume))}
const advertiseLoad = ${JSON.stringify(Boolean(options.advertiseLoad))}
const logPath = ${JSON.stringify(logPath)}
let sessionCount = 0
let nextRequestId = 1000
const pendingRequests = new Map()
let buffer = ''

function log(entry) {
  fs.appendFileSync(logPath, entry + '\\n')
}
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result })
}
function sendError(id, message) {
  send({ jsonrpc: '2.0', id, error: { code: -32603, message } })
}
function sendUpdate(sessionId, update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
}

async function handlePrompt(message) {
  const { sessionId, prompt } = message.params
  const text = prompt?.[0]?.text ?? ''
  log('prompt:' + text)
  if (text === 'simple') {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Done.' }
    })
    sendResult(message.id, { stopReason: 'end_turn' })
    return
  }
  if (text === 'stuck-tool-end') {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-open',
      title: 'Long tool',
      status: 'in_progress',
      rawInput: { command: 'sleep' }
    })
    sendResult(message.id, { stopReason: 'end_turn' })
    return
  }
  if (text === 'slow-stuck') {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-stuck',
      title: 'Stuck tool',
      status: 'in_progress',
      rawInput: { command: 'sleep' }
    })
    return
  }
  if (text === 'hang-with-tool') {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-closing',
      title: 'Closing tool',
      status: 'in_progress',
      rawInput: { command: 'long' }
    })
    return
  }
  if (text === 'crash') {
    process.exit(1)
  }
  if (text === 'error-secret') {
    sendError(message.id, 'failure Bearer super-secret-token')
    return
  }
  if (text === 'wrong-session-permission') {
    const requestId = nextRequestId++
    const answer = new Promise((resolve) => pendingRequests.set(requestId, resolve))
    send({
      jsonrpc: '2.0',
      id: requestId,
      method: 'session/request_permission',
      params: {
        sessionId: 'other-session',
        toolCall: {
          toolCallId: 'tool-x',
          title: 'Other session tool',
          rawInput: { token: 'Bearer wrong-secret-token' }
        },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }]
      }
    })
    const result = await Promise.race([
      answer,
      new Promise((resolve) => setTimeout(() => resolve(null), 400))
    ])
    log('wrong-session-response:' + JSON.stringify(result))
    sendResult(message.id, { stopReason: 'end_turn' })
    return
  }
  if (text === 'secret-tool-permission') {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-secret',
      title: 'Secret tool',
      name: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { token: 'Bearer input-secret-token' },
      rawOutput: { note: 'sk-abcdefghijklmnop' },
      content: [
        { type: 'content', content: { type: 'text', text: 'Bearer content-secret-token' } }
      ]
    })
    const requestId = nextRequestId++
    const answer = new Promise((resolve) => pendingRequests.set(requestId, resolve))
    send({
      jsonrpc: '2.0',
      id: requestId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          toolCallId: 'tool-secret',
          title: 'Secret tool',
          rawInput: { token: 'Bearer permission-secret-token' }
        },
        options: [
          { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
        ]
      }
    })
    await answer
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-secret',
      status: 'completed',
      rawOutput: { result: 'Bearer output-secret-token' },
      content: [
        { type: 'content', content: { type: 'text', text: 'Bearer final-secret-token' } }
      ]
    })
    sendResult(message.id, { stopReason: 'end_turn' })
    return
  }
  if (text === 'edit-secret') {
    fs.writeFileSync(
      path.join(process.cwd(), 'secret.txt'),
      'TOKEN = "Bearer diff-secret-token"\\n'
    )
    sendResult(message.id, { stopReason: 'end_turn' })
    return
  }
  sendUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Ok.' }
  })
  sendResult(message.id, { stopReason: 'end_turn' })
}

function handleMessage(message) {
  if (message.method === 'initialize') {
    log('initialize')
    const agentCapabilities = {}
    if (advertiseLoad) {
      agentCapabilities.loadSession = true
    }
    if (advertiseResume) {
      agentCapabilities.sessionCapabilities = { resume: {} }
    }
    sendResult(message.id, {
      protocolVersion: 1,
      agentInfo: { name: 'Custom Agent', version: '9.9.9' },
      agentCapabilities,
      authMethods: []
    })
    return
  }
  if (message.method === 'session/new') {
    sessionCount += 1
    const sessionId = 'fresh-session-' + process.pid + '-' + sessionCount
    log('session/new:' + sessionId)
    sendResult(message.id, { sessionId })
    return
  }
  if (message.method === 'session/resume') {
    log('session/resume:' + message.params.sessionId)
    sendResult(message.id, {})
    return
  }
  if (message.method === 'session/load') {
    log('session/load:' + message.params.sessionId)
    sendResult(message.id, {})
    return
  }
  if (message.method === 'session/prompt') {
    void handlePrompt(message)
    return
  }
  if (message.method === 'session/cancel') {
    log('session/cancel')
    return
  }
  if (message.id !== undefined && pendingRequests.has(message.id)) {
    const resolve = pendingRequests.get(message.id)
    pendingRequests.delete(message.id)
    resolve(message)
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    handleMessage(message)
  }
})
`
    writeFileSync(scriptPath, source)
    if (process.platform === 'win32') {
      const customLauncher = path.join(tempRoot, `${name}.cmd`)
      writeFileSync(
        customLauncher,
        `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
      )
      return customLauncher
    }
    const customLauncher = path.join(tempRoot, `${name}.sh`)
    writeFileSync(
      customLauncher,
      `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`
    )
    chmodSync(customLauncher, 0o755)
    return customLauncher
  }

  afterEach(async () => {
    await chatService.shutdown()
    await supervisor.terminateAll()
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function createSession(): ChatSessionDetail {
    return chatService.createSession(projectId)
  }

  function partByKind<K extends TimelinePart['kind']>(
    detail: ChatSessionDetail,
    kind: K
  ): Extract<TimelinePart, { kind: K }> | undefined {
    return detail.parts.find((part) => part.kind === kind) as
      | Extract<TimelinePart, { kind: K }>
      | undefined
  }

  function seedChangeFiles(): void {
    mkdirSync(path.join(projectDir, 'src'), { recursive: true })
    writeFileSync(
      path.join(projectDir, 'src', 'init.luau'),
      'local version = 1\nprint(version)\n'
    )
    writeFileSync(
      path.join(projectDir, 'local-edit.luau'),
      '-- user local edit\nlocal value = 10\n'
    )
    writeFileSync(path.join(projectDir, 'obsolete.luau'), '-- remove me\n')
  }

  function readProjectFile(relativePath: string): string {
    return readFileSync(path.join(projectDir, ...relativePath.split('/')), 'utf8')
  }

  function projectFileExists(relativePath: string): boolean {
    return existsSync(path.join(projectDir, ...relativePath.split('/')))
  }

  function changeFile(part: ChangesPart, relativePath: string): ChangeFileEntry {
    const entry = part.files.find((file) => file.path === relativePath)
    if (!entry) {
      throw new Error(`Missing change file ${relativePath}`)
    }
    return entry
  }

  async function waitForChangesPart(sessionId: string): Promise<ChangesPart> {
    await waitFor(() => {
      const detail = chatService.getSession(sessionId)
      return detail.state === 'ready' && detail.parts.some((part) => part.kind === 'changes')
    }, 'changes part')
    return chatService.getSession(sessionId).parts.find(
      (part) => part.kind === 'changes'
    ) as ChangesPart
  }

  async function waitForPendingPermission(sessionId: string): Promise<PermissionPart> {
    await waitFor(() => {
      const permission = partByKind(chatService.getSession(sessionId), 'permission') as
        | PermissionPart
        | undefined
      return permission?.status === 'pending'
    }, 'pending permission request')
    return partByKind(chatService.getSession(sessionId), 'permission') as PermissionPart
  }

  async function waitForAllowedTurn(sessionId: string): Promise<void> {
    await waitFor(() => {
      const detail = chatService.getSession(sessionId)
      return (
        detail.state === 'ready' &&
        detail.parts.some(
          (part) => part.kind === 'agent_message' && part.text.includes('Allowed!')
        )
      )
    }, 'allowed turn completion')
  }

  it('creates sessions bound to a project with a ready state', () => {
    const session = createSession()

    expect(session.projectId).toBe(projectId)
    expect(session.title).toBe('New chat')
    expect(session.state).toBe('ready')
    expect(session.parts).toEqual([])
    expect(chatService.listSessions(projectId).map((item) => item.id)).toEqual([session.id])

    expect(() => chatService.createSession('missing-project')).toThrow(/project not found/i)
  })

  it('returns detached history for persisted sessions after a restart', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'hello')
    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'allow')
    await waitForAllowedTurn(session.id)

    const restarted = createChatService([])
    const detail = restarted.getSession(session.id)

    expect(detail.state).toBe('detached')
    expect(detail.title).toBe('hello')
    expect(detail.parts.some((part) => part.kind === 'user_message')).toBe(true)
    expect(
      detail.parts.some((part) => part.kind === 'agent_message' && part.text.includes('Allowed!'))
    ).toBe(true)
    expect(restarted.listSessions(projectId)[0].state).toBe('detached')
  })

  it('streams a full chat turn and persists tool and permission parts', async () => {
    const session = createSession()

    await chatService.sendMessage(session.id, 'hello agent')
    expect(chatService.getSession(session.id).state).toBe('running')

    const pending = await waitForPendingPermission(session.id)
    expect(partByKind(chatService.getSession(session.id), 'tool_call')?.status).toBe('pending')
    chatService.respondPermission(pending.permissionId, 'allow')

    await waitForAllowedTurn(session.id)

    const detail = chatService.getSession(session.id)
    expect(detail.title).toBe('hello agent')

    const userPart = partByKind(detail, 'user_message')
    expect(userPart?.text).toBe('hello agent')

    const thinkingPart = partByKind(detail, 'thinking')
    expect(thinkingPart?.text).toContain('Checking the request.')

    const toolPart = partByKind(detail, 'tool_call')
    expect(toolPart).toMatchObject({
      toolCallId: 'tool-1',
      title: 'Run test command',
      toolKind: 'execute',
      status: 'completed',
      contentText: 'hello from tool'
    })
    expect(toolPart?.rawInputPreview).toContain('echo hello')
    expect(toolPart?.rawOutputPreview).toContain('hello')

    const permissionPart = partByKind(detail, 'permission') as PermissionPart | undefined
    expect(permissionPart).toMatchObject({
      status: 'resolved',
      decision: 'allow',
      selectedOptionId: 'allow',
      selectedOptionName: 'Allow once',
      toolCallId: 'tool-1'
    })

    const agentTexts = detail.parts
      .filter((part) => part.kind === 'agent_message')
      .map((part) => (part.kind === 'agent_message' ? part.text : ''))
    expect(agentTexts.join('|')).toContain('Reading...')
    expect(agentTexts.join('|')).toContain('Allowed!')

    expect(events.some((event) => event.type === 'part_delta')).toBe(true)
    expect(events.some((event) => event.type === 'session_updated' && event.session.state === 'running')).toBe(true)

    const persisted = repository.listParts(session.id)
    expect(
      persisted.some((part) => part.kind === 'agent_message' && part.text.includes('Allowed!'))
    ).toBe(true)
    expect(
      persisted.find((part) => part.kind === 'permission') as PermissionPart | undefined
    ).toMatchObject({ decision: 'allow', status: 'resolved' })
  })

  it('lets the user reject a permission request', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'run command')

    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'reject')

    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.state === 'ready' && detail.parts.some(
        (part) => part.kind === 'agent_message' && part.text.includes('Rejected.')
      )
    }, 'rejected turn completion')

    const detail = chatService.getSession(session.id)
    const permission = partByKind(detail, 'permission') as PermissionPart
    expect(permission).toMatchObject({
      status: 'resolved',
      decision: 'reject',
      selectedOptionId: 'reject',
      selectedOptionName: 'Reject'
    })
    const tool = partByKind(detail, 'tool_call')
    expect(tool?.status).toBe('failed')
    expect(tool?.rawOutputPreview).toContain('Permission denied')
  })

  it('rejects unknown or stale permission decisions', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'run command')

    const pending = await waitForPendingPermission(session.id)
    expect(() => chatService.respondPermission(pending.permissionId, 'not-an-option')).toThrow(
      /unknown permission option/i
    )
    expect(() => chatService.respondPermission('missing-permission', 'allow')).toThrow(
      /no longer active/i
    )
  })

  it('cancels an in-flight turn and keeps the chat usable', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'slow task')

    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.parts.some(
        (part) => part.kind === 'agent_message' && part.text.includes('Working')
      )
    }, 'slow turn streaming')

    await chatService.cancelTurn(session.id)
    await waitFor(() => chatService.getSession(session.id).state === 'ready', 'cancel completion')

    const afterCancel = chatService.getSession(session.id)
    expect(afterCancel.parts.some((part) => part.kind === 'agent_message' && part.text.includes('Working'))).toBe(true)
    expect(events.some((event) => event.type === 'session_updated' && event.session.state === 'cancelling')).toBe(true)

    await chatService.sendMessage(session.id, 'hello again')
    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'allow')
    await waitForAllowedTurn(session.id)
    expect(chatService.getSession(session.id).state).toBe('ready')
  })

  it('turns agent authentication failures into an actionable error part', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'fail-auth')

    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.state === 'ready' && detail.parts.some((part) => part.kind === 'error')
    }, 'authentication error part')

    const detail = chatService.getSession(session.id)
    const errorPart = partByKind(detail, 'error')
    expect(errorPart?.message).toMatch(/authentication fails/i)
    expect(errorPart?.hint).toMatch(/credentials|model|sign-in/i)
    expect(detail.error).toMatch(/authentication fails/i)
  })

  it('shuts down the agent process when a chat closes and keeps the transcript', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'hello')
    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'allow')
    await waitForAllowedTurn(session.id)

    expect(supervisor.list().map((entry) => entry.id)).toContain(`chat-${session.id}`)

    await chatService.closeSession(session.id)

    expect(supervisor.list().filter((entry) => entry.id === `chat-${session.id}`)).toHaveLength(0)
    const closed = chatService.getSession(session.id)
    expect(closed.state).toBe('detached')
    expect(closed.parts.length).toBeGreaterThan(0)

    await expect(chatService.sendMessage(session.id, 'after close')).rejects.toThrow(
      /previous app session|closed/i
    )
  })

  it('deletes a chat session and its transcript', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'hello')
    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'allow')
    await waitForAllowedTurn(session.id)

    await chatService.deleteSession(session.id)

    expect(chatService.listSessions(projectId)).toHaveLength(0)
    expect(() => chatService.getSession(session.id)).toThrow(/not found/i)
    expect(repository.listParts(session.id)).toEqual([])
    expect(events.some((event) => event.type === 'session_removed')).toBe(true)
  })

  it('closes live chats for a project when project sessions are closed', async () => {
    const session = createSession()
    await chatService.sendMessage(session.id, 'hello')
    const pending = await waitForPendingPermission(session.id)
    chatService.respondPermission(pending.permissionId, 'allow')
    await waitForAllowedTurn(session.id)
    expect(supervisor.list().some((entry) => entry.id === `chat-${session.id}`)).toBe(true)

    await chatService.closeProjectSessions(projectId)

    expect(supervisor.list()).toHaveLength(0)
    expect(events.some((event) => event.type === 'session_removed' && event.sessionId === session.id)).toBe(true)
    expect(chatService.listSessions(projectId)[0].state).toBe('detached')
  })

  it('reports a missing agent without creating a running session', async () => {
    const emptyLocalAppData = path.join(tempRoot, 'empty-local')
    mkdirSync(emptyLocalAppData)
    const missingAgents = new AgentService({
      detectors: {
        [AGENT_IDS.deepseekHarness]: new DeepSeekHarnessDetector({
          env: { LOCALAPPDATA: emptyLocalAppData, PATH: '' },
          platform: 'win32',
          versionProbe: async () => null
        }),
        [AGENT_IDS.omp]: {
          detect: async () => ({
            id: AGENT_IDS.omp,
            name: 'omp',
            status: 'not-found',
            source: 'none',
            commandPath: null,
            version: null,
            message: 'omp was not found.',
            checkedAt: new Date().toISOString()
          })
        }
      }
    })
    const missingAgentService = new ChatService({
      repository,
      projectService,
      settingsService,
      agents: missingAgents,
      supervisor,
      logger: new Logger(),
      emitEvent: () => undefined,
      snapshotRoot
    })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, '')
    const session = missingAgentService.createSession(projectId)

    await expect(missingAgentService.sendMessage(session.id, 'hello')).rejects.toThrow(
      /deepseek harness was not found/i
    )
    const detail = missingAgentService.getSession(session.id)
    expect(detail.state).toBe('ready')
    expect(detail.parts).toEqual([])
    await missingAgentService.shutdown()
  })

  it('rejects empty messages and concurrent sends', async () => {
    const session = createSession()
    await expect(chatService.sendMessage(session.id, '   ')).rejects.toThrow(/cannot be empty/i)

    await chatService.sendMessage(session.id, 'slow task')
    await expect(chatService.sendMessage(session.id, 'second message')).rejects.toThrow(
      /already working/i
    )
    await chatService.cancelTurn(session.id)
    await waitFor(() => chatService.getSession(session.id).state === 'ready', 'cancel completion')
  })

  it('tracks per-turn changes with diffs and supports per-file accept and revert', async () => {
    seedChangeFiles()
    const session = createSession()
    await chatService.sendMessage(session.id, 'edit-files')
    const changes = await waitForChangesPart(session.id)

    expect(changes.files.map((file) => [file.path, file.status])).toEqual([
      ['local-edit.luau', 'modified'],
      ['notes.luau', 'added'],
      ['obsolete.luau', 'deleted'],
      ['src/init.luau', 'modified']
    ])
    expect(changes.files.every((file) => file.decision === 'pending')).toBe(true)

    const initChange = changeFile(changes, 'src/init.luau')
    expect(initChange.additions).toBe(1)
    expect(initChange.deletions).toBe(1)
    expect(initChange.binary).toBe(false)
    expect(initChange.diff).toContain('-local version = 1')
    expect(initChange.diff).toContain('+local version = 2')
    expect(initChange.beforeHash).not.toBeNull()
    expect(initChange.afterHash).not.toBeNull()

    const notesChange = changeFile(changes, 'notes.luau')
    expect(notesChange.beforeHash).toBeNull()
    expect(notesChange.afterHash).not.toBeNull()

    const obsoleteChange = changeFile(changes, 'obsolete.luau')
    expect(obsoleteChange.beforeHash).not.toBeNull()
    expect(obsoleteChange.afterHash).toBeNull()

    const snapshotDir = changes.snapshotDir
    expect(snapshotDir).toBeTruthy()
    expect(existsSync(snapshotDir as string)).toBe(true)

    const acceptedNotes = await chatService.decideChanges(
      session.id,
      changes.turnId,
      'accept',
      ['notes.luau']
    )
    expect(changeFile(acceptedNotes, 'notes.luau').decision).toBe('accepted')
    expect(changeFile(acceptedNotes, 'src/init.luau').decision).toBe('pending')
    expect(readProjectFile('notes.luau')).toBe('-- added by agent\n')
    expect(existsSync(snapshotDir as string)).toBe(true)

    writeFileSync(
      path.join(projectDir, 'src', 'init.luau'),
      'local version = 99\nprint(version)\n'
    )
    await expect(
      chatService.decideChanges(session.id, changes.turnId, 'revert', ['src/init.luau'])
    ).rejects.toThrow(/changed after the turn ended/i)
    expect(readProjectFile('src/init.luau')).toBe('local version = 99\nprint(version)\n')
    expect(
      changeFile(
        chatService.getSession(session.id).parts.find(
          (part) => part.kind === 'changes'
        ) as ChangesPart,
        'src/init.luau'
      ).decision
    ).toBe('pending')

    writeFileSync(
      path.join(projectDir, 'src', 'init.luau'),
      'local version = 2\nprint(version)\n'
    )
    const revertedInit = await chatService.decideChanges(
      session.id,
      changes.turnId,
      'revert',
      ['src/init.luau']
    )
    expect(changeFile(revertedInit, 'src/init.luau').decision).toBe('reverted')
    expect(readProjectFile('src/init.luau')).toBe('local version = 1\nprint(version)\n')

    const finalPart = await chatService.decideChanges(session.id, changes.turnId, 'revert', null)
    expect(changeFile(finalPart, 'local-edit.luau').decision).toBe('reverted')
    expect(changeFile(finalPart, 'obsolete.luau').decision).toBe('reverted')
    expect(changeFile(finalPart, 'notes.luau').decision).toBe('accepted')
    expect(changeFile(finalPart, 'src/init.luau').decision).toBe('reverted')
    expect(finalPart.files.every((file) => file.decision !== 'pending')).toBe(true)
    expect(finalPart.snapshotDir).toBeNull()
    expect(existsSync(snapshotDir as string)).toBe(false)

    // Pre-existing user content is restored, not a repository HEAD version.
    expect(readProjectFile('local-edit.luau')).toBe('-- user local edit\nlocal value = 10\n')
    expect(readProjectFile('obsolete.luau')).toBe('-- remove me\n')
    expect(readProjectFile('notes.luau')).toBe('-- added by agent\n')
    expect(
      events.some(
        (event) => event.type === 'part_updated' && event.part.id === changes.id
      )
    ).toBe(true)
  })

  it('refuses to revert any file when one target changed after the turn', async () => {
    seedChangeFiles()
    const session = createSession()
    await chatService.sendMessage(session.id, 'edit-files')
    const changes = await waitForChangesPart(session.id)

    writeFileSync(path.join(projectDir, 'notes.luau'), '-- user changed this\n')

    await expect(
      chatService.decideChanges(session.id, changes.turnId, 'revert', null)
    ).rejects.toThrow(/changed after the turn ended/i)

    expect(readProjectFile('src/init.luau')).toBe('local version = 2\nprint(version)\n')
    expect(readProjectFile('local-edit.luau')).toBe('-- agent overwrote\nlocal value = 20\n')
    expect(projectFileExists('obsolete.luau')).toBe(false)
    expect(readProjectFile('notes.luau')).toBe('-- user changed this\n')

    const current = chatService.getSession(session.id).parts.find(
      (part) => part.kind === 'changes'
    ) as ChangesPart
    expect(current.files.every((file) => file.decision === 'pending')).toBe(true)
  })

  it('persists pending changes and reverts them from detached history after restart', async () => {
    seedChangeFiles()
    const session = createSession()
    await chatService.sendMessage(session.id, 'edit-files')
    const changes = await waitForChangesPart(session.id)
    const snapshotDir = changes.snapshotDir as string
    expect(existsSync(snapshotDir)).toBe(true)

    const restartedEvents: ChatEvent[] = []
    const restarted = createChatService(restartedEvents)
    const detached = restarted.getSession(session.id)
    expect(detached.state).toBe('detached')
    const detachedChanges = detached.parts.find(
      (part) => part.kind === 'changes'
    ) as ChangesPart
    expect(detachedChanges.turnId).toBe(changes.turnId)
    expect(detachedChanges.files.every((file) => file.decision === 'pending')).toBe(true)

    const reverted = await restarted.decideChanges(
      session.id,
      detachedChanges.turnId,
      'revert',
      null
    )
    expect(reverted.files.every((file) => file.decision === 'reverted')).toBe(true)
    expect(reverted.snapshotDir).toBeNull()
    expect(existsSync(snapshotDir)).toBe(false)
    expect(readProjectFile('src/init.luau')).toBe('local version = 1\nprint(version)\n')
    expect(readProjectFile('local-edit.luau')).toBe('-- user local edit\nlocal value = 10\n')
    expect(readProjectFile('obsolete.luau')).toBe('-- remove me\n')
    expect(projectFileExists('notes.luau')).toBe(false)
    expect(
      restartedEvents.some(
        (event) => event.type === 'part_updated' && event.part.id === detachedChanges.id
      )
    ).toBe(true)
    await restarted.shutdown()
  })

  it('binds new chats to the selected agent and authenticates omp before creating a session', async () => {
    const readyOmpDetector: AgentDetectorLike = {
      detect: async () => ({
        id: AGENT_IDS.omp,
        name: 'omp',
        status: 'ready',
        source: 'override',
        commandPath: launcher,
        version: '19.8.12',
        message: null,
        checkedAt: new Date().toISOString()
      })
    }
    const ompAgents = new AgentService({
      detectors: {
        [AGENT_IDS.deepseekHarness]: new DeepSeekHarnessDetector({
          versionProbe: async () => '1.2.3'
        }),
        [AGENT_IDS.omp]: readyOmpDetector
      }
    })
    const ompService = createChatService([], ompAgents)
    settingsService.setActiveAgentId(AGENT_IDS.omp)

    const session = ompService.createSession(projectId)
    expect(session.agentId).toBe(AGENT_IDS.omp)

    await ompService.sendMessage(session.id, 'hello')
    await waitFor(() => {
      const detail = ompService.getSession(session.id)
      return detail.parts.some(
        (part) => part.kind === 'permission' && part.status === 'pending'
      )
    }, 'omp auth handshake and pending permission')

    const permission = ompService
      .getSession(session.id)
      .parts.find((part) => part.kind === 'permission') as PermissionPart
    ompService.respondPermission(permission.permissionId, 'allow')
    await waitFor(() => {
      const detail = ompService.getSession(session.id)
      return (
        detail.state === 'ready' &&
        detail.parts.some(
          (part) => part.kind === 'agent_message' && part.text.includes('Allowed!')
        )
      )
    }, 'omp turn completion')

    settingsService.setActiveAgentId(AGENT_IDS.deepseekHarness)
    expect(ompService.getSession(session.id).agentId).toBe(AGENT_IDS.omp)
    const nextSession = ompService.createSession(projectId)
    expect(nextSession.agentId).toBe(AGENT_IDS.deepseekHarness)
    await ompService.shutdown()
  })

  it('discards the baseline and does not append a user message if the agent disconnects during baseline capture', async () => {
    const session = createSession()
    const internals = chatService as unknown as {
      changeTracker: {
        captureBaseline: (projectPath: string, turnId: string) => Promise<{ turnId: string }>
        discardBaseline: (baseline: { turnId: string }) => Promise<void>
      }
      runtimes: Map<string, { client: { close: () => Promise<void> } | null }>
    }
    const tracker = internals.changeTracker
    const originalCapture = tracker.captureBaseline.bind(tracker)
    const originalDiscard = tracker.discardBaseline.bind(tracker)
    const discarded: string[] = []
    tracker.discardBaseline = async (baseline: { turnId: string }) => {
      discarded.push(baseline.turnId)
      await originalDiscard(baseline)
    }
    tracker.captureBaseline = async (projectPath: string, turnId: string) => {
      const baseline = await originalCapture(projectPath, turnId)
      await internals.runtimes.get(session.id)?.client?.close()
      return baseline
    }

    await expect(chatService.sendMessage(session.id, 'hello')).rejects.toThrow(
      /disconnected while preparing/i
    )
    expect(discarded).toHaveLength(1)
    expect(chatService.getSession(session.id).parts).toEqual([])
    expect(existsSync(snapshotRoot) ? readdirSync(snapshotRoot) : []).toEqual([])
  })

  it('serializes concurrent change decisions per session', async () => {
    seedChangeFiles()
    const session = createSession()
    await chatService.sendMessage(session.id, 'edit-files')
    const changes = await waitForChangesPart(session.id)

    const results = await Promise.allSettled([
      chatService.decideChanges(session.id, changes.turnId, 'revert', ['notes.luau']),
      chatService.decideChanges(session.id, changes.turnId, 'revert', ['notes.luau'])
    ])

    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    if (rejected[0]?.status === 'rejected') {
      expect(String(rejected[0].reason)).toMatch(/already reverted/i)
    }
    expect(projectFileExists('notes.luau')).toBe(false)
  })

  it('force-closes a stuck agent after the cancel grace period and keeps the chat usable', async () => {
    const customLauncher = writeCustomAgent('stuck-agent', { advertiseResume: true })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const fastService = createChatService([], agents, {
      cancelGraceMs: 40,
      shutdownTimeoutMs: 3000
    })

    try {
      const session = fastService.createSession(projectId)
      await fastService.sendMessage(session.id, 'slow-stuck')
      await waitFor(() => {
        const tool = partByKind(fastService.getSession(session.id), 'tool_call')
        return tool?.status === 'in_progress'
      }, 'stuck tool to start')

      await fastService.cancelTurn(session.id)
      await waitFor(
        () => fastService.getSession(session.id).state === 'ready',
        'forced cancel completion',
        5000
      )

      const detail = fastService.getSession(session.id)
      expect(partByKind(detail, 'tool_call')?.status).toBe('cancelled')
      expect(detail.error).toBeNull()
      expect(supervisor.list().filter((entry) => entry.id === `chat-${session.id}`)).toHaveLength(0)

      await fastService.sendMessage(session.id, 'simple')
      await waitFor(() => {
        const current = fastService.getSession(session.id)
        return (
          current.state === 'ready' &&
          current.parts.some(
            (part) => part.kind === 'agent_message' && part.text.includes('Done.')
          )
        )
      }, 'turn after forced cancel')
    } finally {
      await fastService.shutdown()
    }
  })

  it('escalates immediately when cancel is requested again while already cancelling', async () => {
    const customLauncher = writeCustomAgent('stuck-agent-second')
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const fastService = createChatService([], agents, {
      cancelGraceMs: 5000,
      shutdownTimeoutMs: 3000
    })

    try {
      const session = fastService.createSession(projectId)
      await fastService.sendMessage(session.id, 'slow-stuck')
      await waitFor(
        () => partByKind(fastService.getSession(session.id), 'tool_call')?.status === 'in_progress',
        'stuck tool to start'
      )

      await fastService.cancelTurn(session.id)
      await fastService.cancelTurn(session.id)
      await waitFor(
        () => fastService.getSession(session.id).state === 'ready',
        'second cancel force stop',
        3000
      )
      expect(partByKind(fastService.getSession(session.id), 'tool_call')?.status).toBe('cancelled')
    } finally {
      await fastService.shutdown()
    }
  })

  it('marks tool calls left running when a turn completes as failed', async () => {
    const customLauncher = writeCustomAgent('stuck-tool-end')
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'stuck-tool-end')
    await waitFor(
      () => chatService.getSession(session.id).state === 'ready',
      'turn completion with unsettled tool'
    )

    expect(partByKind(chatService.getSession(session.id), 'tool_call')?.status).toBe('failed')
  })

  it('marks running tools cancelled when a chat closes mid-turn', async () => {
    const customLauncher = writeCustomAgent('hang-with-tool')
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'hang-with-tool')
    await waitFor(
      () => partByKind(chatService.getSession(session.id), 'tool_call')?.status === 'in_progress',
      'running tool before close'
    )

    await chatService.closeSession(session.id)
    const detail = chatService.getSession(session.id)
    expect(detail.state).toBe('detached')
    expect(partByKind(detail, 'tool_call')?.status).toBe('cancelled')
  })

  it('cancels permission requests for another session without creating a permission part', async () => {
    const logPath = path.join(tempRoot, 'wrong-session.log')
    const customLauncher = writeCustomAgent('wrong-session', { logPath })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'wrong-session-permission')
    await waitFor(
      () => chatService.getSession(session.id).state === 'ready',
      'wrong-session permission turn completion'
    )

    const detail = chatService.getSession(session.id)
    expect(detail.parts.some((part) => part.kind === 'permission')).toBe(false)
    expect(partByKind(detail, 'error')).toBeUndefined()
    await waitFor(
      () => readFileSync(logPath, 'utf8').includes('wrong-session-response:'),
      'cancelled permission response'
    )
    expect(readFileSync(logPath, 'utf8')).toContain('cancelled')
  })

  it('redacts secrets in tool, permission, error, and change payloads before persisting or emitting', async () => {
    const customLauncher = writeCustomAgent('secret-agent', { advertiseResume: true })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'secret-tool-permission')
    const pending = await waitForPendingPermission(session.id)
    expect(pending.rawInputPreview).toContain('[redacted]')
    expect(pending.rawInputPreview).not.toContain('permission-secret-token')

    chatService.respondPermission(pending.permissionId, 'allow')
    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.state === 'ready' && partByKind(detail, 'tool_call')?.status === 'completed'
    }, 'secret tool turn completion')

    const tool = partByKind(chatService.getSession(session.id), 'tool_call')
    expect(tool?.rawInputPreview).toContain('[redacted]')
    expect(tool?.rawOutputPreview).toContain('[redacted]')
    expect(tool?.contentText).toContain('[redacted]')

    const firstAudit = `${JSON.stringify(chatService.getSession(session.id).parts)}${JSON.stringify(events)}${JSON.stringify(repository.listParts(session.id))}`
    for (const secret of [
      'input-secret-token',
      'permission-secret-token',
      'content-secret-token',
      'output-secret-token',
      'final-secret-token',
      'abcdefghijklmnop'
    ]) {
      expect(firstAudit).not.toContain(secret)
    }

    await chatService.sendMessage(session.id, 'error-secret')
    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.state === 'ready' && detail.parts.some((part) => part.kind === 'error')
    }, 'redacted error part')
    const errorPart = partByKind(chatService.getSession(session.id), 'error')
    expect(errorPart?.message).toContain('[redacted]')
    expect(errorPart?.message).not.toContain('super-secret-token')

    await chatService.sendMessage(session.id, 'edit-secret')
    const changes = await waitForChangesPart(session.id)
    const secretChange = changes.files.find((file) => file.path === 'secret.txt')
    expect(secretChange?.diff).toContain('[redacted]')
    expect(secretChange?.diff).not.toContain('diff-secret-token')

    const secondAudit = `${JSON.stringify(chatService.getSession(session.id).parts)}${JSON.stringify(events)}${JSON.stringify(repository.listParts(session.id))}`
    expect(secondAudit).not.toContain('super-secret-token')
    expect(secondAudit).not.toContain('diff-secret-token')
  })

  it('restarts a crashed chat in place by resuming the ACP session when supported', async () => {
    const logPath = path.join(tempRoot, 'resume.log')
    const customLauncher = writeCustomAgent('resume-agent', {
      advertiseResume: true,
      logPath
    })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'crash')
    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return detail.state === 'error' && detail.parts.some((part) => part.kind === 'error')
    }, 'crashed chat error state')
    const initialAcpSessionId = repository.findSession(session.id)?.acpSessionId
    expect(initialAcpSessionId).toMatch(/^fresh-session-\d+-1$/)

    const restarted = await chatService.restartSession(session.id)
    expect(restarted.state).toBe('ready')
    expect(repository.findSession(session.id)?.acpSessionId).toBe(initialAcpSessionId)
    const log = readFileSync(logPath, 'utf8')
    expect(log).toContain(`session/resume:${initialAcpSessionId}`)
    expect(log.match(/session\/new:/g)).toHaveLength(1)

    await chatService.sendMessage(session.id, 'simple')
    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return (
        detail.state === 'ready' &&
        detail.parts.some(
          (part) => part.kind === 'agent_message' && part.text.includes('Done.')
        )
      )
    }, 'turn after resumed restart')
  })

  it('prefers session/load when the agent advertises loadSession during restart', async () => {
    const logPath = path.join(tempRoot, 'load.log')
    const customLauncher = writeCustomAgent('load-agent', {
      advertiseLoad: true,
      logPath
    })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'crash')
    await waitFor(() => chatService.getSession(session.id).state === 'error', 'crash state')
    const initialAcpSessionId = repository.findSession(session.id)?.acpSessionId
    const restarted = await chatService.restartSession(session.id)
    expect(restarted.state).toBe('ready')
    const log = readFileSync(logPath, 'utf8')
    expect(log).toContain(`session/load:${initialAcpSessionId}`)
    expect(log.match(/session\/new:/g)).toHaveLength(1)
  })

  it('falls back to a fresh ACP session when restart cannot resume', async () => {
    const logPath = path.join(tempRoot, 'fresh.log')
    const customLauncher = writeCustomAgent('fresh-agent', { logPath })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const session = createSession()

    await chatService.sendMessage(session.id, 'crash')
    await waitFor(() => chatService.getSession(session.id).state === 'error', 'crash state')
    const initialAcpSessionId = repository.findSession(session.id)?.acpSessionId
    const restarted = await chatService.restartSession(session.id)
    expect(restarted.state).toBe('ready')
    const nextAcpSessionId = repository.findSession(session.id)?.acpSessionId
    expect(nextAcpSessionId).toMatch(/^fresh-session-\d+-1$/)
    expect(nextAcpSessionId).not.toBe(initialAcpSessionId)
    const log = readFileSync(logPath, 'utf8')
    expect(log.match(/session\/new:/g)).toHaveLength(2)
  })

  it('lists changes by project with live state and detached history', async () => {
    seedChangeFiles()
    const session = createSession()
    await chatService.sendMessage(session.id, 'edit-files')
    const changes = await waitForChangesPart(session.id)

    const liveEntries = chatService.listChangesByProject(projectId)
    expect(liveEntries).toHaveLength(1)
    expect(liveEntries[0]).toMatchObject({
      sessionId: session.id,
      sessionTitle: 'edit-files',
      sessionState: 'ready'
    })
    expect(liveEntries[0]?.part.id).toBe(changes.id)

    await chatService.closeSession(session.id)
    const detachedEntries = chatService.listChangesByProject(projectId)
    expect(detachedEntries).toHaveLength(1)
    expect(detachedEntries[0]).toMatchObject({
      sessionId: session.id,
      sessionState: 'detached'
    })
    expect(detachedEntries[0]?.part.files).toHaveLength(changes.files.length)
  })

  it('reads optional project guidance without injecting it into prompts', async () => {
    const logPath = path.join(tempRoot, 'guidance.log')
    const customLauncher = writeCustomAgent('guidance-agent', { logPath })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, customLauncher)
    const guidance = '# Project guidance\nFiles are the source of truth.\n'
    writeFileSync(path.join(projectDir, 'AGENTS.md'), guidance)

    expect(await chatService.readProjectGuidance(projectId)).toBe(guidance)

    const session = createSession()
    await chatService.sendMessage(session.id, 'simple')
    await waitFor(() => {
      const detail = chatService.getSession(session.id)
      return (
        detail.state === 'ready' &&
        partByKind(detail, 'agent_message')?.text.includes('Done.') === true
      )
    }, 'guidance turn completion')
    const log = readFileSync(logPath, 'utf8')
    expect(log).toContain('prompt:simple')
    expect(log).not.toContain('Files are the source of truth')

    rmSync(path.join(projectDir, 'AGENTS.md'))
    expect(await chatService.readProjectGuidance(projectId)).toBeNull()
    await expect(chatService.readProjectGuidance('missing-project')).rejects.toThrow(
      /project not found/i
    )
  })

  it('rejects mutating calls once shutdown starts', async () => {
    const session = createSession()
    await chatService.shutdown()

    expect(() => chatService.createSession(projectId)).toThrow(/shutting down/i)
    await expect(chatService.sendMessage(session.id, 'hello')).rejects.toThrow(/shutting down/i)
    await expect(
      chatService.decideChanges(session.id, 'missing-turn', 'accept')
    ).rejects.toThrow(/shutting down/i)
    expect(() => chatService.respondPermission('missing-permission', 'allow')).toThrow(
      /shutting down/i
    )
    await expect(chatService.deleteSession(session.id)).rejects.toThrow(/shutting down/i)
  })
})
