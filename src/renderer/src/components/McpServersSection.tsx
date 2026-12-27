import { useEffect, useState } from 'react'
import {
  MCP_TRANSPORTS,
  type McpKeyValue,
  type McpPresetSummary,
  type McpProbeResult,
  type McpServerInput,
  type McpServerView,
  type McpTransport,
  type NodeRuntimeStatus
} from '@shared/contracts'
import { useConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { InfoTip } from './InfoTip'
import { StatusPill, type Tone } from './StatusPill'

interface McpServersSectionProps {
  servers: McpServerView[]
  loading?: boolean
  busyAction?: string | null
  onRefresh: (refresh?: boolean) => Promise<void>
  onServersChanged: () => Promise<void>
  onOpenSetupWizard?: () => void
}

interface EditorState {
  mode: 'create' | 'edit'
  serverId: string | null
  name: string
  transport: McpTransport
  enabled: boolean
  command: string
  argsText: string
  env: McpKeyValue[]
  url: string
  headers: McpKeyValue[]
}

const EMPTY_EDITOR: EditorState = {
  mode: 'create',
  serverId: null,
  name: '',
  transport: 'stdio',
  enabled: true,
  command: '',
  argsText: '',
  env: [],
  url: '',
  headers: []
}

function statusMeta(status: McpServerView['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'ready':
      return { label: 'Ready', tone: 'success' }
    case 'missing':
      return { label: 'Missing', tone: 'warning' }
    case 'broken':
      return { label: 'Problem', tone: 'danger' }
    case 'disabled':
    default:
      return { label: 'Disabled', tone: 'neutral' }
  }
}

function isSensitiveEnvKey(name: string): boolean {
  return /token|secret|key|password|auth/i.test(name)
}

function isSensitiveHeaderKey(name: string): boolean {
  return /authorization|token|key|secret|cookie/i.test(name)
}

function serverCommandPreview(server: McpServerView): string {
  if (server.transport === 'stdio') {
    const cmd = server.command ?? server.resolvedCommand ?? 'Not detected'
    return server.args.length > 0 ? `${cmd} ${server.args.join(' ')}` : cmd
  }
  return server.url ?? '—'
}

function editorFromServer(server: McpServerView): EditorState {
  return {
    mode: 'edit',
    serverId: server.id,
    name: server.name,
    transport: server.transport,
    enabled: server.enabled,
    command: server.command ?? '',
    argsText: server.args.join('\n'),
    env: server.env.map((entry) => ({ ...entry })),
    url: server.url ?? '',
    headers: server.headers.map((entry) => ({ ...entry }))
  }
}

export function McpServersSection({
  servers,
  loading = false,
  busyAction = null,
  onRefresh,
  onServersChanged,
  onOpenSetupWizard
}: McpServersSectionProps) {
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [probingId, setProbingId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({})
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [presets, setPresets] = useState<McpPresetSummary[]>([])
  const [enablingPresetId, setEnablingPresetId] = useState<string | null>(null)
  const [nodeStatus, setNodeStatus] = useState<NodeRuntimeStatus | null>(null)
  const [installingNode, setInstallingNode] = useState(false)
  const { confirm, dialog } = useConfirmDialog()

  async function loadExtras(): Promise<void> {
    try {
      const [presetsRes, nodeRes] = await Promise.all([
        window.placewright.mcp.listPresets(),
        window.placewright.setup.nodeStatus()
      ])
      if (presetsRes.ok) setPresets(presetsRes.value)
      if (nodeRes.ok) setNodeStatus(nodeRes.value)
    } catch {
      // Optional helpers.
    }
  }

  useEffect(() => {
    void loadExtras()
  }, [servers.length])

  async function handleEnablePreset(presetId: string): Promise<void> {
    if (globalBusy || enablingPresetId) return
    setActionError(null)
    setEnablingPresetId(presetId)
    try {
      const res = await window.placewright.mcp.enablePreset(presetId)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      await onServersChanged()
      await loadExtras()
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'Could not enable MCP preset.'
      )
    } finally {
      setEnablingPresetId(null)
    }
  }

  async function handleInstallNode(): Promise<void> {
    if (installingNode) return
    setFormError(null)
    setInstallingNode(true)
    try {
      const res = await window.placewright.setup.installNode()
      if (!res.ok) {
        setFormError(res.error)
        return
      }
      if (!res.value.ok) {
        setFormError(res.value.message ?? 'Node.js LTS installation failed.')
      }
      await loadExtras()
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : 'Node.js install failed.')
    } finally {
      setInstallingNode(false)
    }
  }

  const globalBusy =
    busyAction !== null ||
    saving ||
    refreshing ||
    probingId !== null ||
    togglingId !== null ||
    deletingId !== null ||
    browsing

  async function handleRefresh(): Promise<void> {
    if (globalBusy) return
    setActionError(null)
    setRefreshing(true)
    try {
      await onRefresh(true)
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'Could not refresh MCP servers.'
      )
    } finally {
      setRefreshing(false)
    }
  }

  async function handleProbe(server: McpServerView): Promise<void> {
    if (globalBusy) return
    setActionError(null)
    setProbingId(server.id)
    try {
      const result = await window.placewright.mcp.probe(server.id)
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      setProbeResults((current) => ({ ...current, [server.id]: result.value }))
      if (result.value.ok && result.value.tools.length > 0) {
        setExpandedTools((current) => ({ ...current, [server.id]: true }))
      }
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'Could not test MCP server.'
      )
    } finally {
      setProbingId(null)
    }
  }

  async function handleToggle(server: McpServerView, enabled: boolean): Promise<void> {
    if (server.required || globalBusy) return
    setActionError(null)
    setTogglingId(server.id)
    try {
      const result = await window.placewright.mcp.setEnabled(server.id, enabled)
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      await onServersChanged()
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'Could not update MCP server.'
      )
    } finally {
      setTogglingId(null)
    }
  }

  async function handleDelete(server: McpServerView): Promise<void> {
    if (server.builtIn || globalBusy) return
    const approved = await confirm({
      title: `Remove "${server.displayName}"?`,
      message: 'This MCP server will no longer be shared with AI agents in new chats.',
      confirmLabel: 'Remove server',
      cancelLabel: 'Cancel',
      tone: 'danger'
    })
    if (!approved) return

    setActionError(null)
    setDeletingId(server.id)
    try {
      const result = await window.placewright.mcp.delete(server.id)
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      setProbeResults((current) => {
        const next = { ...current }
        delete next[server.id]
        return next
      })
      if (editor?.serverId === server.id) {
        setEditor(null)
      }
      await onServersChanged()
    } catch (caught) {
      setActionError(
        caught instanceof Error ? caught.message : 'Could not remove MCP server.'
      )
    } finally {
      setDeletingId(null)
    }
  }

  async function handleBrowseCommand(): Promise<void> {
    if (!editor || browsing || saving) return
    setFormError(null)
    setBrowsing(true)
    try {
      const result = await window.placewright.mcp.pickCommand()
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      if (result.value) {
        setEditor((current) =>
          current ? { ...current, command: result.value ?? '' } : current
        )
      }
    } catch (caught) {
      setFormError(
        caught instanceof Error ? caught.message : 'Could not open file picker.'
      )
    } finally {
      setBrowsing(false)
    }
  }

  async function handleSaveEditor(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!editor || saving) return
    setFormError(null)
    setActionError(null)

    const payload: McpServerInput =
      editor.transport === 'stdio'
        ? {
            name: editor.name.trim(),
            transport: 'stdio',
            enabled: editor.enabled,
            command: editor.command.trim(),
            args: editor.argsText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
            env: editor.env
              .filter((entry) => entry.name.trim() !== '' || entry.value !== '')
              .map((entry) => ({ name: entry.name.trim(), value: entry.value }))
          }
        : {
            name: editor.name.trim(),
            transport: editor.transport,
            enabled: editor.enabled,
            url: editor.url.trim(),
            headers: editor.headers
              .filter((entry) => entry.name.trim() !== '' || entry.value !== '')
              .map((entry) => ({ name: entry.name.trim(), value: entry.value }))
          }

    setSaving(true)
    try {
      const result =
        editor.mode === 'create'
          ? await window.placewright.mcp.create(payload)
          : await window.placewright.mcp.update(editor.serverId!, payload)
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      setEditor(null)
      setFormError(null)
      await onServersChanged()
    } catch (caught) {
      setFormError(
        caught instanceof Error ? caught.message : 'Could not save MCP server.'
      )
    } finally {
      setSaving(false)
    }
  }

  function updateKv(
    kind: 'env' | 'headers',
    index: number,
    patch: Partial<McpKeyValue>
  ): void {
    setEditor((current) => {
      if (!current) return current
      const next = current[kind].map((entry, idx) =>
        idx === index ? { ...entry, ...patch } : entry
      )
      return { ...current, [kind]: next }
    })
  }

  function removeKv(kind: 'env' | 'headers', index: number): void {
    setEditor((current) => {
      if (!current) return current
      return {
        ...current,
        [kind]: current[kind].filter((_, idx) => idx !== index)
      }
    })
  }

  function addKv(kind: 'env' | 'headers'): void {
    setEditor((current) => {
      if (!current) return current
      return {
        ...current,
        [kind]: [...current[kind], { name: '', value: '' }]
      }
    })
  }

  return (
    <section
      className="card settings-card settings-card--wide"
      data-testid="mcp-servers-card"
    >
      <div className="settings-card__head">
        <div className="settings-card__icon" aria-hidden="true">
          <Icon name="plug" size={20} />
        </div>
        <div className="settings-card__titles">
          <h2 className="label-with-tip">
            MCP servers
            <InfoTip
              text="Configured once in Placewright and shared automatically with every ACP agent."
              label="MCP hub details"
              align="left"
            />
          </h2>
          <p>Shared across all agents.</p>
        </div>
        <div className="mcp-head-actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => void handleRefresh()}
            disabled={globalBusy}
          >
            <Icon name="refresh" size={14} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            data-testid="mcp-add-btn"
            onClick={() => {
              setFormError(null)
              setEditor({ ...EMPTY_EDITOR })
            }}
            disabled={globalBusy}
          >
            <Icon name="plus" size={14} />
            Add MCP server
          </button>
        </div>
      </div>

      {actionError ? (
        <div className="notice notice--danger mcp-section-notice" role="alert">
          <Icon name="alert" size={16} />
          <span>{actionError}</span>
        </div>
      ) : null}

      {presets.length > 0 ? (
        <div
          data-testid="mcp-presets-strip"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 8,
            marginBottom: 12
          }}
        >
          {presets.map((preset) => (
            <div
              key={preset.id}
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 10,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 4
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>{preset.displayName}</strong>
                {preset.installed ? (
                  <StatusPill tone="success" dot>Installed</StatusPill>
                ) : (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={globalBusy || enablingPresetId !== null}
                    onClick={() => void handleEnablePreset(preset.id)}
                    data-testid={`mcp-preset-${preset.id}`}
                  >
                    {enablingPresetId === preset.id ? 'Enabling…' : 'Enable'}
                  </button>
                )}
              </div>
              <span className="field-hint" style={{ margin: 0 }}>{preset.description}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="mcp-server-list" data-testid="mcp-server-list">
        {servers.map((server) => {
          const meta = statusMeta(server.status)
          const probe = probeResults[server.id] ?? server.lastProbe
          const isProbing = probingId === server.id
          const toolsOpen = Boolean(expandedTools[server.id])
          const isSse = server.transport === 'sse'

          return (
            <div
              key={server.id}
              className={`mcp-server-item ${server.enabled ? '' : 'is-disabled'}`}
              data-testid={`mcp-server-${server.id}`}
            >
              <div className="mcp-server-item__top">
                <div className="mcp-server-item__title">
                  <strong>{server.displayName}</strong>
                  {server.displayName !== server.name ? (
                    <code className="mcp-server-item__slug">{server.name}</code>
                  ) : null}
                  {server.required ? <StatusPill tone="accent">Required</StatusPill> : null}
                  {server.builtIn ? <StatusPill tone="neutral">Built-in</StatusPill> : null}
                  <span className="chip mcp-transport-chip">{server.transport}</span>
                  <StatusPill tone={meta.tone} dot>
                    {meta.label}
                  </StatusPill>
                </div>

                <label
                  className="quiet-switch"
                  title={
                    server.required
                      ? 'Required by Placewright'
                      : server.enabled
                        ? 'Disable for new chats'
                        : 'Enable for new chats'
                  }
                >
                  <input
                    type="checkbox"
                    className="quiet-switch__input"
                    aria-label={
                      server.required
                        ? `${server.displayName} required`
                        : `Enable ${server.displayName}`
                    }
                    checked={server.enabled}
                    disabled={server.required || globalBusy}
                    onChange={(event) => void handleToggle(server, event.target.checked)}
                  />
                  <span className="quiet-switch__track" aria-hidden="true">
                    <span className="quiet-switch__thumb" />
                  </span>
                </label>
              </div>

              {server.description ? (
                <p className="mcp-server-item__desc">{server.description}</p>
              ) : null}

              <div className="mcp-server-item__command">
                <code title={serverCommandPreview(server)}>{serverCommandPreview(server)}</code>
              </div>

              <div className="mcp-server-item__compat">
                <span className={`chip ${isSse ? 'chip--muted' : ''}`}>
                  DeepSeek Harness: {isSse ? 'SSE unsupported' : '✓'}
                </span>
                <span className="chip">omp: ✓</span>
                {server.transport === 'stdio' && server.env.length > 0 ? (
                  <span className="chip chip--muted">
                    {server.env.length} env var{server.env.length === 1 ? '' : 's'}
                  </span>
                ) : null}
                {server.transport !== 'stdio' && server.headers.length > 0 ? (
                  <span className="chip chip--muted">
                    {server.headers.length} header{server.headers.length === 1 ? '' : 's'}
                  </span>
                ) : null}
              </div>

              {server.statusMessage ? (
                <div
                  className={`notice ${
                    server.status === 'broken' ? 'notice--danger' : 'notice--warning'
                  } mcp-item-notice`}
                >
                  <Icon name="alert" size={15} />
                  <span>{server.statusMessage}</span>
                </div>
              ) : null}

              <div className="mcp-server-item__actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid={`mcp-test-${server.id}`}
                  disabled={
                    globalBusy ||
                    (server.transport === 'stdio' && !server.resolvedCommand)
                  }
                  onClick={() => void handleProbe(server)}
                >
                  <Icon name="refresh" size={13} />
                  {isProbing ? 'Testing…' : 'Test'}
                </button>
                {server.builtIn &&
                server.status !== 'ready' &&
                onOpenSetupWizard ? (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={globalBusy}
                    onClick={onOpenSetupWizard}
                  >
                    <Icon name="sparkles" size={13} />
                    Run Setup Wizard
                  </button>
                ) : null}
                {!server.builtIn ? (
                  <>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      disabled={globalBusy}
                      onClick={() => {
                        setFormError(null)
                        setEditor(editorFromServer(server))
                      }}
                    >
                      <Icon name="pencil" size={13} />
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm mcp-delete-btn"
                      disabled={globalBusy}
                      onClick={() => void handleDelete(server)}
                    >
                      <Icon name="trash" size={13} />
                      Delete
                    </button>
                  </>
                ) : null}
              </div>

              {probe ? (
                <div
                  className={`mcp-probe-result ${probe.ok ? 'is-ok' : 'is-error'}`}
                  data-testid={`mcp-probe-${server.id}`}
                >
                  <div className="mcp-probe-result__summary">
                    <StatusPill tone={probe.ok ? 'success' : 'danger'} dot>
                      {probe.ok
                        ? `${probe.toolCount} tool${probe.toolCount === 1 ? '' : 's'} · ${probe.durationMs} ms`
                        : 'Probe failed'}
                    </StatusPill>
                    {probe.ok && probe.serverName ? (
                      <span className="mcp-probe-result__server">
                        {probe.serverName}
                        {probe.serverVersion ? ` ${probe.serverVersion}` : ''}
                      </span>
                    ) : null}
                    {probe.ok && probe.tools.length > 0 ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() =>
                          setExpandedTools((current) => ({
                            ...current,
                            [server.id]: !toolsOpen
                          }))
                        }
                      >
                        {toolsOpen ? 'Hide tools' : 'Show tools'}
                      </button>
                    ) : null}
                  </div>
                  {!probe.ok && probe.error ? (
                    <p className="mcp-probe-result__error">{probe.error}</p>
                  ) : null}
                  {probe.ok && toolsOpen && probe.tools.length > 0 ? (
                    <div className="mcp-tools-list">
                      {probe.tools.map((tool) => (
                        <span
                          className="chip"
                          key={tool.name}
                          title={tool.description ?? undefined}
                        >
                          {tool.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}

        {!loading && servers.length === 0 ? (
          <p className="field-hint">No MCP servers configured yet.</p>
        ) : null}
      </div>

      {editor ? (
        <form
          className="mcp-editor"
          data-testid="mcp-editor-form"
          onSubmit={(event) => void handleSaveEditor(event)}
        >
          <div className="mcp-editor__head">
            <h3>{editor.mode === 'create' ? 'Add MCP server' : `Edit ${editor.name}`}</h3>
          </div>

          <div className="mcp-editor__grid">
            <div className="mcp-field">
              <label htmlFor="mcp-name">Server name</label>
              <input
                id="mcp-name"
                type="text"
                aria-label="MCP server name"
                value={editor.name}
                onChange={(event) =>
                  setEditor((current) =>
                    current ? { ...current, name: event.target.value } : current
                  )
                }
                placeholder="e.g. context7 or local-tools"
                spellCheck={false}
                autoComplete="off"
                disabled={saving}
              />
            </div>

            <div className="mcp-field">
              <label htmlFor="mcp-transport">Transport</label>
              <select
                id="mcp-transport"
                aria-label="MCP transport"
                value={editor.transport}
                onChange={(event) =>
                  setEditor((current) =>
                    current
                      ? { ...current, transport: event.target.value as McpTransport }
                      : current
                  )
                }
                disabled={saving}
              >
                {MCP_TRANSPORTS.map((transport) => (
                  <option key={transport} value={transport}>
                    {transport}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {editor.transport === 'stdio' ? (
            <>
              <div className="mcp-field">
                <label htmlFor="mcp-command">Command</label>
                <div className="input-group">
                  <input
                    id="mcp-command"
                    type="text"
                    aria-label="MCP command"
                    value={editor.command}
                    onChange={(event) =>
                      setEditor((current) =>
                        current ? { ...current, command: event.target.value } : current
                      )
                    }
                    placeholder="e.g. npx or C:\\tools\\server.exe"
                    spellCheck={false}
                    autoComplete="off"
                    disabled={saving}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary"
                    onClick={() => void handleBrowseCommand()}
                    disabled={saving || browsing}
                  >
                    <Icon name="folder" size={14} />
                    {browsing ? 'Browsing…' : 'Browse…'}
                  </button>
                </div>
                {/^(?:npx|node)(?:\.exe|\.cmd)?$/i.test(editor.command.trim()) &&
                nodeStatus &&
                !nodeStatus.installed ? (
                  <div className="notice notice--warning" role="status" style={{ marginTop: 8 }}>
                    <Icon name="alert" size={15} />
                    <span style={{ flex: 1 }}>
                      Node.js (npm/npx) was not found on this PC.
                    </span>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      disabled={installingNode || !nodeStatus.wingetAvailable}
                      onClick={() => void handleInstallNode()}
                      data-testid="mcp-install-node-btn"
                    >
                      {installingNode ? 'Installing…' : 'Install Node.js LTS via winget'}
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="mcp-field">
                <label htmlFor="mcp-args">Arguments (one per line)</label>
                <textarea
                  id="mcp-args"
                  aria-label="MCP arguments"
                  rows={3}
                  value={editor.argsText}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, argsText: event.target.value } : current
                    )
                  }
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem'}
                  spellCheck={false}
                  disabled={saving}
                />
              </div>

              <div className="mcp-field">
                <div className="mcp-kv-head">
                  <span>Environment variables</span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => addKv('env')}
                    disabled={saving}
                  >
                    <Icon name="plus" size={13} />
                    Add variable
                  </button>
                </div>
                {editor.env.map((entry, index) => (
                  <div className="mcp-kv-row" key={`env-${index}`}>
                    <input
                      type="text"
                      aria-label={`Environment variable name ${index + 1}`}
                      placeholder="VAR_NAME"
                      value={entry.name}
                      onChange={(event) =>
                        updateKv('env', index, { name: event.target.value })
                      }
                      spellCheck={false}
                      disabled={saving}
                    />
                    <input
                      type={isSensitiveEnvKey(entry.name) ? 'password' : 'text'}
                      aria-label={`Environment variable value ${index + 1}`}
                      placeholder="value"
                      value={entry.value}
                      onChange={(event) =>
                        updateKv('env', index, { value: event.target.value })
                      }
                      autoComplete="off"
                      disabled={saving}
                    />
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      aria-label={`Remove variable ${index + 1}`}
                      onClick={() => removeKv('env', index)}
                      disabled={saving}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="mcp-field">
                <label htmlFor="mcp-url">Server URL</label>
                <input
                  id="mcp-url"
                  type="url"
                  aria-label="MCP server URL"
                  value={editor.url}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, url: event.target.value } : current
                    )
                  }
                  placeholder="http://127.0.0.1:8080/mcp"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={saving}
                />
              </div>

              <div className="mcp-field">
                <div className="mcp-kv-head">
                  <span>HTTP headers</span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => addKv('headers')}
                    disabled={saving}
                  >
                    <Icon name="plus" size={13} />
                    Add header
                  </button>
                </div>
                {editor.headers.map((entry, index) => (
                  <div className="mcp-kv-row" key={`hdr-${index}`}>
                    <input
                      type="text"
                      aria-label={`Header name ${index + 1}`}
                      placeholder="Authorization"
                      value={entry.name}
                      onChange={(event) =>
                        updateKv('headers', index, { name: event.target.value })
                      }
                      spellCheck={false}
                      disabled={saving}
                    />
                    <input
                      type={isSensitiveHeaderKey(entry.name) ? 'password' : 'text'}
                      aria-label={`Header value ${index + 1}`}
                      placeholder="value"
                      value={entry.value}
                      onChange={(event) =>
                        updateKv('headers', index, { value: event.target.value })
                      }
                      autoComplete="off"
                      disabled={saving}
                    />
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      aria-label={`Remove header ${index + 1}`}
                      onClick={() => removeKv('headers', index)}
                      disabled={saving}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {formError ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={15} />
              <span>{formError}</span>
            </div>
          ) : null}

          <div className="mcp-editor__actions">
            <button type="submit" className="btn btn--primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save server'}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={saving}
              onClick={() => {
                setEditor(null)
                setFormError(null)
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {dialog}
    </section>
  )
}
