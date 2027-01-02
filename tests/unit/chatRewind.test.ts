import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS, type ChangesPart, type ChatEvent, type UserMessagePart } from '@shared/contracts'
import { AppDatabase } from '../../src/main/database/database'
import { ChatRepository } from '../../src/main/database/chatRepository'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { ProjectService } from '../../src/main/projects/projectService'
import { SettingsService } from '../../src/main/settings/settingsService'
import { DeepSeekHarnessDetector } from '../../src/main/agents/deepseekHarnessDetector'
import { AgentService } from '../../src/main/agents/agentService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { Logger } from '../../src/main/logging/logger'
import { ChatService } from '../../src/main/chat/chatService'

const mockScript = fileURLToPath(new URL('../fixtures/mock-acp-agent.mjs', import.meta.url))

function sha256(content: string): string {
  return createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
}

describe('ChatService.rewindToMessage', () => {
  let tempRoot: string
  let projectDir: string
  let snapshotRoot: string
  let database: AppDatabase
  let repository: ChatRepository
  let projectService: ProjectService
  let settingsService: SettingsService
  let supervisor: ProcessSupervisor
  let events: ChatEvent[]
  let chatService: ChatService
  let projectId: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-rewind-test-'))
    projectDir = path.join(tempRoot, 'project')
    snapshotRoot = path.join(tempRoot, 'snapshots')
    mkdirSync(projectDir, { recursive: true })
    mkdirSync(snapshotRoot, { recursive: true })

    let launcher: string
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

    const agents = new AgentService({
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
            message: 'Missing',
            checkedAt: new Date().toISOString()
          })
        }
      }
    })
    settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, launcher)
    projectId = projectService.register(projectDir).id

    chatService = new ChatService({
      repository,
      projectService,
      settingsService,
      agents,
      supervisor,
      logger: new Logger(),
      appVersion: '0.3.3',
      emitEvent: (event) => {
        events.push(event)
      },
      flushDelayMs: 5,
      snapshotRoot
    })
  })

  afterEach(async () => {
    await chatService.shutdown().catch(() => undefined)
    database.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function seedTwoTurnSession(): {
    sessionId: string
    user1Id: string
    user2Id: string
    snap1Dir: string
    snap2Dir: string
  } {
    const now = new Date().toISOString()
    const session = repository.insertSession({
      id: 'session-rewind-1',
      projectId,
      title: 'First prompt',
      agentId: AGENT_IDS.deepseekHarness,
      acpSessionId: 'acp-old-session',
      createdAt: now,
      updatedAt: now,
      pinned: false
    })

    const snap1Dir = path.join(snapshotRoot, 'turn-1')
    const snap2Dir = path.join(snapshotRoot, 'turn-2')
    mkdirSync(path.join(snap1Dir, 'before'), { recursive: true })
    mkdirSync(path.join(snap2Dir, 'before'), { recursive: true })

    // Turn 1 baseline: main.luau = "v0", creates extra.luau = "created-v1"
    writeFileSync(path.join(snap1Dir, 'before', 'main.luau'), 'v0')
    // Turn 2 baseline: main.luau = "v1", extra.luau = "created-v1"
    writeFileSync(path.join(snap2Dir, 'before', 'main.luau'), 'v1')
    writeFileSync(path.join(snap2Dir, 'before', 'extra.luau'), 'created-v1')

    // Current disk state after turn 2 + manual edit on main.luau
    writeFileSync(path.join(projectDir, 'main.luau'), 'v2-manual')
    writeFileSync(path.join(projectDir, 'extra.luau'), 'created-v2')

    const user1: UserMessagePart = {
      id: 'u-1',
      sessionId: session.id,
      seq: 1,
      kind: 'user_message',
      text: 'First prompt',
      createdAt: now,
      updatedAt: now
    }
    const changes1: ChangesPart = {
      id: 'c-1',
      sessionId: session.id,
      seq: 2,
      kind: 'changes',
      turnId: 'turn-1',
      snapshotDir: snap1Dir,
      files: [
        {
          path: 'main.luau',
          status: 'modified',
          decision: 'pending',
          diff: '',
          additions: 1,
          deletions: 1,
          binary: false,
          beforeHash: sha256('v0'),
          afterHash: sha256('v1')
        },
        {
          path: 'extra.luau',
          status: 'added',
          decision: 'pending',
          diff: '',
          additions: 1,
          deletions: 0,
          binary: false,
          beforeHash: null,
          afterHash: sha256('created-v1')
        }
      ],
      createdAt: now,
      updatedAt: now
    }
    const user2: UserMessagePart = {
      id: 'u-2',
      sessionId: session.id,
      seq: 3,
      kind: 'user_message',
      text: 'Second prompt',
      createdAt: now,
      updatedAt: now
    }
    const changes2: ChangesPart = {
      id: 'c-2',
      sessionId: session.id,
      seq: 4,
      kind: 'changes',
      turnId: 'turn-2',
      snapshotDir: snap2Dir,
      files: [
        {
          path: 'main.luau',
          status: 'modified',
          decision: 'pending',
          diff: '',
          additions: 1,
          deletions: 1,
          binary: false,
          beforeHash: sha256('v1'),
          afterHash: sha256('v2')
        },
        {
          path: 'extra.luau',
          status: 'modified',
          decision: 'pending',
          diff: '',
          additions: 1,
          deletions: 1,
          binary: false,
          beforeHash: sha256('created-v1'),
          afterHash: sha256('created-v2')
        }
      ],
      createdAt: now,
      updatedAt: now
    }

    repository.upsertPartsBatch([user1, changes1, user2, changes2])
    return { sessionId: session.id, user1Id: user1.id, user2Id: user2.id, snap1Dir, snap2Dir }
  }

  it('rolls back multi-turn file changes to earliest baseline, truncates DB, cleans snapshots, and resets session', async () => {
    const { sessionId, user1Id, snap1Dir, snap2Dir } = seedTwoTurnSession()

    const result = await chatService.rewindToMessage({
      sessionId,
      partId: user1Id,
      rollbackChanges: true
    })

    expect(result.rolledBackPaths.sort()).toEqual(['extra.luau', 'main.luau'])
    expect(readFileSync(path.join(projectDir, 'main.luau'), 'utf8')).toBe('v0')
    expect(existsSync(path.join(projectDir, 'extra.luau'))).toBe(false)
    expect(existsSync(snap1Dir)).toBe(false)
    expect(existsSync(snap2Dir)).toBe(false)

    expect(repository.listParts(sessionId)).toHaveLength(0)
    const updatedSession = repository.findSession(sessionId)
    expect(updatedSession?.acpSessionId).toBeNull()
    expect(updatedSession?.title).toBe('New chat')
    expect(result.detail.parts).toHaveLength(0)
    expect(result.detail.state).toBe('detached')
    expect(events.some((event) => event.type === 'session_rewound' && event.sessionId === sessionId)).toBe(true)
  })

  it('rewinds timeline and resets agent session without reverting disk files when rollbackChanges is false', async () => {
    const { sessionId, user2Id, snap1Dir, snap2Dir } = seedTwoTurnSession()

    const result = await chatService.rewindToMessage({
      sessionId,
      partId: user2Id,
      rollbackChanges: false
    })

    expect(result.rolledBackPaths).toEqual([])
    expect(readFileSync(path.join(projectDir, 'main.luau'), 'utf8')).toBe('v2-manual')
    expect(readFileSync(path.join(projectDir, 'extra.luau'), 'utf8')).toBe('created-v2')
    expect(existsSync(snap1Dir)).toBe(true)
    expect(existsSync(snap2Dir)).toBe(false)

    const remaining = repository.listParts(sessionId)
    expect(remaining.map((part) => part.id)).toEqual(['u-1', 'c-1'])
    const updatedSession = repository.findSession(sessionId)
    expect(updatedSession?.acpSessionId).toBeNull()
    expect(updatedSession?.title).toBe('First prompt')
  })
})
