import { useCallback, useEffect, useState } from 'react'
import {
  baseName,
  formatFileSize,
  isLuauOrLuaPath,
  normalizeRelativePath,
  type CodeWorkspaceController
} from '../hooks/useCodeWorkspace'
import { FileTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'
import { MonacoCodeEditor } from './MonacoCodeEditor'
import '../styles/code-enhancements.css'

interface QuickEditorModalProps {
  code: CodeWorkspaceController
  editorFontSize: number
  canOpenDiffForActiveFile: boolean
  onOpenActiveFileDiff: () => void
  onClose: () => void
}

export function QuickEditorModal({
  code,
  editorFontSize,
  canOpenDiffForActiveFile,
  onOpenActiveFileDiff,
  onClose
}: QuickEditorModalProps): React.JSX.Element {
  const { activeTab, activePath, dirty, saving, fileLoading } = code
  const [showLoadingSpinner, setShowLoadingSpinner] = useState(false)
  const isTabLoading = Boolean(activeTab?.loading)

  useEffect(() => {
    if (!isTabLoading) {
      setShowLoadingSpinner(false)
      return
    }
    const timer = window.setTimeout(() => {
      setShowLoadingSpinner(true)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [isTabLoading, activePath])

  const handleSoftClose = useCallback(() => {
    if (saving) {
      return
    }
    onClose()
  }, [onClose, saving])

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      if (
        saving ||
        document.querySelector('[role="alertdialog"]') ||
        document.querySelector('[data-testid="quick-open-dialog"]') ||
        code.editorRef.current?.hasDismissibleUi()
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      handleSoftClose()
    }
    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [code.editorRef, handleSoftClose, saving])

  return (
    <section
      className="quick-editor-modal editor-pane"
      role="dialog"
      aria-modal="true"
      aria-label="Quick editor"
      data-testid="quick-editor-modal"
    >
        <header className="quick-editor-modal__head">
          <div className="quick-editor-modal__tabs-wrap">
            {code.tabs.length > 0 ? (
              <div className="editor-tabs" role="tablist" aria-label="Open files">
                {code.tabs.map((tab) => {
                  const isActive = tab.path === activePath
                  return (
                    <div
                      key={tab.path}
                      className={`editor-tab ${isActive ? 'is-active' : ''} ${
                        tab.dirty ? 'is-dirty' : ''
                      }`}
                      role="presentation"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className="editor-tab__button"
                        title={tab.path}
                        onClick={() => void code.activateTab(tab.path)}
                        disabled={saving}
                      >
                        <FileTypeIcon path={tab.path} size={13} />
                        <span className="editor-tab__name">{baseName(tab.path)}</span>
                        {tab.dirty ? (
                          <span className="editor-tab__dirty" title="Unsaved changes" />
                        ) : null}
                        {tab.externalChanged ? (
                          <span
                            className="editor-tab__external"
                            title="Changed on disk"
                            aria-label="Changed on disk"
                          />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="editor-tab__close"
                        aria-label={`Close ${baseName(tab.path)}`}
                        title="Close tab (Ctrl+W)"
                        onClick={() => void code.handleCloseTab(tab.path)}
                        disabled={saving}
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <span className="quick-editor-modal__title">Quick Editor</span>
            )}
          </div>

          <div className="editor-actions quick-editor-modal__actions">
            {activeTab?.loadedFile ? (
              <>
                {dirty ? (
                  <span className="dirty-badge">Unsaved changes</span>
                ) : code.saveNotice ? (
                  <span className="save-note">{code.saveNotice}</span>
                ) : null}
                {isLuauOrLuaPath(activeTab.path) ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--small editor-tool-btn"
                    title={
                      code.formatEnabled
                        ? 'Format with StyLua'
                        : (code.formatBlockedMessage ?? 'StyLua unavailable')
                    }
                    aria-busy={code.formatting}
                    onClick={() => void code.handleFormat()}
                    disabled={saving || fileLoading || code.formatting || !code.formatEnabled}
                  >
                    {code.formatting ? 'Formatting…' : 'Format'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--ghost btn--small editor-tool-btn"
                  title={
                    code.lintEnabled
                      ? 'Lint workspace with Selene'
                      : (code.lintBlockedMessage ?? 'Selene unavailable')
                  }
                  aria-busy={code.linting}
                  onClick={() => void code.handleLint()}
                  disabled={saving || code.linting || !code.lintEnabled}
                >
                  {code.linting ? 'Linting…' : 'Lint'}
                </button>
                {canOpenDiffForActiveFile ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    title="Inspect diff for this file"
                    onClick={onOpenActiveFileDiff}
                    disabled={saving}
                  >
                    <Icon name="columns" size={12} />
                    Diff
                  </button>
                ) : null}
                {dirty ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={() => void code.handleDiscard()}
                    disabled={saving}
                  >
                    Discard
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => void code.handleReload()}
                  disabled={saving || fileLoading}
                  title="Reload from disk"
                >
                  <Icon name="refresh" size={13} />
                  Reload
                </button>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => void code.handleSave()}
                  disabled={!dirty || saving || fileLoading}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="icon-btn"
              aria-label="Close quick editor"
              title="Minimize to Chat (Esc)"
              data-testid="quick-editor-close"
              onClick={handleSoftClose}
              disabled={saving}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        {activePath ? (
          <div className="editor-filebar">
            <FileTypeIcon path={activePath} size={13} />
            <code title={activePath}>{activePath}</code>
            {activeTab?.loading ? <span className="save-note">Loading…</span> : null}
          </div>
        ) : null}

        {activeTab?.externalChanged && activeTab.loadedFile ? (
          <div
            className="notice notice--warning editor-conflict editor-external-change"
            role="alert"
            data-testid="external-change-banner"
          >
            <Icon name="alert" size={15} />
            <div className="editor-conflict__body">
              <strong>File changed on disk</strong>
              <span>Reload to discard local edits or keep yours.</span>
              <div className="editor-conflict__actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() => void code.handleExternalReload(activeTab.path)}
                  disabled={saving}
                >
                  Reload from disk
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => code.dismissExternalChanged(activeTab.path)}
                  disabled={saving}
                >
                  Keep mine
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {code.conflict && code.conflictIsActive ? (
          <div className="notice notice--warning editor-conflict" role="alert">
            <Icon name="alert" size={15} />
            <div className="editor-conflict__body">
              <strong>File changed on disk</strong>
              <span>{code.conflict.message}</span>
              <div className="editor-conflict__actions">
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() => void code.handleConflictReload()}
                  disabled={saving}
                >
                  Reload from disk
                </button>
                <button
                  type="button"
                  className="btn btn--danger-soft btn--small"
                  onClick={() => void code.handleOverwriteConflict()}
                  disabled={saving}
                >
                  Overwrite anyway
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <div className="editor-body">
          {!activeTab ? (
            <div className="editor-placeholder">
              <Icon name="code" size={24} />
              <h3>No file open</h3>
              <p>
                Pick a file from Explorer or press <kbd>Ctrl</kbd>+<kbd>P</kbd>.
              </p>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={code.openQuickOpenDialog}
              >
                <Icon name="search" size={13} />
                Quick Open
              </button>
            </div>
          ) : activeTab.loading ? (
            showLoadingSpinner ? (
              <div className="editor-placeholder" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>Opening {activeTab.path}…</p>
              </div>
            ) : (
              <div className="editor-placeholder" aria-hidden="true" />
            )
          ) : activeTab.error ? (
            <div className="editor-placeholder">
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={16} />
                <span>{activeTab.error}</span>
              </div>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => void code.openFile(activeTab.path)}
              >
                Retry
              </button>
            </div>
          ) : activeTab.loadedFile ? (
            <MonacoCodeEditor
              key={`${activeTab.path}:${code.editorRevision}`}
              ref={code.editorRef}
              filePath={activeTab.path}
              defaultValue={activeTab.draftContent}
              savedValue={activeTab.loadedFile.content}
              languageId={code.languageId}
              fontSize={editorFontSize}
              onDirtyChange={(nextDirty) => code.handleEditorDirtyChange(activeTab.path, nextDirty)}
              onCursorChange={code.handleCursorChange}
              onSave={() => void code.handleSave()}
              onBeforeDispose={(value, isDirtyValue) =>
                code.handleEditorBeforeDispose(activeTab.path, value, isDirtyValue)
              }
            />
          ) : (
            <div className="editor-placeholder" role="status">
              <span className="spinner" aria-hidden="true" />
              <p>Opening {activeTab.path}…</p>
            </div>
          )}
        </div>

        {code.lintResult &&
        code.lintResult.available &&
        (code.lintResult.diagnostics.length > 0 || code.lintResult.message) ? (
          <section
            className="problems-panel"
            aria-label="Problems"
            data-testid="problems-panel"
          >
            <div className="problems-panel__head">
              <button
                type="button"
                className="problems-panel__toggle"
                aria-expanded={code.problemsExpanded}
                onClick={() => code.setProblemsExpanded((previous) => !previous)}
              >
                <Icon name={code.problemsExpanded ? 'chevronDown' : 'chevronRight'} size={12} />
                <span>Problems</span>
                <span className="problems-panel__count">{code.lintResult.diagnostics.length}</span>
              </button>
              <span className="problems-panel__source">Selene</span>
            </div>
            {code.problemsExpanded ? (
              <div className="problems-panel__list">
                {code.lintResult.message ? (
                  <p className="problems-panel__message">{code.lintResult.message}</p>
                ) : null}
                {code.lintResult.diagnostics.map((diagnostic, index) => (
                  <button
                    key={`${diagnostic.path}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code}:${index}`}
                    type="button"
                    className={`problem-row problem-row--${diagnostic.severity}`}
                    title={`${diagnostic.path}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`}
                    onClick={() => code.handleOpenDiagnostic(diagnostic)}
                  >
                    <span
                      className={`problem-row__severity problem-row__severity--${diagnostic.severity}`}
                    >
                      {diagnostic.severity === 'error' ? 'Error' : 'Warning'}
                    </span>
                    <span className="problem-row__loc">
                      <code>{normalizeRelativePath(diagnostic.path)}</code>
                      <span>
                        :{diagnostic.line}:{diagnostic.column}
                      </span>
                    </span>
                    <span className="problem-row__message">{diagnostic.message}</span>
                    {diagnostic.code ? (
                      <span className="problem-row__code">{diagnostic.code}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {activeTab?.loadedFile ? (
          <div className="editor-statusbar" data-testid="editor-statusbar">
            <div className="editor-statusbar__group">
              <span className="editor-statusbar__item">
                Ln {code.cursor.line}, Col {code.cursor.column}
              </span>
              <span className="editor-statusbar__sep" aria-hidden="true">
                ·
              </span>
              <span className="language-badge" title="Language">
                {code.languageBadge}
              </span>
              <span className="editor-statusbar__sep" aria-hidden="true">
                ·
              </span>
              <span className="editor-statusbar__item">
                {formatFileSize(activeTab.loadedFile.size)}
              </span>
            </div>
            <div className="editor-statusbar__group">
              {activePath ? (
                <span
                  className="editor-statusbar__item editor-statusbar__path"
                  title={activePath}
                >
                  {baseName(activePath)}
                </span>
              ) : null}
              <span
                className={`editor-statusbar__state ${
                  code.conflictIsActive
                    ? 'editor-statusbar__state--warn'
                    : dirty
                      ? 'editor-statusbar__state--dirty'
                      : 'editor-statusbar__state--saved'
                }`}
              >
                {code.statusText}
              </span>
            </div>
          </div>
        ) : null}
      </section>
  )
}
