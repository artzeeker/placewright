import type { DatabaseSync } from 'node:sqlite'
import { isMcpTransport, type McpKeyValue, type McpTransport } from '@shared/contracts'

export interface StoredMcpServer {
  id: string
  name: string
  transport: McpTransport
  enabled: boolean
  command: string | null
  args: string[]
  env: McpKeyValue[]
  url: string | null
  headers: McpKeyValue[]
  createdAt: string
  updatedAt: string
}

interface McpServerRow {
  id: string
  name: string
  transport: string
  enabled: number
  command: string | null
  args_json: string
  env_json: string
  url: string | null
  headers_json: string
  created_at: string
  updated_at: string
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function parseKeyValueArray(raw: string): McpKeyValue[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    const result: McpKeyValue[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      if (typeof record.name === 'string' && typeof record.value === 'string') {
        result.push({ name: record.name, value: record.value })
      }
    }
    return result
  } catch {
    return []
  }
}

function mapRow(row: McpServerRow): StoredMcpServer {
  return {
    id: row.id,
    name: row.name,
    transport: isMcpTransport(row.transport) ? row.transport : 'stdio',
    enabled: row.enabled !== 0,
    command: row.command ?? null,
    args: parseStringArray(row.args_json),
    env: parseKeyValueArray(row.env_json),
    url: row.url ?? null,
    headers: parseKeyValueArray(row.headers_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export class McpRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(): StoredMcpServer[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, transport, enabled, command, args_json, env_json, url, headers_json, created_at, updated_at
         FROM mcp_servers
         ORDER BY created_at ASC, name ASC`
      )
      .all() as unknown as McpServerRow[]
    return rows.map(mapRow)
  }

  findById(id: string): StoredMcpServer | null {
    const row = this.db
      .prepare(
        `SELECT id, name, transport, enabled, command, args_json, env_json, url, headers_json, created_at, updated_at
         FROM mcp_servers
         WHERE id = ?`
      )
      .get(id) as McpServerRow | undefined
    return row ? mapRow(row) : null
  }

  findByName(name: string): StoredMcpServer | null {
    const row = this.db
      .prepare(
        `SELECT id, name, transport, enabled, command, args_json, env_json, url, headers_json, created_at, updated_at
         FROM mcp_servers
         WHERE name = ? COLLATE NOCASE`
      )
      .get(name) as McpServerRow | undefined
    return row ? mapRow(row) : null
  }

  insert(record: StoredMcpServer): void {
    this.db
      .prepare(
        `INSERT INTO mcp_servers
           (id, name, transport, enabled, command, args_json, env_json, url, headers_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.name,
        record.transport,
        record.enabled ? 1 : 0,
        record.command,
        JSON.stringify(record.args),
        JSON.stringify(record.env),
        record.url,
        JSON.stringify(record.headers),
        record.createdAt,
        record.updatedAt
      )
  }

  update(record: StoredMcpServer): void {
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET name = ?,
             transport = ?,
             enabled = ?,
             command = ?,
             args_json = ?,
             env_json = ?,
             url = ?,
             headers_json = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        record.name,
        record.transport,
        record.enabled ? 1 : 0,
        record.command,
        JSON.stringify(record.args),
        JSON.stringify(record.env),
        record.url,
        JSON.stringify(record.headers),
        record.updatedAt,
        record.id
      )
  }

  setEnabled(id: string, enabled: boolean, updatedAt: string): void {
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(enabled ? 1 : 0, updatedAt, id)
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id)
  }
}
