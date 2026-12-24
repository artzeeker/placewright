import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  SCAFFOLD_TEMPLATE_IDS,
  type Project,
  type ScaffoldCreateRequest,
  type ScaffoldCreateResult,
  type ScaffoldPreflight,
  type ScaffoldToolsSelection
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill } from './StatusPill'

interface ScaffoldWizardProps {
  onClose: () => void
  onCreated: (project: Project) => void
}

const DEFAULT_TOOLS: ScaffoldToolsSelection = {
  selene: true,
  stylua: true,
  lune: false
}

const TOOL_DETAILS: Array<{
  key: keyof ScaffoldToolsSelection
  name: string
  description: string
}> = [
  { key: 'selene', name: 'Selene', description: 'Luau linter and Roblox standard library checks' },
  { key: 'stylua', name: 'StyLua', description: 'Deterministic Luau code formatter' },
  { key: 'lune', name: 'Lune', description: 'Standalone Luau runtime for local scripts and automation' }
]

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function projectNameError(rawName: string): string | null {
  const name = rawName.trim()
  if (!name) return null
  if (name.length > 80) return 'Use 80 characters or fewer.'
  if (name === '.' || name === '..' || /^\.+$/.test(name)) return 'Name cannot be only periods.'
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) {
    return 'Name cannot contain < > : " / \\ | ? * or control characters.'
  }
  if (/[. ]$/.test(name)) return 'Name cannot end with a period or space.'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    return 'This is a reserved Windows folder name.'
  }
  return null
}

function versionSpecList(result: ScaffoldCreateResult): string[] {
  const tools = result.manifest.toolchain.tools
  return [
    `Rojo  ${tools.rojo}`,
    `Wally  ${tools.wally}`,
    ...(tools.selene ? [`Selene  ${tools.selene}`] : []),
    ...(tools.stylua ? [`StyLua  ${tools.stylua}`] : []),
    ...(tools.lune ? [`Lune  ${tools.lune}`] : [])
  ]
}

