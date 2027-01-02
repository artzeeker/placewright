import type { DatabaseSync } from 'node:sqlite'
import {
  isChatPermissionMode,
  type ChangesPart,
  type ChatPermissionMode,
  type PermissionAuditEntry,
  type TimelinePart
} from '@shared/contracts'

export interface StoredChatSession {
  id: string
  projectId: string
  title: string
  agentId: string
  acpSessionId: string | null
  createdAt: string
  updatedAt: string
  pinned: boolean
  hasMessages?: boolean
  permissionMode?: ChatPermissionMode
  modelId?: string | null
  effort?: string | null
}

export interface ProjectChangeRecord {
  sessionId: string
  sessionTitle: string
  part: ChangesPart
}

interface ChatSessionRow {
  id: string
  project_id: string
  title: string
  agent_id: string
  acp_session_id: string | null
  created_at: string
  updated_at: string
  pinned: number
  has_messages?: number
  permission_mode?: string | null
  model_id?: string | null
  effort?: string | null
}

interface PermissionAuditRow {
  id: string
  project_id: string
  session_id: string
  permission_id: string
  tool_call_id: string
  title: string
  decision: string
  scope: string
  selected_option_id: string | null
  selected_option_name: string | null
  created_at: string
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
    updatedAt: row.updated_at,
    pinned: Number(row.pinned) === 1,
    hasMessages: Number(row.has_messages ?? 0) === 1,
    permissionMode: isChatPermissionMode(row.permission_mode)
      ? row.permission_mode
      : 'ask',
    modelId: typeof row.model_id === 'string' && row.model_id.trim() ? row.model_id.trim() : null,
    effort: typeof row.effort === 'string' && row.effort.trim() ? row.effort.trim() : null
  }
}

function fromPermissionAuditRow(row: PermissionAuditRow): PermissionAuditEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    permissionId: row.permission_id,
    toolCallId: row.tool_call_id,
    title: row.title,
    decision: row.decision as PermissionAuditEntry['decision'],
    scope: row.scope as PermissionAuditEntry['scope'],
    selectedOptionId: row.selected_option_id,
    selectedOptionName: row.selected_option_name,
    createdAt: row.created_at
  }
}

export class ChatRepository {
  constructor(private readonly db: DatabaseSync) {}

  listSessions(projectId?: string): StoredChatSession[] {
    const rows = projectId
      ? (this.db
          .prepare(
            `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at, pinned, permission_mode, model_id, effort,
                    EXISTS(SELECT 1 FROM timeline_parts p WHERE p.session_id = chat_sessions.id) AS has_messages
             FROM chat_sessions
             WHERE project_id = ?
             ORDER BY pinned DESC, updated_at DESC, created_at DESC`
          )
          .all(projectId) as unknown as ChatSessionRow[])
      : (this.db
          .prepare(
            `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at, pinned, permission_mode, model_id, effort,
                    EXISTS(SELECT 1 FROM timeline_parts p WHERE p.session_id = chat_sessions.id) AS has_messages
             FROM chat_sessions
             ORDER BY pinned DESC, updated_at DESC, created_at DESC`
          )
          .all() as unknown as ChatSessionRow[])

    return rows.map(fromSessionRow)
  }

