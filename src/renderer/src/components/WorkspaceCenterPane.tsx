import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  Project
} from '@shared/contracts'
import type { ChatWorkspaceController } from '../hooks/useChatWorkspace'
import {
  baseName,
  formatFileSize,
  isLuauOrLuaPath,
  normalizeRelativePath,
  type CodeWorkspaceController
} from '../hooks/useCodeWorkspace'
import type { GitWorkspaceController } from '../hooks/useGitWorkspace'
import { formatRelativeTime } from '../lib/format'
import { ChatView } from './ChatView'
import { Icon } from './Icon'
import { MonacoCodeEditor } from './MonacoCodeEditor'
import { ReviewPanel } from './ReviewPanel'
import { SideBySideDiff } from './SideBySideDiff'
import { StatusPill } from './StatusPill'
import '../styles/code-enhancements.css'

export type CenterMode = 'chat' | 'editor' | 'diff'
export type DiffSource = 'review' | 'git' | 'commit'

function patchLineClass(line: string): string {
  if (line.startsWith('@@')) return 'commit-patch__line--hunk'
  if (
    line.startsWith('diff --git') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode') ||
    line.startsWith('old mode') ||
    line.startsWith('new mode') ||
    line.startsWith('similarity index') ||
    line.startsWith('rename from') ||
    line.startsWith('rename to') ||
    line.startsWith('Binary files')
  ) {
    return 'commit-patch__line--meta'
  }
  if (line.startsWith('+')) return 'commit-patch__line--add'
  if (line.startsWith('-')) return 'commit-patch__line--del'
  return 'commit-patch__line--context'
}

interface WorkspaceCenterPaneProps {
  project: Project
  chat: ChatWorkspaceController
  code: CodeWorkspaceController
  git: GitWorkspaceController
  agent: AgentDetection | null
  featureAgentConfig?: FeatureAgentConfig
  centerMode: CenterMode
  diffSource: DiffSource
  reviewCloseSignal?: number
  pendingChangesCount: number
  leftCollapsed: boolean
  rightCollapsed: boolean
  editorFontSize: number
  onChangeCenterMode: (mode: CenterMode) => void
  onChangeDiffSource: (source: DiffSource) => void
  onExpandLeft: () => void
  onExpandRight: () => void
  onReviewFilesChanged: () => void
  onFocusChat: () => void
  onSelectAgent: (agentId: AgentId) => void
  onSetChatFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoStarter: () => void
  onGoSettings: () => void
  onOpenCodeFile: (relativePath: string) => void
  onAuditPaths?: (paths: string[]) => void
}

