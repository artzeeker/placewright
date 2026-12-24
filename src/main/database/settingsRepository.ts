import type { DatabaseSync } from 'node:sqlite'

interface SettingRow {
  key: string
  value: string
}

export class SettingsRepository {
  constructor(private readonly db: DatabaseSync) {}

  getAll(): Map<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as unknown as SettingRow[]
    return new Map(rows.map((row) => [row.key, row.value]))
  }

  get(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row?.value
  }

  set(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value)
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  }
}