export function ScaffoldWizard({ onClose, onCreated }: ScaffoldWizardProps) {
  const [step, setStep] = useState<'form' | 'result'>('form')
  const [projectName, setProjectName] = useState('')
  const [parentDir, setParentDir] = useState('')
  const [tools, setTools] = useState<ScaffoldToolsSelection>(DEFAULT_TOOLS)
  const [gitInit, setGitInit] = useState(true)
  const [installToolchain, setInstallToolchain] = useState(true)
  const [preflight, setPreflight] = useState<ScaffoldPreflight | null>(null)
  const [preflightLoading, setPreflightLoading] = useState(true)
  const [preflightError, setPreflightError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ScaffoldCreateResult | null>(null)

  const nameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await window.placewright.scaffold.preflight()
        if (cancelled) return
        if (response.ok) {
          setPreflight(response.value)
          if (!response.value.rokit.available) {
            setInstallToolchain(false)
          }
          if (!response.value.git.available) {
            setGitInit(false)
          }
        } else {
          setPreflightError(response.error)
        }
      } catch (caught) {
        if (!cancelled) {
          setPreflightError(errorMessage(caught))
        }
      } finally {
        if (!cancelled) {
          setPreflightLoading(false)
        }
      }
    })()

    const focusTimer = requestAnimationFrame(() => nameInputRef.current?.focus())
    return () => {
      cancelled = true
      cancelAnimationFrame(focusTimer)
    }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [busy, onClose])

  const trimmedName = projectName.trim()
  const nameError = useMemo(() => projectNameError(projectName), [projectName])
  const targetPreview = useMemo(() => {
    if (!parentDir.trim() || !trimmedName) return null
    return `${parentDir.trim().replace(/[\\/]+$/, '')}\\${trimmedName}`
  }, [parentDir, trimmedName])
  const canSubmit = Boolean(
    trimmedName && parentDir.trim() && !nameError && !busy && !preflightLoading
  )
  const rokitAvailable = preflight?.rokit.available === true
  const gitAvailable = preflight?.git.available === true
  const toolchainCheckboxDisabled = preflightLoading || (preflight !== null && !rokitAvailable)
  const gitCheckboxDisabled = preflightLoading || (preflight !== null && !gitAvailable)

  async function chooseParentFolder(): Promise<void> {
    setError(null)
    try {
      const response = await window.placewright.projects.pickFolder()
      if (!response.ok) {
        setError(response.error)
        return
      }
      if (response.value) {
        setParentDir(response.value)
      }
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }

  function toggleTool(key: keyof ScaffoldToolsSelection): void {
    setTools((previous) => ({ ...previous, [key]: !previous[key] }))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (busy) return
    setError(null)
    if (!trimmedName) {
      setError('Enter a project name.')
      return
    }
    if (!parentDir.trim()) {
      setError('Choose a parent folder.')
      return
    }
    if (nameError) {
      setError(nameError)
      return
    }

    const request: ScaffoldCreateRequest = {
      projectName: trimmedName,
      parentDir: parentDir.trim(),
      templateId: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
      tools,
      gitInit: gitInit && gitAvailable,
      installToolchain: installToolchain && rokitAvailable
    }

    setBusy(true)
    try {
      const response = await window.placewright.scaffold.create(request)
      if (!response.ok) {
        setError(response.error)
        return
      }
      setResult(response.value)
      setStep('result')
      onCreated(response.value.project)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const modalTitleId = 'scaffold-wizard-title'
  const stepResult = step === 'result' && result

  return (
    <div
      className="wizard-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose()
        }
      }}
    >
      <section
        className="wizard"
        role="dialog"
        aria-modal="true"
        aria-labelledby={modalTitleId}
      >
        {stepResult && result ? (
          <>
            <header className="wizard__head">
              <div
                className={`wizard__icon ${result.toolchain.attempted && result.toolchain.error ? 'wizard__icon--warning' : ''}`}
                aria-hidden="true"
              >
                <Icon
                  name={
                    result.toolchain.attempted && result.toolchain.error ? 'alert' : 'check'
                  }
                  size={21}
                />
              </div>
              <div>
                <p className="eyebrow">Scaffold complete</p>
                <h2 id={modalTitleId}>Project created</h2>
                <p className="wizard__subtitle">
                  The starter files and manifest are ready in the new project folder.
                </p>
              </div>
              <button
                type="button"
                className="icon-btn wizard__close"
                aria-label="Close scaffold result"
                onClick={onClose}
              >
                <Icon name="close" size={17} />
              </button>
            </header>

            <div className="wizard__body">
              <div className="wizard-result__hero">
                <div className="wizard-result__glyph" aria-hidden="true">
                  <Icon name="folder" size={22} />
                </div>
                <div>
                  <h3>{result.manifest.project.name}</h3>
                  <code>{result.targetPath}</code>
                </div>
              </div>

              <dl className="detail-grid detail-grid--compact">
                <div>
                  <dt>Template</dt>
                  <dd>
                    {result.manifest.template.name} · v{result.manifest.template.version}
                  </dd>
                </div>
                <div>
                  <dt>Manifest</dt>
                  <dd>.rbxsetup.json · schema v{result.manifest.schemaVersion}</dd>
                </div>
                <div>
                  <dt>Git repository</dt>
                  <dd>{result.gitInitialized ? 'Initialized locally' : 'Not initialized'}</dd>
                </div>
                <div>
                  <dt>Optional tools</dt>
                  <dd>
                    {[
                      tools.selene ? 'Selene' : null,
                      tools.stylua ? 'StyLua' : null,
                      tools.lune ? 'Lune' : null
                    ]
                      .filter(Boolean)
                      .join(', ') || 'None selected'}
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Pinned toolchain</dt>
                  <dd>
                    <div className="wizard-spec-list">
                      {versionSpecList(result).map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                    </div>
                  </dd>
                </div>
              </dl>

              {result.toolchain.toolsInstalled && result.toolchain.buildVerified === true ? (
                <div className="notice notice--info">
                  <Icon name="check" size={16} />
                  <span>
                    <strong>Toolchain ready.</strong> Pinned tools were installed from
                    rokit.toml and the starter project passed the Rojo build check.
                  </span>
                </div>
              ) : result.toolchain.attempted ? (
                <div className="notice notice--danger wizard-result__attention" role="alert">
                  <Icon name="alert" size={16} />
                  <div>
                    <strong>Project created, but toolchain setup needs attention.</strong>
                    {result.toolchain.error ? (
                      <p className="wizard-result__error">{result.toolchain.error}</p>
                    ) : null}
                    {result.toolchain.guidance.length > 0 ? (
                      <ul className="wizard-result__guidance">
                        {result.toolchain.guidance.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="notice notice--info">
                  <Icon name="info" size={16} />
                  <div>
                    <strong>Toolchain installation was skipped.</strong>
                    {result.toolchain.guidance.length > 0 ? (
                      <ul className="wizard-result__guidance">
                        {result.toolchain.guidance.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            <footer className="wizard__footer">
              <button type="button" className="btn btn--primary" onClick={onClose}>
                Done
              </button>
            </footer>
          </>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)}>
            <header className="wizard__head">
              <div className="wizard__icon" aria-hidden="true">
                <Icon name="folderPlus" size={21} />
              </div>
              <div>
                <p className="eyebrow">Scaffold wizard</p>
                <h2 id={modalTitleId}>New project</h2>
                <p className="wizard__subtitle">
                  Create a Rojo-ready Luau project with a pinned Rokit toolchain and a
                  versioned .rbxsetup.json manifest.
                </p>
              </div>
              <button
                type="button"
                className="icon-btn wizard__close"
                aria-label="Close scaffold wizard"
                onClick={onClose}
                disabled={busy}
              >
                <Icon name="close" size={17} />
              </button>
            </header>

            <div className="wizard__body">
              {error ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={16} />
                  <span>{error}</span>
                </div>
              ) : null}

              <section className="wizard-section">
                <h3>Project</h3>
                <div className="wizard-field">
                  <label htmlFor="scaffold-name">Project name</label>
                  <input
                    ref={nameInputRef}
                    id="scaffold-name"
                    type="text"
                    value={projectName}
                    onChange={(event) => setProjectName(event.target.value)}
                    placeholder="e.g. Neon Runners"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy}
                  />
                  {nameError ? (
                    <p className="field-error" role="alert">
                      {nameError}
                    </p>
                  ) : (
                    <p className="field-hint">
                      Spaces and Unicode are supported. The name becomes the new project folder.
                    </p>
                  )}
                </div>

                <div className="wizard-field">
                  <label htmlFor="scaffold-parent">Parent folder</label>
                  <div className="input-group">
                    <input
                      id="scaffold-parent"
                      type="text"
                      value={parentDir}
                      onChange={(event) => setParentDir(event.target.value)}
                      placeholder="Choose where the new project folder will be created"
                      spellCheck={false}
                      autoComplete="off"
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={() => void chooseParentFolder()}
                      disabled={busy}
                    >
                      Browse…
                    </button>
                  </div>
                </div>

                {targetPreview ? (
                  <div className="wizard-target">
                    <span>Target folder</span>
                    <code>{targetPreview}</code>
                  </div>
                ) : null}
              </section>

              <section className="wizard-section">
                <h3>Template</h3>
                <div className="wizard-template">
                  <div className="wizard-template__icon" aria-hidden="true">
                    <Icon name="file" size={18} />
                  </div>
                  <div className="wizard-template__body">
                    <h4>Luau + Rojo starter</h4>
                    <p>
                      Rojo place with shared, server, and client scripts, Wally manifest, and
                      .rbxsetup.json. Template version 1.
                    </p>
                  </div>
                  <StatusPill tone="accent">Selected</StatusPill>
                </div>
              </section>

              <section className="wizard-section">
                <h3>Toolchain</h3>
                <div className="chips wizard-required-chips">
                  <span className="chip">Rokit · pinned versions</span>
                  <span className="chip">Rojo</span>
                  <span className="chip">Wally</span>
                </div>
                <div className="wizard-tools">
                  {TOOL_DETAILS.map((tool) => (
                    <label
                      key={tool.key}
                      className={`wizard-tool ${tools[tool.key] ? 'is-checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={tools[tool.key]}
                        onChange={() => toggleTool(tool.key)}
                        disabled={busy}
                      />
                      <span>
                        <strong>{tool.name}</strong>
                        <span>{tool.description}</span>
                      </span>
                    </label>
                  ))}
                </div>

                <div className="wizard-preflight" aria-label="Toolchain preflight">
                  {preflightError ? (
                    <p className="field-error" role="alert">
                      Preflight check failed: {preflightError}
                    </p>
                  ) : (
                    <>
                      <div className="wizard-preflight__row">
                        <span
                          className={`status-dot status-dot--${
                            preflightLoading ? 'neutral' : rokitAvailable ? 'success' : 'warning'
                          }`}
                          aria-hidden="true"
                        />
                        <strong>Rokit</strong>
                        <span className="wizard-preflight__detail" title={preflight?.rokit.path ?? undefined}>
                          {preflightLoading
                            ? 'Checking…'
                            : rokitAvailable
                              ? `${preflight?.rokit.version ?? 'Ready'} · ${preflight?.rokit.path ?? ''}`
                              : preflight?.rokit.message ?? 'Not found'}
                        </span>
                        {!preflightLoading ? (
                          <StatusPill tone={rokitAvailable ? 'success' : 'warning'}>
                            {rokitAvailable ? 'Ready' : 'Missing'}
                          </StatusPill>
                        ) : null}
                      </div>
                      <div className="wizard-preflight__row">
                        <span
                          className={`status-dot status-dot--${
                            preflightLoading ? 'neutral' : gitAvailable ? 'success' : 'warning'
                          }`}
                          aria-hidden="true"
                        />
                        <strong>Git</strong>
                        <span className="wizard-preflight__detail" title={preflight?.git.path ?? undefined}>
                          {preflightLoading
                            ? 'Checking…'
                            : gitAvailable
                              ? `${preflight?.git.version ?? 'Ready'} · ${preflight?.git.path ?? ''}`
                              : preflight?.git.message ?? 'Not found'}
                        </span>
                        {!preflightLoading ? (
                          <StatusPill tone={gitAvailable ? 'success' : 'warning'}>
                            {gitAvailable ? 'Ready' : 'Missing'}
                          </StatusPill>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
              </section>

              <section className="wizard-section">
                <h3>Git &amp; installation</h3>
                <div className="wizard-checks">
                  <label className={`wizard-check ${gitCheckboxDisabled ? 'is-disabled' : ''}`}>
                    <input
                      type="checkbox"
                      checked={gitInit && gitAvailable}
                      onChange={(event) => setGitInit(event.target.checked)}
                      disabled={busy || gitCheckboxDisabled}
                    />
                    <span>
                      <strong>Initialize a local Git repository</strong>
                      <span>
                        Runs git init in the new project. No commit is created and no remote is
                        added.
                      </span>
                    </span>
                  </label>
                  <label
                    className={`wizard-check ${toolchainCheckboxDisabled ? 'is-disabled' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={installToolchain && rokitAvailable}
                      onChange={(event) => setInstallToolchain(event.target.checked)}
                      disabled={busy || toolchainCheckboxDisabled}
                    />
                    <span>
                      <strong>Install pinned tools with Rokit now</strong>
                      <span>
                        Runs rokit install in the new project, then verifies the pinned tools
                        and starter with rojo build. Tools are downloaded into your Rokit cache;
                        if Rokit needs first-time tool approval, you will get the exact command
                        to run.
                      </span>
                    </span>
                  </label>
                </div>
              </section>
            </div>

            <footer className="wizard__footer">
              <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn--primary" disabled={!canSubmit}>
                <Icon name={busy ? 'refresh' : 'folderPlus'} size={16} />
                {busy ? 'Creating project…' : 'Create project'}
              </button>
            </footer>
          </form>
        )}
      </section>
    </div>
  )
}
