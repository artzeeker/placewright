import type { DatabaseSync } from 'node:sqlite'

export interface StoredProject {
  id: string
  name: string
  path: string
  createdAt: string
  lastOpenedAt: string | null
}

export interface NewProjectRecord {
  id: string
  name: string
  path: string
  createdAt: string
}

interface ProjectRow {
  id: string
  name: string
  path: string
  created_at: string
  last_opened_at: string | null
}

function fromRow(row: ProjectRow): StoredProject {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at
  }
}

export class ProjectRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(): StoredProject[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, path, created_at, last_opened_at
         FROM projects
         ORDER BY CASE WHEN last_opened_at IS NULL THEN 1 ELSE 0 END,
                  last_opened_at DESC,
                  created_at DESC,
                  name COLLATE NOCASE ASC`
      )
      .all() as unknown as ProjectRow[]

    return rows.map(fromRow)
  }

  findById(id: string): StoredProject | null {
    const row = this.db
      .prepare(
        `SELECT id, name, path, created_at, last_opened_at
         FROM projects WHERE id = ?`
      )
      .get(id) as unknown as ProjectRow | undefined

    return row ? fromRow(row) : null
  }

  findByPath(folderPath: string): StoredProject | null {
    const row = this.db
      .prepare(
        `SELECT id, name, path, created_at, last_opened_at
         FROM projects WHERE path = ? COLLATE NOCASE`
      )
      .get(folderPath) as unknown as ProjectRow | undefined

    return row ? fromRow(row) : null
  }

  insert(record: NewProjectRecord): StoredProject {
    this.db
      .prepare(
        `INSERT INTO projects (id, name, path, created_at, last_opened_at)
         VALUES (?, ?, ?, ?, NULL)`
      )
      .run(record.id, record.name, record.path, record.createdAt)

    return {
      id: record.id,
      name: record.name,
      path: record.path,
      createdAt: record.createdAt,
      lastOpenedAt: null
    }
  }

  updateLastOpened(id: string, openedAt: string): StoredProject | null {
    const result = this.db
      .prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?')
      .run(openedAt, id)

    if (Number(result.changes) === 0) {
      return null
    }

    return this.findById(id)
  }

  updatePath(id: string, newPath: string): StoredProject | null {
    const result = this.db
      .prepare('UPDATE projects SET path = ? WHERE id = ?')
      .run(newPath, id)

    if (Number(result.changes) === 0) {
      return null
    }

    return this.findById(id)
  }

  delete(id: string): boolean {
    const result = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }
}
