import { useEffect, useRef, useState } from 'react'
import type {
  Project,
  ProjectEnvironmentSetupResult,
  ProjectEnvironmentTool,
  ProjectEnvironmentToolId,
  ProjectInitInspection,
  ToolchainUpdateCheck,
  ToolchainUpdateResult
} from '@shared/contracts'
import {
  applyEnvironmentStatus,
  refreshEnvironment,
  requiredToolLabel,
  useProjectEnvironment
} from '../lib/environment'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import '../styles/environment.css'

interface EnvironmentDialogProps {
  project: Project | null
  onClose: () => void
  onOpenSetupWizard?: () => void
}

function statusTone(status: ProjectEnvironmentTool['status']): Tone {
  switch (status) {
    case 'ready':
      return 'success'
    case 'broken':
      return 'danger'
    default:
      return 'warning'
  }
}

function statusLabel(status: ProjectEnvironmentTool['status']): string {
  switch (status) {
    case 'ready':
      return 'Ready'
    case 'broken':
      return 'Problem'
    default:
      return 'Missing'
  }
}

function ToolRow({
  tool,
  busy,
  onOpenInstall,
  onInstallInApp
}: {
  tool: ProjectEnvironmentTool
  busy: boolean
  onOpenInstall: (toolId: ProjectEnvironmentToolId) => void
  onInstallInApp?: (toolId: 'git' | 'gh' | 'rokit' | 'rojo-plugin') => void
}): React.JSX.Element {
  const needsPluginUpdate =
    tool.id === 'rojo-plugin' &&
    tool.status === 'ready' &&
    Boolean(tool.pinned && tool.version && tool.version !== tool.pinned)
  const canInstallInApp =
    onInstallInApp &&
    (tool.status !== 'ready' || needsPluginUpdate) &&
    (tool.id === 'git' ||
      tool.id === 'gh' ||
      tool.id === 'rokit' ||
      tool.id === 'rojo-plugin')
  const dotTone =
    tool.status === 'ready'
      ? 'success'
      : tool.status === 'broken'
        ? 'danger'
        : 'warning'
  return (
    <div
      className={`env-tool env-tool--${tool.status}`}
      data-testid={`environment-tool-${tool.id}`}
    >
      <span
        className={`status-dot status-dot--${dotTone} env-tool__dot`}
        aria-hidden="true"
      />
      <div className="env-tool__main">
        <div className="env-tool__title">
          <strong>{tool.name}</strong>
          <span
            className={`env-tag ${tool.required ? 'env-tag--required' : 'env-tag--optional'}`}
          >
            {tool.required ? 'Required' : 'Optional'}
          </span>
          <StatusPill tone={statusTone(tool.status)} dot>
            {statusLabel(tool.status)}
          </StatusPill>
        </div>
        {tool.version || tool.path ? (
          <div className="env-tool__meta">
            {tool.version ? <span>v{tool.version}</span> : null}
            {tool.path ? <code title={tool.path}>{tool.path}</code> : null}
          </div>
        ) : null}
        {tool.pinned ? (
          <div className="env-tool__pin">
            Pinned: <code>{tool.pinned}</code>
          </div>
        ) : null}
        {tool.message ? <p className="env-tool__message">{tool.message}</p> : null}
        {tool.status !== 'ready' && tool.guidance.length > 0 ? (
          <ul className="env-tool__guidance">
            {tool.guidance.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="env-tool__actions">
        {canInstallInApp ? (
          <button
            type="button"
            className="btn btn--primary btn--small env-tool__install"
            onClick={() =>
              onInstallInApp(tool.id as 'git' | 'gh' | 'rokit' | 'rojo-plugin')
            }
            disabled={busy}
            data-testid={`environment-install-${tool.id}`}
          >
            <Icon name="arrowDown" size={13} />
            {needsPluginUpdate ? 'Update plugin' : 'Install'}
          </button>
        ) : null}
        {tool.status !== 'ready' && tool.installUrl ? (
          <button
            type="button"
            className="btn btn--secondary btn--small env-tool__install"
            onClick={() => onOpenInstall(tool.id)}
            disabled={busy}
          >
            <Icon name="external" size={13} />
            Install page
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function EnvironmentDialog({
  project,
  onClose,
  onOpenSetupWizard
}: EnvironmentDialogProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const state = useProjectEnvironment(projectId)
  const status = state.projectId === projectId ? state.status : null
  const error = state.projectId === projectId ? state.error : null
  const [busy, setBusy] = useState<string | null>(null)
  const [setupResult, setSetupResult] = useState<ProjectEnvironmentSetupResult | null>(
    null
  )
  const [setupError, setSetupError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [inspection, setInspection] = useState<ProjectInitInspection | null>(null)
  const [updateCheck, setUpdateCheck] = useState<ToolchainUpdateCheck | null>(null)
  const [updateResult, setUpdateResult] = useState<ToolchainUpdateResult | null>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setSetupResult(null)
    setSetupError(null)
    setActionError(null)
    setInspection(null)
    setUpdateCheck(null)
    setUpdateResult(null)
  }, [projectId])

  useEffect(() => {
    if (!projectId || !status || status.setup.available) {
      return
    }
    let cancelled = false
    void window.placewright.setup
      .inspectProject(projectId)
      .then((res) => {
        if (!cancelled && res.ok) {
          setInspection(res.value)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [projectId, status])

  useEffect(() => {
    const focusTimer = requestAnimationFrame(() => closeRef.current?.focus())
    return () => cancelAnimationFrame(focusTimer)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [busy, onClose])

  async function handleRefresh(): Promise<void> {
    if (!project || busy) return
    setActionError(null)
    setBusy('refresh')
    try {
      await refreshEnvironment(project.id)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  async function handleSetup(): Promise<void> {
    if (!project || busy) return
    setActionError(null)
    setSetupError(null)
    setSetupResult(null)
    setBusy('setup')
    try {
      const result = await window.placewright.environment.setup(project.id)
      if (!result.ok) {
        setSetupError(result.error)
        return
      }
      applyEnvironmentStatus(project.id, result.value.status)
      setSetupResult(result.value)
    } catch (caught) {
      setSetupError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  async function handleOpenInstall(toolId: ProjectEnvironmentToolId): Promise<void> {
    if (busy) return
    setActionError(null)
    try {
      const result = await window.placewright.environment.openInstall(toolId)
      if (!result.ok) {
        setActionError(result.error)
      }
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    }
  }

  async function handleInstallInApp(
    toolId: 'git' | 'gh' | 'rokit' | 'rojo-plugin'
  ): Promise<void> {
    if (!project || busy) return
    setActionError(null)
    setBusy(`install:${toolId}`)
    try {
      const result =
        toolId === 'rojo-plugin'
          ? await window.placewright.setup.installRojoPlugin(project.id)
          : await window.placewright.setup.installTool({
              toolId,
              method: toolId === 'git' ? 'managed-mingit' : toolId === 'gh' ? 'managed-zip' : undefined
            })
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      if (!result.value.ok) {
        setActionError(result.value.message ?? `Could not install ${toolId}.`)
      }
      await refreshEnvironment(project.id)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  async function handleInitializeFiles(): Promise<void> {
    if (!project || !inspection || busy) return
    setActionError(null)
    setBusy('init-files')
    try {
      const filesToCreate =
        inspection.missingRecommended.length > 0
          ? inspection.missingRecommended
          : inspection.files.filter((item) => !item.exists).map((item) => item.id)
      const res = await window.placewright.setup.initializeProject({
        projectId: project.id,
        files: filesToCreate,
        runRokitInstall: true,
        trustPinnedRepos: false
      })
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      applyEnvironmentStatus(project.id, res.value.environment)
      setInspection(null)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  async function handleCheckUpdates(): Promise<void> {
    if (!project || busy) return
    setActionError(null)
    setUpdateResult(null)
    setBusy('check-updates')
    try {
      const res = await window.placewright.setup.checkProjectToolUpdates(project.id)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setUpdateCheck(res.value)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  async function handleUpdateTools(): Promise<void> {
    if (!project || busy) return
    setActionError(null)
    setBusy('update-tools')
    try {
      const res = await window.placewright.setup.updateProjectTools(project.id)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setUpdateResult(res.value)
      setUpdateCheck(null)
      applyEnvironmentStatus(project.id, res.value.environment)
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : 'Unexpected error.')
    } finally {
      setBusy(null)
    }
  }

  const toolchainTools = status
    ? status.tools.filter(
        (tool) =>
          tool.id === 'rokit' ||
          tool.id === 'rojo' ||
          tool.id === 'rojo-plugin' ||
          tool.id === 'wally' ||
          tool.id === 'selene' ||
          tool.id === 'stylua' ||
          tool.id === 'lune'
      )
    : []
  const workspaceTools = status
    ? status.tools.filter(
        (tool) =>
          tool.id === 'git' ||
          tool.id === 'gh' ||
          tool.id === 'agent' ||
          tool.id === 'studio'
      )
    : []

  const setupSucceeded = Boolean(
    setupResult &&
      setupResult.outcome.toolsInstalled &&
      !setupResult.outcome.error
  )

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
        ref={dialogRef}
        className="environment-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="environment-dialog-title"
        data-testid="environment-dialog"
        tabIndex={-1}
      >
        <header className="environment-dialog__head">
          <div className="environment-dialog__icon" aria-hidden="true">
            <Icon name="sparkles" size={20} />
          </div>
          <div className="environment-dialog__titles">
            <p className="eyebrow">Project environment</p>
            <h2 id="environment-dialog-title">
              {project ? project.name : 'Project environment'}
            </h2>
            <p className="environment-dialog__subtitle">
              Every Roblox project needs its toolchain and workspace tools ready before
              the features that depend on them can be used.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn environment-dialog__close"
            aria-label="Close environment dialog"
            title="Close"
            onClick={onClose}
            disabled={busy !== null}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="environment-dialog__body">
          {!project ? (
            <div className="notice notice--warning" role="status">
              <Icon name="info" size={16} />
              <span>Open a project to inspect its environment.</span>
            </div>
          ) : state.loading && !status ? (
            <div className="environment-dialog__loading" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Checking Rokit, Rojo, Git, Studio, and agents…</span>
            </div>
          ) : (
            <>
              {error ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={16} />
                  <span>{error}</span>
                </div>
              ) : null}
              {actionError ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={16} />
                  <span>{actionError}</span>
                </div>
              ) : null}
              {status ? (
                <>
                  <div
                    className={`notice ${
                      status.ready ? 'notice--info' : 'notice--warning'
                    } environment-overall`}
                    role="status"
                    data-testid="environment-overall"
                  >
                    <Icon name={status.ready ? 'check' : 'alert'} size={16} />
                    <div>
                      <strong>{status.summary}</strong>
                      <p>
                        {status.ready
                          ? 'All required tools are available. Missing optional tools only block the features that need them.'
                          : `Some project tools are missing or broken. Those features stay blocked until the environment is fixed.`}
                      </p>
                    </div>
                  </div>

                  <div className="environment-actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleRefresh()}
                      disabled={busy !== null}
                      data-testid="environment-refresh"
                    >
                      <Icon name="refresh" size={14} />
                      {busy === 'refresh' ? 'Checking…' : 'Refresh'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handleSetup()}
                      disabled={busy !== null || !status.setup.available}
                      title={status.setup.reason ?? 'Run rokit install for this project'}
                      data-testid="environment-run-setup"
                    >
                      <Icon name={busy === 'setup' ? 'refresh' : 'terminal'} size={14} />
                      {busy === 'setup' ? 'Installing toolchain…' : 'Run project setup'}
                    </button>
                    {!status.setup.available && inspection && inspection.files.some((f) => !f.exists) ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleInitializeFiles()}
                        disabled={busy !== null}
                        data-testid="environment-init-files"
                      >
                        <Icon name="sparkles" size={14} />
                        {busy === 'init-files' ? 'Initializing…' : 'Initialize project files'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleCheckUpdates()}
                      disabled={busy !== null || !status.setup.available}
                      data-testid="environment-check-updates"
                    >
                      <Icon name="arrowUp" size={14} />
                      {busy === 'check-updates' ? 'Checking updates…' : 'Check updates'}
                    </button>
                    {updateCheck?.hasUpdates ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--small"
                        onClick={() => void handleUpdateTools()}
                        disabled={busy !== null}
                        data-testid="environment-update-tools"
                      >
                        <Icon name="sparkles" size={14} />
                        {busy === 'update-tools' ? 'Updating…' : 'Update tools'}
                      </button>
                    ) : null}
                    {onOpenSetupWizard ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={onOpenSetupWizard}
                        disabled={busy !== null}
                        data-testid="environment-open-wizard"
                      >
                        <Icon name="sparkles" size={14} />
                        Open Setup Wizard
                      </button>
                    ) : null}
                    <span className="environment-actions__note">
                      {status.setup.available
                        ? 'Runs rokit install, verifies pinned tools, and checks a Rojo build.'
                        : (status.setup.reason ??
                          'Project setup is not available for this project.')}
                    </span>
                  </div>

                  {updateCheck ? (
                    <div
                      className={`notice ${updateCheck.hasUpdates ? 'notice--warning' : 'notice--info'}`}
                      role="status"
                      data-testid="environment-update-status"
                    >
                      <Icon name={updateCheck.hasUpdates ? 'arrowUp' : 'check'} size={16} />
                      <span>
                        {updateCheck.hasUpdates
                          ? `Updates available: ${updateCheck.items
                              .filter((item) => item.updateAvailable)
                              .map((item) => `${item.tool} ${item.currentVersion} → ${item.latestVersion}`)
                              .join(', ')}. Updating Rojo also updates the Studio plugin.`
                          : updateCheck.online
                            ? 'All pinned tools are up to date for their major version.'
                            : 'Offline mode: showing cached baseline versions.'}
                      </span>
                    </div>
                  ) : null}

                  {updateResult ? (
                    <div className="notice notice--info" role="status">
                      <Icon name="check" size={16} />
                      <span>
                        Updated: {updateResult.updatedTools.join(', ') || 'none'}.
                        {updateResult.rojoPluginUpdated
                          ? ' Rojo Studio plugin updated to match.'
                          : updateResult.rojoPluginError
                            ? ` Plugin update warning: ${updateResult.rojoPluginError}`
                            : ''}
                      </span>
                    </div>
                  ) : null}

                  {setupError ? (
                    <div className="notice notice--danger" role="alert">
                      <Icon name="alert" size={16} />
                      <span>{setupError}</span>
                    </div>
                  ) : null}

                  {setupResult ? (
                    setupSucceeded ? (
                      <div
                        className="notice notice--info"
                        role="status"
                        data-testid="environment-setup-result"
                      >
                        <Icon name="check" size={16} />
                        <span>
                          <strong>Project setup complete.</strong>{' '}
                          {setupResult.outcome.buildVerified === true
                            ? 'The pinned tools were installed and the Rojo build check passed.'
                            : 'The pinned tools were installed.'}
                        </span>
                      </div>
                    ) : (
                      <div
                        className="notice notice--danger"
                        role="alert"
                        data-testid="environment-setup-result"
                      >
                        <Icon name="alert" size={16} />
                        <div>
                          <strong>Project setup needs attention.</strong>
                          {setupResult.outcome.error ? (
                            <p>{setupResult.outcome.error}</p>
                          ) : null}
                          {setupResult.outcome.guidance.length > 0 ? (
                            <ul className="environment-guidance">
                              {setupResult.outcome.guidance.map((line) => (
                                <li key={line}>{line}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      </div>
                    )
                  ) : null}

                  <section className="environment-section">
                    <h3>Roblox toolchain</h3>
                    <div className="environment-tool-list">
                      {toolchainTools.map((tool) => (
                        <ToolRow
                          key={tool.id}
                          tool={tool}
                          busy={busy !== null}
                          onOpenInstall={(toolId) => void handleOpenInstall(toolId)}
                          onInstallInApp={(toolId) => void handleInstallInApp(toolId)}
                        />
                      ))}
                    </div>
                  </section>

                  <section className="environment-section">
                    <h3>Workspace &amp; Studio</h3>
                    <div className="environment-tool-list">
                      {workspaceTools.map((tool) => (
                        <ToolRow
                          key={tool.id}
                          tool={tool}
                          busy={busy !== null}
                          onOpenInstall={(toolId) => void handleOpenInstall(toolId)}
                          onInstallInApp={(toolId) => void handleInstallInApp(toolId)}
                        />
                      ))}
                    </div>
                  </section>

                  <section className="environment-section">
                    <h3>Feature gates</h3>
                    <div className="environment-feature-list">
                      {status.features.map((feature) => (
                        <div
                          key={feature.id}
                          className={`env-feature ${
                            feature.enabled ? 'is-enabled' : 'is-blocked'
                          }`}
                          data-testid={`environment-feature-${feature.id}`}
                        >
                          <span
                            className={`status-dot status-dot--${
                              feature.enabled ? 'success' : 'warning'
                            }`}
                            aria-hidden="true"
                          />
                          <div className="env-feature__main">
                            <div className="env-feature__title">
                              <strong>{feature.label}</strong>
                              <span className="env-feature__state">
                                {feature.enabled ? 'Available' : 'Blocked'}
                              </span>
                            </div>
                            {!feature.enabled && feature.message ? (
                              <p>{feature.message}</p>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                </>
              ) : (
                <div className="notice notice--warning" role="status">
                  <Icon name="info" size={16} />
                  <span>{requiredToolLabel(null)}</span>
                </div>
              )}
            </>
          )}
        </div>

        <footer className="environment-dialog__footer">
          <span className="environment-dialog__footer-note">
            {status ? `Checked ${new Date(status.checkedAt).toLocaleTimeString()}` : ''}
          </span>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={busy !== null}
          >
            Close
          </button>
        </footer>
      </section>
    </div>
  )
}
