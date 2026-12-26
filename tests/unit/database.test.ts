import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { AppDatabase, MIGRATIONS } from '../../src/main/database/database'
import { AssetRepository } from '../../src/main/database/assetRepository'
import {
  ChatRepository,
  type StoredChatSession
} from '../../src/main/database/chatRepository'
import type {
  ChangesPart,
  PermissionAuditEntry,
  TimelinePart,
  UserMessagePart
} from '@shared/contracts'

let tempRoot: string | null = null
let openDatabases: AppDatabase[] = []

function createDatabase(name = 'app.db'): { db: AppDatabase; filePath: string } {
  tempRoot ??= mkdtempSync(path.join(os.tmpdir(), 'placewright-db-test-'))
  const filePath = path.join(tempRoot, name)
  const db = new AppDatabase(filePath)
  openDatabases.push(db)
  return { db, filePath }
}

afterEach(() => {
  for (const db of openDatabases) {
    try {
      db.close()
    } catch {
      // Already closed by the test.
    }
  }
  openDatabases = []
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

describe('AppDatabase', () => {
  it('migrates a new database to the latest schema version', () => {
    const { db } = createDatabase()
    const latestVersion = MIGRATIONS[MIGRATIONS.length - 1].version
    expect(db.schemaVersion).toBe(latestVersion)

    const tables = (
      db.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)

    expect(tables).toContain('projects')
    expect(tables).toContain('settings')
    expect(tables).toContain('chat_sessions')
    expect(tables).toContain('timeline_parts')
  })

  it('reopens an existing database without re-running migrations', () => {
    const { db, filePath } = createDatabase()
    const latestVersion = MIGRATIONS[MIGRATIONS.length - 1].version
    db.connection.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('probe', 'kept')
    db.close()

    const reopened = new AppDatabase(filePath)
    openDatabases.push(reopened)

    expect(reopened.schemaVersion).toBe(latestVersion)
    const row = reopened.connection
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('probe') as { value: string } | undefined
    expect(row?.value).toBe('kept')
  })

  it('supports an in-memory database for tests', () => {
    const db = new AppDatabase(':memory:')
    openDatabases.push(db)
    expect(db.schemaVersion).toBe(MIGRATIONS[MIGRATIONS.length - 1].version)
    expect(db.connection.prepare('SELECT COUNT(*) AS count FROM projects').get()).toEqual({
      count: 0
    })
  })

  it('includes migration v3 for chat pins and permission audit', () => {
    const { db } = createDatabase('migration-v3.db')
    const migration = MIGRATIONS.find((entry) => entry.version === 3)
    expect(migration?.name).toBe('chat_pins_and_permission_audit')
    expect(db.schemaVersion).toBeGreaterThanOrEqual(3)

    const columns = (
      db.connection.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{
        name: string
        dflt_value: string | null
        notnull: number
      }>
    )
    const pinned = columns.find((column) => column.name === 'pinned')
    expect(pinned).toMatchObject({ name: 'pinned', notnull: 1, dflt_value: '0' })

    const tables = (
      db.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(tables).toContain('permission_audit')

    const indexes = (
      db.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(indexes).toContain('idx_permission_audit_project_created')
  })

  it('upgrades an existing v2 database to v3 and defaults legacy sessions to unpinned', () => {
    tempRoot ??= mkdtempSync(path.join(os.tmpdir(), 'placewright-db-test-'))
    const filePath = path.join(tempRoot, 'upgrade-v2.db')
    const raw = new DatabaseSync(filePath)
    try {
      for (const migration of MIGRATIONS.filter((entry) => entry.version <= 2)) {
        raw.exec(migration.sql)
      }
      raw.exec('PRAGMA user_version = 2')
      raw
        .prepare(
          'INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)'
        )
        .run('legacy-project', 'Legacy', 'C:/projects/legacy', '2025-01-01T00:00:00.000Z')
      raw
        .prepare(
          `INSERT INTO chat_sessions
             (id, project_id, title, agent_id, acp_session_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'legacy-session',
          'legacy-project',
          'Legacy chat',
          'deepseek-harness',
          null,
          '2025-01-01T00:00:00.000Z',
          '2025-01-01T00:00:00.000Z'
        )
    } finally {
      raw.close()
    }

    const upgraded = new AppDatabase(filePath)
    openDatabases.push(upgraded)
    expect(upgraded.schemaVersion).toBe(MIGRATIONS[MIGRATIONS.length - 1].version)

    const repository = new ChatRepository(upgraded.connection)
    const session = repository.findSession('legacy-session')
    expect(session).toMatchObject({
      id: 'legacy-session',
      pinned: false
    })
    expect(repository.listPermissionAudit('legacy-project')).toEqual([])
  })

  it('includes migration v4 for mcp_servers registry and upgrades v3 databases', () => {
    tempRoot ??= mkdtempSync(path.join(os.tmpdir(), 'placewright-db-test-'))
    const filePath = path.join(tempRoot, 'upgrade-v3.db')
    const raw = new DatabaseSync(filePath)
    try {
      for (const migration of MIGRATIONS.filter((entry) => entry.version <= 3)) {
        raw.exec(migration.sql)
      }
      raw.exec('PRAGMA user_version = 3')
    } finally {
      raw.close()
    }

    const upgraded = new AppDatabase(filePath)
    openDatabases.push(upgraded)
    expect(upgraded.schemaVersion).toBe(MIGRATIONS[MIGRATIONS.length - 1].version)

    const tables = (
      upgraded.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(tables).toContain('mcp_servers')

    const indexes = (
      upgraded.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(indexes).toContain('idx_mcp_servers_created')
  })

  it('includes migration v5 for project_assets, upgrades v4 databases, and supports AssetRepository CRUD', () => {
    tempRoot ??= mkdtempSync(path.join(os.tmpdir(), 'placewright-db-test-'))
    const filePath = path.join(tempRoot, 'upgrade-v4.db')
    const raw = new DatabaseSync(filePath)
    try {
      for (const migration of MIGRATIONS.filter((entry) => entry.version <= 4)) {
        raw.exec(migration.sql)
      }
      raw.exec('PRAGMA user_version = 4')
      raw
        .prepare(
          'INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)'
        )
        .run('asset-proj', 'Asset Demo', 'C:/projects/asset-demo', '2026-01-01T00:00:00.000Z')
    } finally {
      raw.close()
    }

    const upgraded = new AppDatabase(filePath)
    openDatabases.push(upgraded)
    expect(upgraded.schemaVersion).toBeGreaterThanOrEqual(5)

    const tables = (
      upgraded.connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    expect(tables).toContain('project_assets')

    const repo = new AssetRepository(upgraded.connection)
    repo.upsert({
      id: 'asset-1',
      projectId: 'asset-proj',
      slug: 'wooden-crate',
      name: 'Wooden Crate',
      kind: 'procedural',
      sourceFormat: 'procedural',
      profile: 'prop',
      status: 'ready',
      score: 96,
      totalTriangles: 120,
      meshCount: 2,
      fileSizeBytes: 8192,
      dimensionsStuds: { x: 3, y: 3, z: 3 },
      robloxAssetId: null,
      prompt: 'crate',
      style: 'low-poly',
      metaJson: '{}',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z'
    })

    expect(repo.listByProject('asset-proj')).toHaveLength(1)
    expect(repo.findBySlug('asset-proj', 'wooden-crate')?.name).toBe('Wooden Crate')
    expect(repo.findById('asset-1')?.dimensionsStuds).toEqual({ x: 3, y: 3, z: 3 })

    upgraded.connection.prepare('DELETE FROM projects WHERE id = ?').run('asset-proj')
    expect(repo.listByProject('asset-proj')).toEqual([])
  })
})

describe('ChatRepository', () => {
  function seedProject(db: AppDatabase, id: string, name: string): void {
    db.connection
      .prepare(
        'INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(id, name, `C:/projects/${id}`, new Date().toISOString())
  }

  function createSessionRecord(
    id: string,
    projectId: string,
    title = 'Chat'
  ): StoredChatSession {
    const now = new Date().toISOString()
    return {
      id,
      projectId,
      title,
      agentId: 'deepseek-harness',
      acpSessionId: null,
      createdAt: now,
      updatedAt: now,
      pinned: false
    }
  }

  it('batches timeline part upserts and computes nextSeq from SQLite MAX(seq)', () => {
    const { db } = createDatabase('repository.db')
    const repository = new ChatRepository(db.connection)
    seedProject(db, 'project-1', 'Project One')
    repository.insertSession(createSessionRecord('session-1', 'project-1'))

    expect(repository.getNextSeq('session-1')).toBe(1)

    const now = new Date().toISOString()
    const first: UserMessagePart = {
      id: 'part-1',
      sessionId: 'session-1',
      seq: 1,
      kind: 'user_message',
      text: 'hello',
      createdAt: now,
      updatedAt: now
    }
    const second: TimelinePart = {
      id: 'part-2',
      sessionId: 'session-1',
      seq: 2,
      kind: 'agent_message',
      text: 'world',
      createdAt: now,
      updatedAt: now
    }
    repository.upsertPartsBatch([first, second])
    expect(repository.listParts('session-1').map((part) => part.id)).toEqual([
      'part-1',
      'part-2'
    ])
    expect(repository.getNextSeq('session-1')).toBe(3)

    repository.upsertPartsBatch([{ ...first, text: 'edited' }])
    expect(repository.listParts('session-1')[0]).toMatchObject({ text: 'edited' })
    expect(repository.listParts('session-1')).toHaveLength(2)
  })

  it('lists change parts by project without returning other projects or part kinds', () => {
    const { db } = createDatabase('review.db')
    const repository = new ChatRepository(db.connection)
    seedProject(db, 'project-1', 'Project One')
    seedProject(db, 'project-2', 'Project Two')
    repository.insertSession(createSessionRecord('session-1', 'project-1', 'First'))
    repository.insertSession(createSessionRecord('session-2', 'project-2', 'Second'))

    const now = new Date().toISOString()
    const makeChanges = (id: string, sessionId: string, turnId: string, snapshotDir: string | null): ChangesPart => ({
      id,
      sessionId,
      seq: 1,
      kind: 'changes',
      turnId,
      snapshotDir,
      files: [],
      createdAt: now,
      updatedAt: now
    })
    repository.upsertPart(makeChanges('changes-1', 'session-1', 'turn-1', 'snapshots/turn-1'))
    repository.upsertPart(makeChanges('changes-2', 'session-2', 'turn-2', 'snapshots/turn-2'))
    repository.upsertPart({
      ...makeChanges('changes-3', 'session-1', 'turn-3', null),
      seq: 3
    })
    repository.upsertPart({
      id: 'message-1',
      sessionId: 'session-1',
      seq: 2,
      kind: 'agent_message',
      text: 'hello',
      createdAt: now,
      updatedAt: now
    })

    const projectEntries = repository.listChangesByProject('project-1')
    expect(projectEntries.map((entry) => entry.part.id).sort()).toEqual([
      'changes-1',
      'changes-3'
    ])
    expect(projectEntries.every((entry) => entry.sessionId === 'session-1')).toBe(true)
    expect(projectEntries[0]?.sessionTitle).toBe('First')

    const activeTurnIds = repository.listActiveChangeTurnIds().sort()
    expect(activeTurnIds).toEqual(['turn-1', 'turn-2'])
  })

  it('sorts pinned sessions first, then by updated_at, and persists titles and pins', () => {
    const { db } = createDatabase('pins.db')
    const repository = new ChatRepository(db.connection)
    seedProject(db, 'project-1', 'Project One')
    repository.insertSession({
      ...createSessionRecord('session-1', 'project-1', 'First'),
      updatedAt: '2026-01-03T00:00:00.000Z'
    })
    repository.insertSession({
      ...createSessionRecord('session-2', 'project-1', 'Second'),
      updatedAt: '2026-01-02T00:00:00.000Z'
    })
    repository.insertSession({
      ...createSessionRecord('session-3', 'project-1', 'Third'),
      updatedAt: '2026-01-01T00:00:00.000Z'
    })

    expect(repository.listSessions('project-1').map((session) => session.id)).toEqual([
      'session-1',
      'session-2',
      'session-3'
    ])

    repository.setSessionPinned('session-3', true)
    expect(repository.findSession('session-3')?.pinned).toBe(true)
    expect(repository.listSessions('project-1').map((session) => session.id)).toEqual([
      'session-3',
      'session-1',
      'session-2'
    ])

    repository.updateSessionTitle('session-2', 'Renamed second')
    expect(repository.findSession('session-2')?.title).toBe('Renamed second')

    repository.setSessionPinned('session-3', false)
    expect(repository.findSession('session-3')?.pinned).toBe(false)
    expect(repository.listSessions('project-1').map((session) => session.id)).toEqual([
      'session-1',
      'session-2',
      'session-3'
    ])
  })

  it('records and lists permission audit entries per project with limits and cascade delete', () => {
    const { db } = createDatabase('audit.db')
    const repository = new ChatRepository(db.connection)
    seedProject(db, 'project-1', 'Project One')
    seedProject(db, 'project-2', 'Project Two')
    repository.insertSession(createSessionRecord('session-1', 'project-1'))
    repository.insertSession(createSessionRecord('session-2', 'project-2'))

    const makeEntry = (
      id: string,
      projectId: string,
      sessionId: string,
      createdAt: string,
      overrides: Partial<PermissionAuditEntry> = {}
    ): PermissionAuditEntry => ({
      id,
      projectId,
      sessionId,
      permissionId: `permission-${id}`,
      toolCallId: `tool-${id}`,
      title: `Approve ${id}`,
      decision: 'allow',
      scope: 'allow_once',
      selectedOptionId: 'allow',
      selectedOptionName: 'Allow once',
      createdAt,
      ...overrides
    })

    repository.insertPermissionAudit(
      makeEntry('audit-1', 'project-1', 'session-1', '2026-01-01T00:00:01.000Z')
    )
    repository.insertPermissionAudit(
      makeEntry('audit-2', 'project-1', 'session-1', '2026-01-01T00:00:02.000Z', {
        decision: 'reject',
        scope: 'reject_always',
        selectedOptionId: 'reject',
        selectedOptionName: 'Reject always'
      })
    )
    repository.insertPermissionAudit(
      makeEntry('audit-3', 'project-1', 'session-1', '2026-01-01T00:00:03.000Z', {
        decision: 'cancelled',
        scope: 'cancelled',
        selectedOptionId: null,
        selectedOptionName: null
      })
    )
    repository.insertPermissionAudit(
      makeEntry('audit-4', 'project-2', 'session-2', '2026-01-01T00:00:04.000Z')
    )

    const projectEntries = repository.listPermissionAudit('project-1')
    expect(projectEntries.map((entry) => entry.id)).toEqual([
      'audit-3',
      'audit-2',
      'audit-1'
    ])
    expect(projectEntries[0]).toEqual({
      id: 'audit-3',
      projectId: 'project-1',
      sessionId: 'session-1',
      permissionId: 'permission-audit-3',
      toolCallId: 'tool-audit-3',
      title: 'Approve audit-3',
      decision: 'cancelled',
      scope: 'cancelled',
      selectedOptionId: null,
      selectedOptionName: null,
      createdAt: '2026-01-01T00:00:03.000Z'
    })
    expect(repository.listPermissionAudit('project-1', 2).map((entry) => entry.id)).toEqual([
      'audit-3',
      'audit-2'
    ])
    expect(repository.listPermissionAudit('project-2').map((entry) => entry.id)).toEqual([
      'audit-4'
    ])

    db.connection.prepare('DELETE FROM projects WHERE id = ?').run('project-1')
    expect(repository.listPermissionAudit('project-1')).toEqual([])
  })

  it('includes migration v6 for chat permission_mode defaulting to ask', () => {
    const { db } = createDatabase('migration-v6.db')
    const migration = MIGRATIONS.find((entry) => entry.version === 6)
    expect(migration?.name).toBe('chat_permission_mode')
    expect(db.schemaVersion).toBeGreaterThanOrEqual(6)

    const columns = db.connection.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{
      name: string
      dflt_value: string | null
    }>
    const col = columns.find((entry) => entry.name === 'permission_mode')
    expect(col).toMatchObject({ name: 'permission_mode', dflt_value: "'ask'" })
  })

  it('includes migration v7 for chat_sessions.model_id', () => {
    const { db } = createDatabase('migration-v7.db')
    const migration = MIGRATIONS.find((entry) => entry.version === 7)
    expect(migration?.name).toBe('chat_session_model')
    expect(db.schemaVersion).toBeGreaterThanOrEqual(7)

    const columns = db.connection.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{
      name: string
      dflt_value: string | null
    }>
    expect(columns.some((entry) => entry.name === 'model_id')).toBe(true)

    db.connection
      .prepare('INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)')
      .run('proj-m7', 'Model Demo', 'C:/projects/m7', '2026-01-01T00:00:00.000Z')
    const repo = new ChatRepository(db.connection)
    repo.insertSession({
      id: 'sess-m7',
      projectId: 'proj-m7',
      title: 'Model chat',
      agentId: 'omp',
      acpSessionId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      pinned: false,
      modelId: 'opencode-go/model-a'
    })
    expect(repo.findSession('sess-m7')?.modelId).toBe('opencode-go/model-a')
    repo.updateSessionModelId('sess-m7', null)
    expect(repo.findSession('sess-m7')?.modelId).toBeNull()
  })

  it('includes migration v8 for chat_sessions.effort', () => {
    const { db } = createDatabase('migration-v8.db')
    const migration = MIGRATIONS.find((entry) => entry.version === 8)
    expect(migration?.name).toBe('chat_session_effort')
    expect(db.schemaVersion).toBeGreaterThanOrEqual(8)

    const columns = db.connection.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{
      name: string
    }>
    expect(columns.some((entry) => entry.name === 'effort')).toBe(true)

    db.connection
      .prepare('INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)')
      .run('proj-m8', 'Effort Demo', 'C:/projects/m8', '2026-01-01T00:00:00.000Z')
    const repo = new ChatRepository(db.connection)
    repo.insertSession({
      id: 'sess-m8',
      projectId: 'proj-m8',
      title: 'Effort chat',
      agentId: 'deepseek-harness',
      acpSessionId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      pinned: false,
      modelId: 'model-1',
      effort: 'max'
    })
    expect(repo.findSession('sess-m8')?.effort).toBe('max')
    repo.updateSessionEffort('sess-m8', 'low')
    expect(repo.findSession('sess-m8')?.effort).toBe('low')
    repo.updateSessionEffort('sess-m8', null)
    expect(repo.findSession('sess-m8')?.effort).toBeNull()
  })
})
