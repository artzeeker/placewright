import { useCallback, useEffect, useMemo, useState } from 'react'
import type { RoblueMcpServerStatus } from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'

type ClientTab = 'claude-desktop' | 'claude-code' | 'codex' | 'cursor'

const CLIENT_TABS: Array<{ id: ClientTab; label: string }> = [
  { id: 'claude-desktop', label: 'Claude Desktop' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor / Grok Build' }
]

function buildSnippet(
  tab: ClientTab,
  executablePath: string,
  tokenValue: string
): string {
  const escapedExe = executablePath.replace(/\\/g, '\\\\')
  switch (tab) {
    case 'claude-desktop':
    case 'cursor':
      return JSON.stringify(
        {
          mcpServers: {
            roblue: {
              command: executablePath,
              args: ['mcp'],
              env: { ROBLUE_MCP_TOKEN: tokenValue }
            }
          }
        },
        null,
        2
      )
    case 'claude-code':
      return `claude mcp add roblue -e ROBLUE_MCP_TOKEN="${tokenValue}" -- "${executablePath}" mcp`
    case 'codex':
      return [
        '[mcp_servers.roblue]',
        `command = "${escapedExe}"`,
        'args = ["mcp"]',
        '',
        '[mcp_servers.roblue.env]',
        `ROBLUE_MCP_TOKEN = "${tokenValue}"`
      ].join('\n')
  }
}

export function LocalMcpServerCard(): React.JSX.Element {
  const [status, setStatus] = useState<RoblueMcpServerStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [revealedToken, setRevealedToken] = useState<string | null>(null)
  const [tab, setTab] = useState<ClientTab>('claude-desktop')

  const refresh = useCallback(async (): Promise<void> => {
    const res = await window.roblue.roblueMcp.getStatus()
    if (res.ok) {
      setStatus(res.value)
    } else {
      setError(res.error)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const displayToken = revealedToken ?? (status?.maskedTokenHint || '<ROBLUE_MCP_TOKEN>')
  const snippetPreview = useMemo(
    () =>
      status
        ? buildSnippet(tab, status.executablePath, displayToken)
        : '',
    [tab, status, displayToken]
  )

  async function handleToggleEnabled(next: boolean): Promise<void> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.roblueMcp.setEnabled(next)
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value)
      setNotice(next ? 'Local MCP server enabled on loopback.' : 'Local MCP server stopped.')
    } finally {
      setBusy(false)
    }
  }

  async function handleRotateToken(): Promise<void> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.roblueMcp.rotateToken()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value.status)
      setRevealedToken(res.value.token)
      setNotice('Issued a new bearer token. Previous tokens are immediately invalid.')
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeToken(): Promise<void> {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.roblue.roblueMcp.revokeToken()
      if (!res.ok) {
        setError(res.error)
        return
      }
      setStatus(res.value)
      setRevealedToken(null)
      setNotice('Token revoked. Existing clients will receive 401 Unauthorized.')
    } finally {
      setBusy(false)
    }
  }

  async function handleCopySetup(): Promise<void> {
    if (!status) return
    setError(null)
    let tokenToCopy = revealedToken
    if (!tokenToCopy && status.hasToken) {
      const revealed = await window.roblue.roblueMcp.revealToken()
      if (revealed.ok && revealed.value) {
        tokenToCopy = revealed.value
      }
    }
    const text = buildSnippet(tab, status.executablePath, tokenToCopy ?? '<ROBLUE_MCP_TOKEN>')
    try {
      await navigator.clipboard.writeText(text)
      setNotice(`Copied ${CLIENT_TABS.find((t) => t.id === tab)?.label ?? 'client'} setup snippet.`)
    } catch {
      setError('Could not copy to clipboard.')
    }
  }

  async function handleDismissPlan(planId: string): Promise<void> {
    const res = await window.roblue.roblueMcp.dismissPlan(planId)
    if (res.ok) setStatus(res.value)
  }

  const pillTone = status?.listening
    ? status.hasToken
      ? 'success'
      : 'warning'
    : 'neutral'
  const pillLabel = status?.listening
    ? status.hasToken
      ? 'Listening (127.0.0.1)'
      : 'Token required'
    : 'Stopped'

  return (
    <div className="roblue-mcp-local" data-testid="roblue-mcp-server-card">
      <div className="roblue-mcp-local__head">
        <div>
          <h3>Local MCP Server (Connect Your AI)</h3>
          <p>
            Expose Roblue to Claude Desktop, Claude Code, Codex, or Cursor over loopback HTTP with
            a revocable token.
          </p>
        </div>
        <div className="roblue-mcp-local__controls">
          <StatusPill tone={pillTone}>{pillLabel}</StatusPill>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={busy || !status}
            onClick={() => void handleToggleEnabled(!status?.enabled)}
            data-testid="roblue-mcp-toggle"
          >
            {status?.enabled ? 'Disable' : 'Enable'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="notice notice--info" role="status">
          <Icon name="info" size={14} />
          <span>{notice}</span>
        </div>
      ) : null}

      <div className="roblue-mcp-local__token-row">
        <span className="roblue-mcp-local__meta">
          Bearer token:{' '}
          <code>{status?.hasToken ? (revealedToken ?? status.maskedTokenHint) : 'Not generated'}</code>
        </span>
        <div className="roblue-mcp-local__controls">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={busy || !status?.encryptionAvailable}
            onClick={() => void handleRotateToken()}
            data-testid="roblue-mcp-rotate"
          >
            {status?.hasToken ? 'Rotate token' : 'Generate token'}
          </button>
          {status?.hasToken ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={busy}
              onClick={() => void handleRevokeToken()}
              data-testid="roblue-mcp-revoke"
            >
              Revoke
            </button>
          ) : null}
        </div>
      </div>

      {status?.lastCall ? (
        <p className="roblue-mcp-local__meta">
          Last call: <code>{status.lastCall.toolName}</code> ·{' '}
          {status.lastCall.ok ? 'OK' : `Error (${status.lastCall.errorCode ?? 'FAIL'})`} ·{' '}
          {new Date(status.lastCall.timestamp).toLocaleTimeString()}
        </p>
      ) : null}

      <div className="roblue-mcp-local__tabs" role="tablist" aria-label="External MCP clients">
        {CLIENT_TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            className={`workspace-seg-btn ${tab === entry.id ? 'is-active' : ''}`}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={!status}
          onClick={() => void handleCopySetup()}
          data-testid="roblue-mcp-copy"
        >
          Copy setup
        </button>
      </div>
      <pre className="roblue-mcp-local__snippet">{snippetPreview}</pre>

      {status && status.submittedPlans.length > 0 ? (
        <div className="roblue-mcp-local__plans">
          <h4>Submitted Build Plans ({status.submittedPlans.length})</h4>
          {status.submittedPlans.map((plan) => (
            <div key={plan.id} className="roblue-mcp-local__plan">
              <div className="roblue-mcp-local__head">
                <strong>{plan.title}</strong>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => void handleDismissPlan(plan.id)}
                >
                  Dismiss
                </button>
              </div>
              <p>{plan.summary}</p>
              {plan.steps.length > 0 ? (
                <ul>
                  {plan.steps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
