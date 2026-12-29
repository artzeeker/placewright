import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AuditCategory,
  AuditFinding,
  AuditScanResult,
  AuditSeverity,
  Project
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'

interface AuditPanelProps {
  project: Project
  scopedPaths?: string[] | null
  onClearScope?: () => void
  onOpenLocation: (relativePath: string, line: number, column: number) => void
  onSendToChat: (prompt: string) => void
}

const SEVERITIES: Array<AuditSeverity | 'all'> = ['all', 'critical', 'warning', 'info']
const CATEGORIES: Array<AuditCategory | 'all'> = [
  'all',
  'security',
  'persistence',
  'memory',
  'ui',
  'reliability'
]

function severityTone(severity: AuditSeverity): Tone {
  if (severity === 'critical') return 'danger'
  if (severity === 'warning') return 'warning'
  return 'neutral'
}

export function AuditPanel({
  project,
  scopedPaths = null,
  onClearScope,
  onOpenLocation,
  onSendToChat
}: AuditPanelProps): React.JSX.Element {
  const [result, setResult] = useState<AuditScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [buildingPrompt, setBuildingPrompt] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [severityFilter, setSeverityFilter] = useState<AuditSeverity | 'all'>('all')
  const [categoryFilter, setCategoryFilter] = useState<AuditCategory | 'all'>('all')

  const runScan = useCallback(
    async (paths?: string[] | null): Promise<void> => {
      setScanning(true)
      setError(null)
      try {
        const res = await window.roblue.audit.scan({
          projectId: project.id,
          ...(paths && paths.length > 0 ? { paths } : {})
        })
        if (!res.ok) {
          setError(res.error)
          return
        }
        setResult(res.value)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Static audit failed.')
      } finally {
        setScanning(false)
      }
    },
    [project.id]
  )

  useEffect(() => {
    setResult(null)
    setError(null)
    if (scopedPaths && scopedPaths.length > 0) {
      void runScan(scopedPaths)
    }
  }, [project.id, scopedPaths, runScan])

  const filteredFindings = useMemo(() => {
    const list = result?.findings ?? []
    return list.filter((finding) => {
      if (severityFilter !== 'all' && finding.severity !== severityFilter) return false
      if (categoryFilter !== 'all' && finding.category !== categoryFilter) return false
      return true
    })
  }, [result, severityFilter, categoryFilter])

  const handleFixInChat = (finding: AuditFinding): void => {
    const prompt = [
      `Fix this Roblox audit finding in \`${finding.filePath}\` (line ${finding.line}):`,
      `- Rule: ${finding.ruleId} (${finding.severity}, ${finding.category})`,
      `- Issue: ${finding.message}`,
      `- Snippet: \`${finding.snippet}\``,
      `- Guidance: ${finding.remediation}`
    ].join('\n')
    onSendToChat(prompt)
  }

  const handleDeepAiReview = async (): Promise<void> => {
    if (!result || filteredFindings.length === 0 || buildingPrompt) return
    setBuildingPrompt(true)
    setError(null)
    try {
      const res = await window.roblue.audit.buildAiPrompt({
        projectId: project.id,
        findings: filteredFindings,
        maxFiles: 5
      })
      if (!res.ok) {
        setError(res.error)
        return
      }
      onSendToChat(res.value.prompt)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not build AI review prompt.')
    } finally {
      setBuildingPrompt(false)
    }
  }

  return (
    <div className="audit-panel" data-testid="audit-panel">
      <div className="audit-head">
        <div className="audit-actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={scanning}
            onClick={() => {
              onClearScope?.()
              void runScan(null)
            }}
            data-testid="audit-scan-btn"
          >
            <Icon name="shield" size={12} />
            {scanning ? 'Scanning…' : 'Scan Project'}
          </button>
          {scopedPaths && scopedPaths.length > 0 ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={scanning}
              onClick={() => void runScan(scopedPaths)}
            >
              Scan Changed ({scopedPaths.length})
            </button>
          ) : null}
          {result && filteredFindings.length > 0 ? (
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={buildingPrompt}
              onClick={() => void handleDeepAiReview()}
              data-testid="audit-ai-review-btn"
              title="Build a secret-redacted deep review prompt in Chat"
            >
              <Icon name="sparkles" size={12} />
              Deep AI Review
            </button>
          ) : null}
        </div>

        {result ? (
          <div className="audit-kpis">
            <StatusPill tone="danger">{`Critical: ${result.counts.critical}`}</StatusPill>
            <StatusPill tone="warning">{`Warning: ${result.counts.warning}`}</StatusPill>
            <StatusPill tone="neutral">{`Info: ${result.counts.info}`}</StatusPill>
            <span className="audit-meta">
              {result.scannedFiles} file(s) · {result.durationMs}ms
            </span>
          </div>
        ) : null}
      </div>

      <div className="audit-filters">
        <select
          className="assets-select audit-select"
          aria-label="Filter audit severity"
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value as AuditSeverity | 'all')}
        >
          {SEVERITIES.map((sev) => (
            <option key={sev} value={sev}>
              {sev === 'all' ? 'All severities' : sev}
            </option>
          ))}
        </select>
        <select
          className="assets-select audit-select"
          aria-label="Filter audit category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as AuditCategory | 'all')}
        >
          {CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat === 'all' ? 'All categories' : cat}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="audit-list">
        {!result ? (
          <p className="audit-empty">
            Run an offline Luau check for unvalidated remotes, unsafe DataStore calls,
            connection leaks, missing WaitForChild timeouts, and Offset root UI.
          </p>
        ) : filteredFindings.length === 0 ? (
          <p className="audit-empty">No findings match the current filter.</p>
        ) : (
          filteredFindings.map((finding) => (
            <details key={finding.id} className="audit-card" open={finding.severity === 'critical'}>
              <summary className="audit-card__head">
                <StatusPill tone={severityTone(finding.severity)}>
                  {finding.severity}
                </StatusPill>
                <span className="audit-card__rule">{finding.ruleId}</span>
                <span className="audit-card__loc">
                  {finding.filePath}:{finding.line}
                </span>
              </summary>
              <div className="audit-card__body">
                <p>{finding.message}</p>
                <code className="audit-card__snippet">{finding.snippet}</code>
                <p className="audit-card__remediation">{finding.remediation}</p>
                <div className="audit-card__actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() =>
                      onOpenLocation(finding.filePath, finding.line, finding.column)
                    }
                  >
                    <Icon name="code" size={12} />
                    Open in Editor
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => handleFixInChat(finding)}
                  >
                    <Icon name="message" size={12} />
                    Fix in Chat
                  </button>
                </div>
              </div>
            </details>
          ))
        )}
      </div>
    </div>
  )
}