export function WorkspaceCenterPane({
  project,
  chat,
  code,
  git,
  agent,
  featureAgentConfig,
  centerMode,
  diffSource,
  reviewCloseSignal = 0,
  pendingChangesCount,
  leftCollapsed,
  rightCollapsed,
  editorFontSize,
  onChangeCenterMode,
  onChangeDiffSource,
  onExpandLeft,
  onExpandRight,
  onReviewFilesChanged,
  onFocusChat,
  onSelectAgent,
  onSetChatFeatureAgent,
  onGoStarter,
  onGoSettings,
  onOpenCodeFile,
  onAuditPaths
}: WorkspaceCenterPaneProps): React.JSX.Element {
  const { activeTab, activePath, dirty, saving, fileLoading } = code
  const commitPatchLines = git.commitDetail?.patch?.trim()
    ? git.commitDetail.patch
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
    : []

  const hasGitDiffTarget = Boolean(git.diffTarget)
  const hasCommitTarget = Boolean(git.selectedCommitHash)
  const chatLive = chat.detail?.state === 'running' || chat.detail?.state === 'starting'

  return (
    <section className="workspace-center" aria-label="Chat, editor, and diff">
      <div className="workspace-center__head">
        <div className="workspace-center__left-controls">
          {leftCollapsed ? (
            <button
              type="button"
              className="icon-btn workspace-pane-reopen"
              aria-label="Expand Sessions pane"
              title="Show Chat sessions"
              onClick={onExpandLeft}
            >
              <Icon name="panelLeft" size={14} />
            </button>
          ) : null}
          <div className="code-tabs workspace-center__tabs" role="tablist" aria-label="Center workspace">
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'chat'}
              data-testid="center-tab-chat"
              className={`code-tab ${centerMode === 'chat' ? 'is-active' : ''}`}
              onClick={() => onChangeCenterMode('chat')}
            >
              <Icon name="message" size={14} />
              Chat
              {chatLive ? <span className="workspace-tab-dot is-live" aria-hidden="true" /> : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'editor'}
              data-testid="center-tab-editor"
              className={`code-tab ${centerMode === 'editor' ? 'is-active' : ''}`}
              onClick={() => onChangeCenterMode('editor')}
            >
              <Icon name="code" size={14} />
              Editor
              {code.codeDirty ? <span className="workspace-tab-dot is-dirty" aria-hidden="true" /> : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'diff'}
              data-testid="center-tab-diff"
              className={`code-tab ${centerMode === 'diff' ? 'is-active' : ''}`}
              onClick={() => onChangeCenterMode('diff')}
            >
              <Icon name="columns" size={14} />
              Diff
              {pendingChangesCount > 0 ? (
                <span className="workspace-tab-count">{pendingChangesCount}</span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="workspace-center__actions">
          {centerMode === 'editor' && activeTab?.loadedFile ? (
            <div className="editor-actions">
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
            </div>
          ) : centerMode === 'diff' ? (
            <div className="workspace-diff-switch" role="group" aria-label="Diff source">
              <button
                type="button"
                data-testid="diff-subtab-review"
                className={`workspace-seg-btn ${diffSource === 'review' ? 'is-active' : ''}`}
                aria-pressed={diffSource === 'review'}
                onClick={() => onChangeDiffSource('review')}
              >
                Agent Review
                {pendingChangesCount > 0 ? ` (${pendingChangesCount})` : ''}
              </button>
              <button
                type="button"
                data-testid="diff-subtab-git"
                className={`workspace-seg-btn ${diffSource === 'git' ? 'is-active' : ''}`}
                aria-pressed={diffSource === 'git'}
                onClick={() => onChangeDiffSource('git')}
              >
                Git Diff
              </button>
              {hasCommitTarget || diffSource === 'commit' ? (
                <button
                  type="button"
                  data-testid="diff-subtab-commit"
                  className={`workspace-seg-btn ${diffSource === 'commit' ? 'is-active' : ''}`}
                  aria-pressed={diffSource === 'commit'}
                  onClick={() => onChangeDiffSource('commit')}
                >
                  Commit
                </button>
              ) : null}
            </div>
          ) : null}
          {rightCollapsed ? (
            <button
              type="button"
              className="icon-btn workspace-pane-reopen"
              aria-label="Expand Explorer and Git pane"
              title="Show Explorer / Git (Ctrl+B)"
              onClick={onExpandRight}
            >
              <Icon name="panelRight" size={14} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Chat stays mounted so streaming output, scroll position, and drafts persist. */}
      <div className="workspace-center__body" hidden={centerMode !== 'chat'}>
        <ChatView
          chat={chat}
          activeProject={project}
          agent={agent}
          featureAgentConfig={featureAgentConfig}
          isActive={centerMode === 'chat'}
          onSelectAgent={onSelectAgent}
          onSetFeatureAgent={onSetChatFeatureAgent}
          onGoProjects={onGoStarter}
          onGoSettings={onGoSettings}
          onOpenCodeFile={onOpenCodeFile}
        />
      </div>

      {/* Editor kept mounted so toggling to Chat or Diff never discards Monaco state. */}
      <div className="editor-pane workspace-center__body" hidden={centerMode !== 'editor'}>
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
                    title="Close tab"
                    onClick={() => void code.handleCloseTab(tab.path)}
                    disabled={saving}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              )
            })}
          </div>
        ) : null}

        {activePath ? (
          <div className="editor-filebar">
            <Icon name="file" size={13} />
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

        {code.saveError ? (
          <div className="notice notice--danger editor-notice" role="alert">
            <Icon name="alert" size={15} />
            <span>{code.saveError}</span>
          </div>
        ) : null}

        {code.toolNotice ? (
          <div
            className={`notice editor-notice code-inline-notice code-inline-notice--${code.toolNotice.tone}`}
            role={code.toolNotice.tone === 'error' ? 'alert' : 'status'}
            data-testid="code-tool-notice"
          >
            <Icon name={code.toolNotice.tone === 'info' ? 'info' : 'alert'} size={15} />
            <span>{code.toolNotice.message}</span>
            <button
              type="button"
              className="code-inline-notice__dismiss"
              aria-label="Dismiss notice"
              title="Dismiss"
              onClick={() => code.setToolNotice(null)}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        ) : null}

        {code.lintResult && !code.lintResult.available && code.lintResult.message ? (
          <div
            className="notice editor-notice code-inline-notice code-inline-notice--info"
            role="status"
            data-testid="lint-unavailable"
          >
            <Icon name="info" size={15} />
            <span>{code.lintResult.message}</span>
            <button
              type="button"
              className="code-inline-notice__dismiss"
              aria-label="Dismiss lint notice"
              title="Dismiss"
              onClick={() => code.setLintResult(null)}
            >
              <Icon name="close" size={12} />
            </button>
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
            <div className="editor-placeholder" role="status">
              <span className="spinner" aria-hidden="true" />
              <p>Opening {activeTab.path}…</p>
            </div>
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
      </div>

      {centerMode === 'diff' ? (
        <div className="workspace-diff-body">
          {diffSource === 'review' ? (
            <ReviewPanel
              project={project}
              closeSignal={reviewCloseSignal}
              onGoChat={onFocusChat}
              onFilesChanged={onReviewFilesChanged}
              onOpenInEditor={code.handleOpenInEditor}
              onAuditPaths={onAuditPaths}
              onOpenRequestedChat={(sessionId, draftPrompt) => {
                chat.handleSelectSession(sessionId)
                if (draftPrompt) {
                  chat.handleInsertPrompt(draftPrompt)
                }
                onFocusChat()
              }}
            />
          ) : diffSource === 'commit' ? (
            <div className="workspace-commit-diff" data-testid="commit-detail">
              {git.commitDetailLoading ? (
                <div className="git-diff-drawer__state" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <p>Loading commit…</p>
                </div>
              ) : git.commitDetailError ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{git.commitDetailError}</span>
                </div>
              ) : git.commitDetail ? (
                <>
                  <header className="workspace-diff-head">
                    <div className="workspace-diff-head__title">
                      <span className="workspace-diff-head__eyebrow">
                        Commit <code>{git.commitDetail.commit.shortHash}</code>
                      </span>
                      <strong>{git.commitDetail.commit.subject}</strong>
                      <span className="workspace-diff-head__meta">
                        {git.commitDetail.commit.authorName} ·{' '}
                        {formatRelativeTime(git.commitDetail.commit.committedAt)}
                      </span>
                    </div>
                    <div className="workspace-diff-head__actions">
                      {git.github?.repo?.webUrl ? (
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() =>
                            void git.handleOpenGitHub(
                              `${git.github!.repo!.webUrl}/commit/${git.commitDetail!.commit.hash}`
                            )
                          }
                        >
                          <Icon name="external" size={13} />
                          GitHub
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Close commit diff"
                        title="Close commit diff (Ctrl+W)"
                        onClick={git.handleClearCommitDetail}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  </header>
                  {git.commitDetail.body ? (
                    <pre className="commit-detail__body">{git.commitDetail.body}</pre>
                  ) : null}
                  {commitPatchLines.length > 0 ? (
                    <pre className="commit-patch" data-testid="commit-patch">
                      {commitPatchLines.map((line, index) => (
                        <span
                          key={index}
                          className={`commit-patch__line ${patchLineClass(line)}`}
                        >
                          {line}
                          {'\n'}
                        </span>
                      ))}
                    </pre>
                  ) : (
                    <div className="git-diff-drawer__state">
                      <p>No patch text for this commit.</p>
                    </div>
                  )}
                </>
              ) : (
                <div className="git-diff-drawer__state">
                  <Icon name="git" size={22} />
                  <p>Select a commit in Git → History to inspect its patch.</p>
                </div>
              )}
            </div>
          ) : hasGitDiffTarget && git.diffTarget ? (
            <div className="workspace-git-diff" data-testid="git-diff-preview">
              <header className="workspace-diff-head">
                <div className="workspace-diff-head__title">
                  <span className="workspace-diff-head__eyebrow">
                    {git.diffTarget.staged ? 'Staged diff' : 'Working tree diff'}
                  </span>
                  <strong title={git.diffTarget.path}>{git.diffTarget.path}</strong>
                </div>
                <div className="workspace-diff-head__actions">
                  {git.diffData?.binary ? <StatusPill tone="warning">Binary</StatusPill> : null}
                  {git.diffData?.truncated ? (
                    <StatusPill tone="warning">Truncated</StatusPill>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    disabled={git.busy}
                    onClick={() =>
                      git.diffTarget?.staged
                        ? void git.handleUnstage([git.diffTarget.path])
                        : void git.handleStage([git.diffTarget!.path])
                    }
                  >
                    {git.diffTarget.staged ? 'Unstage' : 'Stage'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => code.handleOpenInEditor(git.diffTarget!.path)}
                  >
                    <Icon name="code" size={13} />
                    Open
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Close diff preview"
                    title="Close diff preview"
                    onClick={git.handleClearDiff}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              </header>
              <div className="workspace-git-diff__body">
                {git.diffLoading ? (
                  <div className="git-diff-drawer__state" role="status">
                    <span className="spinner" aria-hidden="true" />
                    <p>Loading diff…</p>
                  </div>
                ) : git.diffError ? (
                  <div className="notice notice--danger" role="alert">
                    <Icon name="alert" size={15} />
                    <span>{git.diffError}</span>
                  </div>
                ) : git.diffData && git.diffFile ? (
                  git.diffData.binary ? (
                    <SideBySideDiff file={git.diffFile} />
                  ) : !git.diffData.diff.trim() ? (
                    <div className="git-diff-drawer__state" data-testid="git-diff-empty">
                      <Icon name="file" size={22} />
                      <p>No textual changes to preview.</p>
                    </div>
                  ) : (
                    <>
                      <SideBySideDiff file={git.diffFile} />
                      {git.diffData.truncated ? (
                        <p className="git-diff-drawer__note">
                          Diff truncated — showing the beginning of the change.
                        </p>
                      ) : null}
                    </>
                  )
                ) : null}
              </div>
            </div>
          ) : (
            <div className="git-diff-drawer__state">
              <Icon name="git" size={24} />
              {git.status?.files && git.status.files.length > 0 ? (
                <>
                  <p>Pick a changed file from Git or below:</p>
                  <div className="workspace-diff-quicklist">
                    {git.status.files.slice(0, 12).map((entry) => (
                      <button
                        key={`${entry.staged ? 's' : 'u'}-${entry.path}`}
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() =>
                          git.handleToggleDiff(entry, entry.staged ? 'staged' : 'unstaged')
                        }
                      >
                        <Icon name="file" size={12} />
                        <span>{entry.path}</span>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p>Working tree clean — no changes to diff.</p>
              )}
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}
