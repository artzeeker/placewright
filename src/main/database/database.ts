import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface Migration {
  version: number
  name: string
  sql: string
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'projects_and_settings',
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL COLLATE NOCASE UNIQUE,
        created_at TEXT NOT NULL,
        last_opened_at TEXT
      );

      CREATE INDEX idx_projects_last_opened ON projects (last_opened_at);

      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `
  },
  {
    version: 2,
    name: 'chat_sessions_and_timeline',
    sql: `
      CREATE TABLE chat_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        acp_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_chat_sessions_project_updated
        ON chat_sessions (project_id, updated_at DESC);

      CREATE TABLE timeline_parts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
        UNIQUE (session_id, seq)
      );

      CREATE INDEX idx_timeline_parts_session_seq
        ON timeline_parts (session_id, seq);
    `
  },
  {
    version: 3,
    name: 'chat_pins_and_permission_audit',
    sql: `
      ALTER TABLE chat_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE permission_audit (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        permission_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        title TEXT NOT NULL,
        decision TEXT NOT NULL,
        scope TEXT NOT NULL,
        selected_option_id TEXT,
        selected_option_name TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_permission_audit_project_created
        ON permission_audit (project_id, created_at DESC);
    `
  },
  {
    version: 4,
    name: 'mcp_servers_registry',
    sql: `
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        transport TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_json TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        headers_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX idx_mcp_servers_created ON mcp_servers (created_at ASC);
    `
  }
]

export class AppDatabase {
  readonly connection: DatabaseSync

  constructor(filePath: string) {
    if (filePath !== ':memory:') {
      mkdirSync(dirname(filePath), { recursive: true })
    }

    this.connection = new DatabaseSync(filePath)

    if (filePath !== ':memory:') {
      this.connection.exec('PRAGMA journal_mode = WAL;')
    }

    this.connection.exec('PRAGMA foreign_keys = ON;')
    this.connection.exec('PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  get schemaVersion(): number {
    const row = this.connection.prepare('PRAGMA user_version').get() as
      | { user_version?: number }
      | undefined
    return Number(row?.user_version ?? 0)
  }

  private migrate(): void {
    let currentVersion = this.schemaVersion

    for (const migration of MIGRATIONS) {
      if (migration.version <= currentVersion) {
        continue
      }

      this.connection.exec('BEGIN IMMEDIATE')
      try {
        this.connection.exec(migration.sql)
        this.connection.exec(`PRAGMA user_version = ${Math.trunc(migration.version)}`)
        this.connection.exec('COMMIT')
        currentVersion = migration.version
      } catch (error) {
        this.connection.exec('ROLLBACK')
        throw error
      }
    }
  }

  close(): void {
    this.connection.close()
  }
}
