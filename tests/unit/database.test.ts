import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, MIGRATIONS } from '../../src/main/database/database'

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
