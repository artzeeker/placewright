import { useEffect, useRef, useState } from 'react'
import {
  BUILTIN_ROBLOX_MCP_ID,
  type McpProbeResult,
  type McpServerView
} from '@shared/contracts'
import { pushToast } from '../lib/toast'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import '../styles/environment.css'

interface McpDialogProps {
  servers: McpServerView[]
  onClose: () => void
  onRefresh: (refresh?: boolean) => Promise<void>
  onOpenSettings: () => void
}

function statusMeta(status: McpServerView['status']): {
  label: string
  tone: Tone
  dot: Tone
  modifier: 'ready' | 'missing' | 'broken' | 'disabled'
} {
  switch (status) {
    case 'ready':
      return { label: 'Ready', tone: 'success', dot: 'success', modifier: 'ready' }
    case 'missing':
      return { label: 'Missing', tone: 'warning', dot: 'warning', modifier: 'missing' }
    case 'broken':
      return { label: 'Problem', tone: 'danger', dot: 'danger', modifier: 'broken' }
    case 'disabled':
    default:
      return { label: 'Disabled', tone: 'neutral', dot: 'neutral', modifier: 'disabled' }
  }
}

function serverCommandPreview(server: McpServerView): string {
  if (server.transport === 'stdio') {
    const cmd = server.command ?? server.resolvedCommand ?? 'Not detected'
    return server.args.length > 0 ? `${cmd} ${server.args.join(' ')}` : cmd
  }
  return server.url ?? '—'
}

