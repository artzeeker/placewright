import { useEffect, useMemo, useRef, useState } from 'react'
import type { GitFileEntry, Project } from '@shared/contracts'
import {
  FILE_STATUS_LABELS,
  sectionStatus,
  type ChangeSection,
  type GitWorkspaceController
} from '../hooks/useGitWorkspace'
import { formatRelativeTime } from '../lib/format'
import {
  buildGitFileTree,
  flattenGitTreeFiles,
  type GitTreeNode
} from '../lib/gitFileTree'
import { classifyMediaPath } from '../lib/chatRichContent'
import { FileTypeIcon, FolderTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'
import { ReviewPanel } from './ReviewPanel'
import { DiffModeToggle, SideBySideDiff, type DiffViewMode } from './SideBySideDiff'
import { StatusPill } from './StatusPill'

export type DiffSource = 'review' | 'git' | 'commit'

const COMPACT_STATUS_CODES: Record<GitFileEntry['status'] | 'conflicted', string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'U',
  typechange: 'T',
  conflicted: '!'
}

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

interface QuickDiffModalProps {
  project: Project
  git: GitWorkspaceController
  source: DiffSource
  diffViewMode: DiffViewMode
  reviewCloseSignal: number
  reviewFocusTarget: {
    sessionId: string
    partId: string
    path: string
    nonce: number
  } | null
  onChangeSource: (source: DiffSource) => void
  onChangeDiffViewMode: (mode: DiffViewMode) => void
  onClose: () => void
  onReviewFilesChanged: () => void
  onOpenInEditor: (relativePath: string) => void
  onOpenMediaFile?: (relativePath: string) => void
  onAuditPaths: (paths: string[]) => void
  onOpenRequestedChat: (sessionId: string, draftPrompt?: string) => void
}

