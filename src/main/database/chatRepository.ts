import type { DatabaseSync } from 'node:sqlite'
import type { TimelinePart } from '@shared/contracts'

export interface StoredChatSession {
  id: string
  projectId: string
  title: string
  agentId: string
  acpSessionId: string | null
  createdAt: string
  updatedAt: string
}

interface ChatSessionRow {
  id: string
  project_id: string
  title: string
  agent_id: string
  acp_session_id: string | null
  created_at: string
  updated_at: string
}

interface TimelinePartRow {
  id: string
  session_id: string
  seq: number
  kind: string
  payload: string
  created_at: string
  updated_at: string
}

function fromSessionRow(row: ChatSessionRow): StoredChatSession {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    agentId: row.agent_id,
    acpSessionId: row.acp_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export class ChatRepository {
  constructor(private readonly db: DatabaseSync) {}

  listSessions(projectId?: string): StoredChatSession[] {
    const rows = projectId
      ? (this.db
          .prepare(
            `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at
             FROM chat_sessions
             WHERE project_id = ?
             ORDER BY updated_at DESC, created_at DESC`
          )
          .all(projectId) as unknown as ChatSessionRow[])
      : (this.db
          .prepare(
            `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at
             FROM chat_sessions
             ORDER BY updated_at DESC, created_at DESC`
          )
          .all() as unknown as ChatSessionRow[])

    return rows.map(fromSessionRow)
  }

  findSession(id: string): StoredChatSession | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at
         FROM chat_sessions WHERE id = ?`
      )
      .get(id) as unknown as ChatSessionRow | undefined

    return row ? fromSessionRow(row) : null
  }

  insertSession(record: StoredChatSession): StoredChatSession {
    this.db
      .prepare(
        `INSERT INTO chat_sessions
           (id, project_id, title, agent_id, acp_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.projectId,
        record.title,
        record.agentId,
        record.acpSessionId,
        record.createdAt,
        record.updatedAt
      )
    return record
  }

  updateTitle(id: string, title: string, updatedAt: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?')
      .run(title, updatedAt, id)
  }

  updateAcpSessionId(id: string, acpSessionId: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET acp_session_id = ? WHERE id = ?')
      .run(acpSessionId, id)
  }

  touchSession(id: string, updatedAt: string): void {
    this.db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(updatedAt, id)
  }

  deleteSession(id: string): boolean {
    const result = this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }

  listParts(sessionId: string): TimelinePart[] {
    const rows = this.db
      .prepare(
        `SELECT id, session_id, seq, kind, payload, created_at, updated_at
         FROM timeline_parts
         WHERE session_id = ?
         ORDER BY seq ASC`
      )
      .all(sessionId) as unknown as TimelinePartRow[]

    const parts: TimelinePart[] = []
    for (const row of rows) {
      try {
        parts.push(JSON.parse(row.payload) as TimelinePart)
      } catch {
        // Ignore corrupted transcript rows rather than failing the whole chat.
      }
    }
    return parts
  }

  upsertPart(part: TimelinePart): void {
    this.db
      .prepare(
        `INSERT INTO timeline_parts
           (id, session_id, seq, kind, payload, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`
      )
      .run(
        part.id,
        part.sessionId,
        part.seq,
        part.kind,
        JSON.stringify(part),
        part.createdAt,
        part.updatedAt
      )
  }
}
