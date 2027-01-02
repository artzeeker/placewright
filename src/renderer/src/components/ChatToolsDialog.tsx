import { useEffect, useRef } from 'react'
import type { Project } from '@shared/contracts'
import { auditBadge, type ChatToolModalTab, type ChatWorkspaceController } from '../hooks/useChatWorkspace'
import { formatRelativeTime } from '../lib/format'
import { Icon, type IconName } from './Icon'
import { StatusPill } from './StatusPill'

interface ChatToolsDialogProps {
  chat: ChatWorkspaceController
  activeProject: Project
  onOpenCodeFile?: (relativePath: string) => void
}

const MODAL_TABS: Array<{ id: ChatToolModalTab; label: string; icon: IconName }> = [
  { id: 'playbook', label: 'Playbook', icon: 'sparkles' },
  { id: 'guidance', label: 'Guidance', icon: 'file' },
  { id: 'audit', label: 'Audit', icon: 'shield' }
]

export function ChatToolsDialog({
  chat,
  activeProject,
  onOpenCodeFile
}: ChatToolsDialogProps): React.JSX.Element | null {
  const closeRef = useRef<HTMLButtonElement>(null)
  const activeTab = chat.activeToolModal

  useEffect(() => {
    if (!activeTab) {
      return
    }
    const timer = requestAnimationFrame(() => closeRef.current?.focus())
    return () => cancelAnimationFrame(timer)
  }, [activeTab])

  useEffect(() => {
    if (!activeTab) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        chat.closeToolModal()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeTab, chat])

  if (!activeTab || !activeProject.exists) {
    return null
  }

  return (
    <div
      className="chat-tools-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          chat.closeToolModal()
        }
      }}
    >
      <section
        className="chat-tools-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace context"
        data-testid="chat-tools-dialog"
      >
        <header className="chat-tools-dialog__head">
          <div className="chat-tools-dialog__title-group">
            <span className="chat-tools-dialog__icon" aria-hidden="true">
              <Icon name="sparkles" size={16} />
            </span>
            <h2>Workspace Context</h2>
          </div>

          <div className="chat-tools-dialog__tabs" role="tablist" aria-label="Context sections">
            {MODAL_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                data-testid={`chat-tools-tab-${tab.id}`}
                className={`chat-tools-dialog__tab ${activeTab === tab.id ? 'is-active' : ''}`}
                onClick={() => chat.openToolModal(tab.id)}
              >
                <Icon name={tab.icon} size={13} />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <button
            ref={closeRef}
            type="button"
            className="icon-btn"
            aria-label="Close workspace context"
            title="Close (Esc)"
            onClick={chat.closeToolModal}
          >
            <Icon name="close" size={15} />
          </button>
        </header>

        <div className="chat-tools-dialog__body">
          {chat.projectMapPreview ? (
            <section
              className="chat-tools-section"
              aria-label="Project architecture map preview"
              data-testid="project-map-preview"
            >
              <div className="chat-tools-section__head">
                <div className="chat-guidance-panel__titles">
                  <p className="eyebrow">AGENTS.md preview</p>
                  <h3>
                    Architecture map ({chat.projectMapPreview.scriptCount} scripts,{' '}
                    {chat.projectMapPreview.moduleCount} modules
                    {chat.projectMapPreview.includedStudioSummary ? ', + Studio' : ''})
                  </h3>
                </div>
                <div className="chat-tools-section__actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    data-testid="apply-project-map-btn"
                    onClick={() => void chat.handleApplyProjectMap()}
                    disabled={chat.applyingMap}
                  >
                    <Icon name="check" size={14} />
                    {chat.applyingMap ? 'Applying…' : 'Apply to AGENTS.md'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => chat.setProjectMapPreview(null)}
                  >
                    Back
                  </button>
                </div>
              </div>
              <pre className="chat-guidance-panel__content chat-tools-pre">
                {chat.projectMapPreview.markdown}
              </pre>
            </section>
          ) : activeTab === 'playbook' ? (
            <section
              className="chat-tools-section"
              aria-label="Roblox Playbook"
              data-testid="chat-playbook-panel"
            >
              <div className="chat-tools-section__head">
                <div className="chat-guidance-panel__titles">
                  <p className="eyebrow">Roblox Playbook</p>
                  <h3>Engineering &amp; Design Chapters</h3>
                </div>
                <div className="chat-tools-section__actions">
                  <label className="chat-playbook-automatch">
                    <input
                      type="checkbox"
                      checked={chat.playbookConfig?.autoMatch ?? true}
                      onChange={(event) => void chat.handleToggleAutoMatch(event.target.checked)}
                    />
                    <span>Auto-match prompts</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    data-testid="map-existing-game-btn"
                    onClick={() => void chat.handleMapExistingGame()}
                    disabled={chat.mappingProject}
                  >
                    <Icon name="folder" size={14} />
                    {chat.mappingProject ? 'Mapping…' : 'Map existing game'}
                  </button>
                </div>
              </div>
              {chat.playbookError ? (
                <p className="chat-guidance-panel__empty chat-audit-panel__empty--error" role="alert">
                  {chat.playbookError}
                </p>
              ) : null}
              <div className="chat-playbook-grid chat-playbook-grid--modal">
                {chat.playbookChapters.map((chapter) => {
                  const checked =
                    chat.playbookConfig?.enabledChapterIds.includes(chapter.id) ?? false
                  return (
                    <label
                      key={chapter.id}
                      className={`chat-playbook-card ${checked ? 'is-enabled' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => void chat.handleTogglePlaybookChapter(chapter.id)}
                      />
                      <div className="chat-playbook-card__body">
                        <div className="chat-playbook-card__title-row">
                          <strong>{chapter.title}</strong>
                          <span className="chat-playbook-card__meta">
                            {chapter.category} · ~{chapter.tokenEstimate}t
                          </span>
                        </div>
                        <p>{chapter.summary}</p>
                      </div>
                    </label>
                  )
                })}
              </div>
            </section>
          ) : activeTab === 'guidance' ? (
            <section className="chat-tools-section" aria-label="Project guidance">
              <div className="chat-tools-section__head">
                <div className="chat-guidance-panel__titles">
                  <p className="eyebrow">Project guidance</p>
                  <h3>AGENTS.md</h3>
                </div>
                <div className="chat-tools-section__actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    data-testid="map-existing-game-btn"
                    onClick={() => void chat.handleMapExistingGame()}
                    disabled={chat.mappingProject}
                  >
                    <Icon name="folder" size={14} />
                    {chat.mappingProject ? 'Mapping…' : 'Map existing game'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => {
                      chat.handleInsertGuidance()
                      chat.closeToolModal()
                    }}
                    disabled={
                      !chat.guidance ||
                      (!chat.detail && !chat.draftNewChat) ||
                      !chat.canUseProject
                    }
                  >
                    <Icon name="plus" size={14} />
                    Insert into message
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => {
                      chat.closeToolModal()
                      onOpenCodeFile?.('AGENTS.md')
                    }}
                    disabled={!chat.guidance}
                    title={
                      onOpenCodeFile
                        ? 'Open AGENTS.md in the code editor'
                        : 'Open the code editor to edit AGENTS.md'
                    }
                  >
                    <Icon name="code" size={14} />
                    Edit in Code
                  </button>
                </div>
              </div>
              {!chat.guidanceLoaded ? (
                <p className="chat-guidance-panel__empty">Loading guidance…</p>
              ) : chat.guidance ? (
                <pre className="chat-guidance-panel__content chat-tools-pre">{chat.guidance}</pre>
              ) : (
                <p className="chat-guidance-panel__empty">
                  {chat.guidanceError ??
                    'No AGENTS.md found in this project. Add AGENTS.md to give the agent project-specific guidance.'}
                </p>
              )}
            </section>
          ) : (
            <section
              className="chat-tools-section"
              aria-label="Permission audit"
              data-testid="permission-audit-panel"
            >
              <div className="chat-tools-section__head">
                <div className="chat-guidance-panel__titles">
                  <p className="eyebrow">Permission audit</p>
                  <h3>Recent decisions</h3>
                  <p className="chat-audit-panel__sub">
                    {chat.auditEntries.length} recorded decision
                    {chat.auditEntries.length === 1 ? '' : 's'} for {chat.activeProjectLabel}
                  </p>
                </div>
                <div className="chat-tools-section__actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void chat.loadPermissionAudit(chat.projectId)}
                    disabled={chat.auditLoading}
                    aria-busy={chat.auditLoading}
                  >
                    <Icon name="refresh" size={14} />
                    Refresh
                  </button>
                </div>
              </div>
              {chat.auditLoading && chat.auditEntries.length === 0 ? (
                <p className="chat-audit-panel__empty">Loading permission audit…</p>
              ) : chat.auditError ? (
                <p className="chat-audit-panel__empty chat-audit-panel__empty--error" role="alert">
                  {chat.auditError}
                </p>
              ) : chat.auditEntries.length === 0 ? (
                <p className="chat-audit-panel__empty">
                  No permission decisions recorded yet. Approvals and rejections will appear here.
                </p>
              ) : (
                <div className="chat-audit-panel__table-wrap">
                  <table className="chat-audit-table">
                    <thead>
                      <tr>
                        <th scope="col">Title</th>
                        <th scope="col">Decision</th>
                        <th scope="col">Option chosen</th>
                        <th scope="col">When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chat.auditEntries.map((entry) => {
                        const badge = auditBadge(entry)
                        return (
                          <tr key={entry.id}>
                            <td className="chat-audit-table__title" title={entry.title}>
                              {entry.title}
                            </td>
                            <td>
                              <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                            </td>
                            <td className="chat-audit-table__option">
                              {entry.selectedOptionName ?? '—'}
                            </td>
                            <td
                              className="chat-audit-table__time"
                              title={new Date(entry.createdAt).toLocaleString()}
                            >
                              {formatRelativeTime(entry.createdAt)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      </section>
    </div>
  )
}