export function QuickDiffModal({
  project,
  git,
  source,
  diffViewMode,
  reviewCloseSignal,
  reviewFocusTarget,
  onChangeSource,
  onChangeDiffViewMode,
  onClose,
  onReviewFilesChanged,
  onOpenInEditor,
  onOpenMediaFile,
  onAuditPaths,
  onOpenRequestedChat
}: QuickDiffModalProps): React.JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())
  const hasCommitTarget = Boolean(git.selectedCommitHash)
  const gitDirtyCount = git.status?.isRepo ? git.status.files.length : 0
  const unstagedTree = useMemo(() => buildGitFileTree(git.unstagedFiles), [git.unstagedFiles])
  const stagedTree = useMemo(() => buildGitFileTree(git.stagedFiles), [git.stagedFiles])

  const flatGitFiles = useMemo(() => {
    const items: Array<{ entry: GitFileEntry; section: ChangeSection }> = []
    for (const entry of flattenGitTreeFiles(unstagedTree)) {
      items.push({ entry, section: 'unstaged' })
    }
    for (const entry of flattenGitTreeFiles(stagedTree)) {
      items.push({ entry, section: 'staged' })
    }
    return items
  }, [unstagedTree, stagedTree])

  const activeGitEntry = useMemo(() => {
    if (!git.diffTarget || !git.status?.files) {
      return null
    }
    return git.status.files.find((file) => file.path === git.diffTarget?.path) ?? null
  }, [git.diffTarget, git.status])
  const diffTargetIsDeleted = Boolean(
    activeGitEntry &&
      (sectionStatus(activeGitEntry, git.diffTarget?.staged ? 'staged' : 'unstaged') === 'deleted' ||
        activeGitEntry.workTreeStatus === 'D')
  )
  const diffTargetIsMedia = Boolean(
    git.diffTarget && classifyMediaPath(git.diffTarget.path) && !diffTargetIsDeleted
  )

  const commitPatch = git.commitDetail?.patch ?? ''
  const commitPatchLines = useMemo(() => {
    if (!commitPatch.trim()) {
      return []
    }
    return commitPatch
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
  }, [commitPatch])

  useEffect(() => {
    const timer = requestAnimationFrame(() => closeRef.current?.focus())
    return () => cancelAnimationFrame(timer)
  }, [])

  // Auto-select first changed Git file when opening the Git Changes tab with no active target.
  useEffect(() => {
    if (source !== 'git' || git.diffTarget || !git.status?.isRepo || git.status.files.length === 0) {
      return
    }
    if (flatGitFiles.length > 0) {
      const first = flatGitFiles[0]
      git.handleSelectDiff(first.entry.path, first.section === 'staged')
    }
  }, [source, git, flatGitFiles])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (document.querySelector('[role="alertdialog"]')) {
        return
      }
      if (event.key === 'Escape') {
        if (document.querySelector('.review-qa-lightbox')) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (source !== 'git' || flatGitFiles.length === 0) {
        return
      }
      const target = event.target as HTMLElement | null
      if (target && target.closest('input, textarea, select, [contenteditable="true"]')) {
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const currentIndex = flatGitFiles.findIndex(
          (item) =>
            item.entry.path === git.diffTarget?.path &&
            (item.section === 'staged') === Boolean(git.diffTarget?.staged)
        )
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex =
          currentIndex < 0
            ? 0
            : (currentIndex + delta + flatGitFiles.length) % flatGitFiles.length
        const nextItem = flatGitFiles[nextIndex]
        git.handleSelectDiff(nextItem.entry.path, nextItem.section === 'staged')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [source, flatGitFiles, git, onClose])

  function toggleDir(section: ChangeSection, folderPath: string): void {
    const key = `${section}:${folderPath}`
    setCollapsedDirs((current) => {
      const next = new Set(current)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  function renderTreeNodes(
    nodes: GitTreeNode[],
    section: ChangeSection
  ): React.JSX.Element[] {
    const isStaged = section === 'staged'
    const folderActionLabel = isStaged ? 'Unstage' : 'Stage'

    return nodes.map((node) => {
      if (node.kind === 'folder') {
        const key = `${section}:${node.path}`
        const isCollapsed = collapsedDirs.has(key)
        return (
          <div className="git-tree__node" key={`folder-${key}`}>
            <div className="git-tree__folder">
              <button
                type="button"
                className="git-tree__folder-btn"
                aria-expanded={!isCollapsed}
                title={node.path}
                onClick={() => toggleDir(section, node.path)}
              >
                <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={12} />
                <FolderTypeIcon path={node.path} open={!isCollapsed} size={13} />
                <span className="git-tree__folder-name">{node.name}</span>
              </button>
              <div className="git-tree__folder-actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--small git-file__action git-file__action--icon"
                  disabled={git.busy}
                  aria-label={`${folderActionLabel} folder ${node.path}`}
                  title={`${folderActionLabel} folder`}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (isStaged) {
                      void git.handleUnstage(node.filePaths)
                    } else {
                      void git.handleStage(node.filePaths)
                    }
                  }}
                >
                  <Icon name={isStaged ? 'minus' : 'plus'} size={12} />
                </button>
              </div>
              <span className="git-tree__folder-count">{node.fileCount}</span>
            </div>
            {!isCollapsed ? (
              <div className="git-tree__children">
                {renderTreeNodes(node.children, section)}
              </div>
            ) : null}
          </div>
        )
      }

      const entry = node.entry
      const displayStatus = sectionStatus(entry, section)
      const statusClass = entry.conflicted ? 'conflicted' : displayStatus
      const statusLabel = FILE_STATUS_LABELS[displayStatus]
      const compactCode = entry.conflicted
        ? COMPACT_STATUS_CODES.conflicted
        : (COMPACT_STATUS_CODES[displayStatus] ?? '?')
      const isActive =
        git.diffTarget?.path === entry.path && Boolean(git.diffTarget.staged) === isStaged
      const actionLabel = isStaged ? 'Unstage' : entry.conflicted ? 'Resolve' : 'Stage'

      return (
        <div
          key={`file-${section}-${entry.path}`}
          className={`quick-diff-modal__file ${isActive ? 'is-active' : ''}`}
          data-testid={`quick-diff-file-${section}-${entry.path}`}
        >
          <button
            type="button"
            className="quick-diff-modal__file-btn"
            title={entry.path}
            onClick={() => {
              if (
                classifyMediaPath(entry.path) &&
                onOpenMediaFile &&
                displayStatus !== 'deleted' &&
                entry.workTreeStatus !== 'D'
              ) {
                onOpenMediaFile(entry.path)
                return
              }
              git.handleSelectDiff(entry.path, isStaged)
            }}
          >
            <FileTypeIcon path={entry.path} size={13} className="git-file__icon" />
            <span className="quick-diff-modal__file-name">{node.name}</span>
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small quick-diff-modal__file-action"
            disabled={git.busy}
            aria-label={`${actionLabel} ${entry.path}`}
            title={actionLabel}
            onClick={(event) => {
              event.stopPropagation()
              if (isStaged) {
                void git.handleUnstage([entry.path])
              } else {
                void git.handleStage([entry.path])
              }
            }}
          >
            <Icon
              name={isStaged ? 'minus' : entry.conflicted ? 'check' : 'plus'}
              size={12}
            />
          </button>
          <span
            className={`git-file__badge git-file__badge--${statusClass}`}
            title={statusLabel}
            aria-label={statusLabel}
          >
            {compactCode}
          </span>
        </div>
      )
    })
  }

  return (
    <section
      className="quick-diff-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Quick diff"
      data-testid="quick-diff-modal"
      tabIndex={-1}
    >
        <header className="quick-diff-modal__head">
          <div className="quick-diff-modal__head-left">
            <div className="workspace-diff-switch" role="group" aria-label="Diff source">
              <button
                type="button"
                data-testid="diff-subtab-git"
                className={`workspace-seg-btn ${source === 'git' ? 'is-active' : ''}`}
                aria-pressed={source === 'git'}
                onClick={() => onChangeSource('git')}
              >
                Git Changes
                {gitDirtyCount > 0 ? ` (${gitDirtyCount})` : ''}
              </button>
              <button
                type="button"
                data-testid="diff-subtab-review"
                className={`workspace-seg-btn ${source === 'review' ? 'is-active' : ''}`}
                aria-pressed={source === 'review'}
                onClick={() => onChangeSource('review')}
              >
                Turn History
              </button>
              {hasCommitTarget || source === 'commit' ? (
                <button
                  type="button"
                  data-testid="diff-subtab-commit"
                  className={`workspace-seg-btn ${source === 'commit' ? 'is-active' : ''}`}
                  aria-pressed={source === 'commit'}
                  onClick={() => onChangeSource('commit')}
                >
                  Commit
                </button>
              ) : null}
            </div>
          </div>

          <div className="quick-diff-modal__head-right">
            {source !== 'commit' ? (
              <DiffModeToggle mode={diffViewMode} onChange={onChangeDiffViewMode} />
            ) : null}
            <button
              ref={closeRef}
              type="button"
              className="icon-btn"
              aria-label="Close diff"
              title="Close (Esc / Ctrl+W)"
              data-testid="quick-diff-close"
              onClick={onClose}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="quick-diff-modal__body">
          {source === 'review' ? (
            <ReviewPanel
              embedded
              diffViewMode={diffViewMode}
              project={project}
              closeSignal={reviewCloseSignal}
              focusTarget={reviewFocusTarget}
              onGoChat={onClose}
              onFilesChanged={onReviewFilesChanged}
              onOpenInEditor={onOpenInEditor}
              onOpenMediaFile={onOpenMediaFile}
              onAuditPaths={(paths) => {
                onClose()
                onAuditPaths(paths)
              }}
              onOpenRequestedChat={(sessionId, draftPrompt) => {
                onClose()
                onOpenRequestedChat(sessionId, draftPrompt)
              }}
            />
          ) : source === 'commit' ? (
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
          ) : (
            <div className="quick-diff-modal__git-layout">
              <aside className="quick-diff-modal__sidebar" aria-label="Changed files">
                {!git.status?.isRepo ? (
                  <div className="quick-diff-modal__sidebar-empty">
                    <p>Not a Git repository.</p>
                  </div>
                ) : git.status.files.length === 0 ? (
                  <div className="quick-diff-modal__sidebar-empty">
                    <Icon name="check" size={16} />
                    <span>Working tree clean</span>
                  </div>
                ) : (
                  <>
                    <div className="quick-diff-modal__group">
                      <div className="quick-diff-modal__group-head">
                        <span>Changes ({git.unstagedFiles.length})</span>
                        {git.unstagedFiles.length > 0 ? (
                          <button
                            type="button"
                            className="btn btn--ghost btn--small"
                            disabled={git.busy}
                            onClick={git.handleStageAll}
                          >
                            Stage all
                          </button>
                        ) : null}
                      </div>
                      {git.unstagedFiles.length === 0 ? (
                        <p className="quick-diff-modal__group-empty">No unstaged changes.</p>
                      ) : (
                        <div className="git-tree">
                          {renderTreeNodes(unstagedTree, 'unstaged')}
                        </div>
                      )}
                    </div>

                    <div className="quick-diff-modal__group">
                      <div className="quick-diff-modal__group-head">
                        <span>Staged ({git.stagedFiles.length})</span>
                        {git.stagedFiles.length > 0 ? (
                          <button
                            type="button"
                            className="btn btn--ghost btn--small"
                            disabled={git.busy}
                            onClick={git.handleUnstageAll}
                          >
                            Unstage all
                          </button>
                        ) : null}
                      </div>
                      {git.stagedFiles.length === 0 ? (
                        <p className="quick-diff-modal__group-empty">Nothing staged.</p>
                      ) : (
                        <div className="git-tree">
                          {renderTreeNodes(stagedTree, 'staged')}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </aside>

              <div className="quick-diff-modal__viewer">
                {git.diffTarget ? (
                  <div className="workspace-git-diff" data-testid="git-diff-preview">
                    <header className="workspace-diff-head">
                      <div className="workspace-diff-head__title">
                        <span className="workspace-diff-head__eyebrow">
                          {git.diffTarget.staged ? 'Staged diff' : 'Working tree diff'}
                        </span>
                        <strong title={git.diffTarget.path}>{git.diffTarget.path}</strong>
                      </div>
                      <div className="workspace-diff-head__actions">
                        {git.diffData?.binary ? (
                          <StatusPill tone="warning">Binary</StatusPill>
                        ) : null}
                        {git.diffData?.truncated ? (
                          <StatusPill tone="warning">Truncated</StatusPill>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          data-testid="quick-diff-stage-toggle"
                          disabled={git.busy}
                          onClick={() =>
                            git.diffTarget?.staged
                              ? void git.handleUnstage([git.diffTarget.path])
                              : void git.handleStage([git.diffTarget!.path])
                          }
                        >
                          {git.diffTarget.staged ? 'Unstage' : 'Stage'}
                        </button>
                        {!git.diffTarget.staged &&
                        activeGitEntry &&
                        !activeGitEntry.conflicted ? (
                          <button
                            type="button"
                            className="btn btn--danger-soft btn--small"
                            disabled={git.busy}
                            onClick={() => void git.handleDiscard(activeGitEntry)}
                          >
                            Discard
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn--secondary btn--small"
                          onClick={() =>
                            diffTargetIsMedia && onOpenMediaFile
                              ? onOpenMediaFile(git.diffTarget!.path)
                              : onOpenInEditor(git.diffTarget!.path)
                          }
                        >
                          <Icon name={diffTargetIsMedia ? 'play' : 'code'} size={13} />
                          {diffTargetIsMedia ? 'Preview' : 'Edit'}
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
                          <SideBySideDiff
                            file={git.diffFile}
                            mode={diffViewMode}
                            projectId={project.id}
                          />
                        ) : !git.diffData.diff.trim() ? (
                          <div className="git-diff-drawer__state" data-testid="git-diff-empty">
                            <Icon name="file" size={22} />
                            <p>No textual changes to preview.</p>
                          </div>
                        ) : (
                          <>
                            <SideBySideDiff
                              file={git.diffFile}
                              mode={diffViewMode}
                              projectId={project.id}
                            />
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
                    <p>
                      {gitDirtyCount > 0
                        ? 'Select a file from the list to inspect its diff.'
                        : 'Working tree clean — no changes to diff.'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
  )
}