export function McpDialog({
  servers,
  onClose,
  onRefresh,
  onOpenSettings
}: McpDialogProps): React.JSX.Element {
  const [refreshing, setRefreshing] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({})
  const closeRef = useRef<HTMLButtonElement>(null)
  const busy = refreshing || togglingId !== null || probingId !== null
  const busyRef = useRef(busy)
  busyRef.current = busy

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  async function handleRefresh(): Promise<void> {
    if (busy) return
    setRefreshing(true)
    try {
      await onRefresh(true)
    } catch (caught) {
      pushToast({
        message: caught instanceof Error ? caught.message : 'Could not refresh MCP servers.',
        tone: 'danger'
      })
    } finally {
      setRefreshing(false)
    }
  }

  async function handleToggle(server: McpServerView, enabled: boolean): Promise<void> {
    if (busy || server.required) return
    setTogglingId(server.id)
    try {
      const result = await window.roblue.mcp.setEnabled(server.id, enabled)
      if (!result.ok) {
        pushToast({ message: result.error, tone: 'danger' })
        return
      }
      await onRefresh(false)
    } catch (caught) {
      pushToast({
        message: caught instanceof Error ? caught.message : 'Could not update MCP server.',
        tone: 'danger'
      })
    } finally {
      setTogglingId(null)
    }
  }

  async function handleProbe(server: McpServerView): Promise<void> {
    if (busy || !server.enabled) return
    setProbingId(server.id)
    try {
      const result = await window.roblue.mcp.probe(server.id)
      if (!result.ok) {
        pushToast({ message: result.error, tone: 'danger' })
        return
      }
      setProbeResults((prev) => ({ ...prev, [server.id]: result.value }))
      await onRefresh(false).catch(() => undefined)
    } catch (caught) {
      pushToast({
        message: caught instanceof Error ? caught.message : 'Could not probe MCP server.',
        tone: 'danger'
      })
    } finally {
      setProbingId(null)
    }
  }

  const readyCount = servers.filter((server) => server.enabled && server.status === 'ready').length
  const problemCount = servers.filter(
    (server) => server.enabled && (server.status === 'missing' || server.status === 'broken')
  ).length
  const robloxMissing = servers.some(
    (server) => server.id === BUILTIN_ROBLOX_MCP_ID && server.status !== 'ready'
  )

  const overallWarning = robloxMissing || problemCount > 0
  const overallTitle = robloxMissing
    ? 'Required Roblox Studio MCP needs attention'
    : problemCount > 0
      ? `${problemCount} MCP server${problemCount === 1 ? '' : 's'} need attention`
      : readyCount > 0
        ? `${readyCount} active MCP server${readyCount === 1 ? '' : 's'} ready`
        : 'No active MCP servers'

  return (
    <div
      className="environment-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose()
        }
      }}
    >
      <section
        className="environment-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-dialog-title"
        data-testid="mcp-dialog"
        tabIndex={-1}
      >
        <header className="environment-dialog__head">
          <div className="environment-dialog__icon" aria-hidden="true">
            <Icon name="plug" size={20} />
          </div>
          <div className="environment-dialog__titles">
            <p className="eyebrow">Model Context Protocol</p>
            <h2 id="mcp-dialog-title">MCP Servers</h2>
            <p className="environment-dialog__subtitle">
              Inspect, test, or toggle the MCP servers shared across every agent session.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn environment-dialog__close"
            aria-label="Close MCP dialog"
            title="Close"
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="environment-dialog__body">
          <div
            className={`notice ${
              overallWarning ? 'notice--warning' : 'notice--info'
            } environment-overall`}
            role="status"
            data-testid="mcp-dialog-overall"
          >
            <Icon name={overallWarning ? 'alert' : 'check'} size={16} />
            <div>
              <strong>{overallTitle}</strong>
              <p>Enabled MCP servers are attached to every agent session across Roblue.</p>
            </div>
          </div>

          <div className="environment-actions">
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => void handleRefresh()}
              disabled={busy}
              data-testid="mcp-dialog-refresh"
            >
              <Icon name="refresh" size={14} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--small"
              onClick={onOpenSettings}
              disabled={busy}
              data-testid="mcp-dialog-open-settings"
            >
              <Icon name="settings" size={14} />
              Open MCP Settings
            </button>
          </div>

          <section className="environment-section">
            <h3>Configured servers ({servers.length})</h3>
            {servers.length === 0 ? (
              <div className="notice notice--info">
                <Icon name="info" size={15} />
                <span>
                  No MCP servers configured yet. Open MCP Settings to add a server or enable a
                  preset.
                </span>
              </div>
            ) : (
              <div className="environment-tool-list">
                {servers.map((server) => {
                  const meta = statusMeta(server.status)
                  const probe = probeResults[server.id] ?? server.lastProbe
                  const label = server.displayName || server.name
                  const preview = serverCommandPreview(server)
                  const isProbing = probingId === server.id
                  return (
                    <div
                      key={server.id}
                      className={`env-tool env-tool--${meta.modifier}`}
                      data-testid={`mcp-dialog-server-${server.id}`}
                    >
                      <span
                        className={`status-dot status-dot--${meta.dot} env-tool__dot`}
                        aria-hidden="true"
                      />
                      <div className="env-tool__main">
                        <div className="env-tool__title">
                          <strong>{label}</strong>
                          {server.required ? (
                            <span className="env-tag env-tag--required">Required</span>
                          ) : null}
                          {server.builtIn ? (
                            <span className="env-tag env-tag--optional">Built-in</span>
                          ) : null}
                          <span className="env-tag env-tag--optional">
                            {server.transport.toUpperCase()}
                          </span>
                          <StatusPill tone={meta.tone} dot>
                            {meta.label}
                          </StatusPill>
                        </div>
                        <div className="env-tool__meta">
                          <code title={preview}>{preview}</code>
                        </div>
                        {server.statusMessage ? (
                          <p className="env-tool__message">{server.statusMessage}</p>
                        ) : null}
                        {probe ? (
                          <div
                            className={`mcp-dialog__probe${
                              probe.ok ? '' : ' mcp-dialog__probe--error'
                            }`}
                            data-testid={`mcp-dialog-probe-${server.id}`}
                          >
                            <Icon name={probe.ok ? 'check' : 'alert'} size={12} />
                            {probe.ok ? (
                              <>
                                <span>
                                  {probe.toolCount} tool{probe.toolCount === 1 ? '' : 's'}
                                </span>
                                {probe.tools.length > 0 ? (
                                  <div className="mcp-dialog__tools">
                                    {probe.tools.slice(0, 5).map((tool) => (
                                      <code key={tool.name} className="mcp-dialog__tool-chip">
                                        {tool.name}
                                      </code>
                                    ))}
                                    {probe.tools.length > 5 ? (
                                      <span className="mcp-dialog__more">
                                        +{probe.tools.length - 5} more
                                      </span>
                                    ) : null}
                                  </div>
                                ) : null}
                              </>
                            ) : (
                              <span>{probe.error ?? 'Probe failed'}</span>
                            )}
                          </div>
                        ) : null}
                      </div>
                      <div className="env-tool__actions mcp-dialog__row-actions">
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() => void handleProbe(server)}
                          disabled={busy || !server.enabled}
                          data-testid={`mcp-dialog-test-${server.id}`}
                        >
                          {isProbing ? 'Testing…' : 'Test'}
                        </button>
                        <label className="mcp-dialog__toggle">
                          <input
                            type="checkbox"
                            checked={server.enabled}
                            disabled={server.required || busy}
                            aria-label={`Enable ${label}`}
                            onChange={(event) => void handleToggle(server, event.target.checked)}
                          />
                        </label>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <footer className="environment-dialog__footer">
          <span className="environment-dialog__footer-note">
            Add custom servers, presets, or configure local MCP bridge in Settings → MCP &amp;
            Cloud.
          </span>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={busy}
          >
            Close
          </button>
        </footer>
      </section>
    </div>
  )
}
