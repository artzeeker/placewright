import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, MIGRATIONS } from '../../src/main/database/database'
import {
  ChatRepository,
  type StoredChatSession
} from '../../src/main/database/chatRepository'
import type { ChangesPart, TimelinePart, UserMessagePart } from '@shared/contracts'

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
      updatedAt: now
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
})