  findSession(id: string): StoredChatSession | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, title, agent_id, acp_session_id, created_at, updated_at, pinned, permission_mode, model_id, effort,
                EXISTS(SELECT 1 FROM timeline_parts p WHERE p.session_id = chat_sessions.id) AS has_messages
         FROM chat_sessions WHERE id = ?`
      )
      .get(id) as unknown as ChatSessionRow | undefined

    return row ? fromSessionRow(row) : null
  }

  insertSession(record: StoredChatSession): StoredChatSession {
    const permissionMode: ChatPermissionMode = isChatPermissionMode(record.permissionMode)
      ? record.permissionMode
      : 'ask'
    const modelId =
      typeof record.modelId === 'string' && record.modelId.trim()
        ? record.modelId.trim()
        : null
    const effort =
      typeof record.effort === 'string' && record.effort.trim()
        ? record.effort.trim()
        : null
    this.db
      .prepare(
        `INSERT INTO chat_sessions
           (id, project_id, title, agent_id, acp_session_id, created_at, updated_at, pinned, permission_mode, model_id, effort)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.projectId,
        record.title,
        record.agentId,
        record.acpSessionId,
        record.createdAt,
        record.updatedAt,
        record.pinned ? 1 : 0,
        permissionMode,
        modelId,
        effort
      )
    return { ...record, permissionMode, modelId, effort }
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

  clearAcpSessionId(id: string, updatedAt: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET acp_session_id = NULL, updated_at = ? WHERE id = ?')
      .run(updatedAt, id)
  }

  deletePartsFromSeq(sessionId: string, minSeq: number): number {
    const result = this.db
      .prepare('DELETE FROM timeline_parts WHERE session_id = ? AND seq >= ?')
      .run(sessionId, minSeq)
    return Number(result.changes)
  }

  updateSessionTitle(id: string, title: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET title = ? WHERE id = ?')
      .run(title, id)
  }

  setSessionPinned(id: string, pinned: boolean): void {
    this.db
      .prepare('UPDATE chat_sessions SET pinned = ? WHERE id = ?')
      .run(pinned ? 1 : 0, id)
  }

  updateSessionPermissionMode(id: string, permissionMode: ChatPermissionMode): void {
    this.db
      .prepare('UPDATE chat_sessions SET permission_mode = ? WHERE id = ?')
      .run(permissionMode, id)
  }

  updateSessionModelId(id: string, modelId: string | null): void {
    const cleaned = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : null
    this.db
      .prepare('UPDATE chat_sessions SET model_id = ? WHERE id = ?')
      .run(cleaned, id)
  }

  updateSessionEffort(id: string, effort: string | null): void {
    const cleaned = typeof effort === 'string' && effort.trim() ? effort.trim() : null
    this.db
      .prepare('UPDATE chat_sessions SET effort = ? WHERE id = ?')
      .run(cleaned, id)
  }

  updateSessionAgentConfig(
    id: string,
    agentId: string,
    modelId: string | null,
    effort: string | null
  ): void {
    const cleanedModel = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : null
    const cleanedEffort = typeof effort === 'string' && effort.trim() ? effort.trim() : null
    this.db
      .prepare('UPDATE chat_sessions SET agent_id = ?, model_id = ?, effort = ? WHERE id = ?')
      .run(agentId, cleanedModel, cleanedEffort, id)
  }

  insertPermissionAudit(entry: PermissionAuditEntry): void {
    this.db
      .prepare(
        `INSERT INTO permission_audit
           (id, project_id, session_id, permission_id, tool_call_id, title,
            decision, scope, selected_option_id, selected_option_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.projectId,
        entry.sessionId,
        entry.permissionId,
        entry.toolCallId,
        entry.title,
        entry.decision,
        entry.scope,
        entry.selectedOptionId,
        entry.selectedOptionName,
        entry.createdAt
      )
  }

  listPermissionAudit(projectId: string, limit = 100): PermissionAuditEntry[] {
    const safeLimit = Number.isFinite(limit)
      ? Math.min(1000, Math.max(1, Math.trunc(limit)))
      : 100
    const rows = this.db
      .prepare(
        `SELECT id, project_id, session_id, permission_id, tool_call_id, title,
                decision, scope, selected_option_id, selected_option_name, created_at
         FROM permission_audit
         WHERE project_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(projectId, safeLimit) as unknown as PermissionAuditRow[]

    return rows.map(fromPermissionAuditRow)
  }

  getNextSeq(sessionId: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
         FROM timeline_parts
         WHERE session_id = ?`
      )
      .get(sessionId) as { next_seq: number } | undefined
    return Number(row?.next_seq ?? 1)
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

  upsertPartsBatch(parts: TimelinePart[]): void {
    if (parts.length === 0) {
      return
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const statement = this.db.prepare(
        `INSERT INTO timeline_parts
           (id, session_id, seq, kind, payload, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload = excluded.payload,
           updated_at = excluded.updated_at`
      )
      for (const part of parts) {
        statement.run(
          part.id,
          part.sessionId,
          part.seq,
          part.kind,
          JSON.stringify(part),
          part.createdAt,
          part.updatedAt
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // The transaction may already have been rolled back by SQLite.
      }
      throw error
    }
  }

  listChangesByProject(projectId: string): ProjectChangeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT cs.id AS session_id, cs.title AS session_title, tp.payload AS payload
         FROM timeline_parts tp
         INNER JOIN chat_sessions cs ON cs.id = tp.session_id
         WHERE cs.project_id = ? AND tp.kind = 'changes'
         ORDER BY tp.created_at DESC, tp.seq DESC`
      )
      .all(projectId) as unknown as Array<{
      session_id: string
      session_title: string
      payload: string
    }>

    const entries: ProjectChangeRecord[] = []
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload) as TimelinePart
        if (
          parsed &&
          parsed.kind === 'changes' &&
          parsed.sessionId === row.session_id &&
          Array.isArray(parsed.files)
        ) {
          entries.push({
            sessionId: row.session_id,
            sessionTitle: row.session_title,
            part: parsed
          })
        }
      } catch {
        // Ignore corrupted transcript rows rather than failing the review list.
      }
    }
    return entries
  }

  listActiveChangeTurnIds(): string[] {
    const rows = this.db
      .prepare(`SELECT payload FROM timeline_parts WHERE kind = 'changes'`)
      .all() as unknown as Array<{ payload: string }>

    const turnIds: string[] = []
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload) as Partial<ChangesPart>
        const hasSnapshotDir =
          typeof parsed.snapshotDir === 'string' && parsed.snapshotDir.length > 0
        const hasQaImages = Boolean(
          parsed.qaReport?.beforeScreenshotPath || parsed.qaReport?.afterScreenshotPath
        )
        if (
          parsed &&
          parsed.kind === 'changes' &&
          typeof parsed.turnId === 'string' &&
          (hasSnapshotDir || hasQaImages)
        ) {
          turnIds.push(parsed.turnId)
        }
      } catch {
        // Ignore corrupted rows.
      }
    }
    return turnIds
  }
}
