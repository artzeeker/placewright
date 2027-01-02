import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  FeatureAgentConfig,
  McpServerView,
  Project
} from '@shared/contracts'
import { useChatWorkspace } from '../hooks/useChatWorkspace'
import { useCodeWorkspace } from '../hooks/useCodeWorkspace'
import { useGitWorkspace } from '../hooks/useGitWorkspace'
import { AuditPanel } from './AuditPanel'
import { ChatSessionsPane } from './ChatSessionsPane'
import { CodeExplorerPane } from './CodeExplorerPane'
import { GitRightPane } from './GitRightPane'
import { GitGraphModal } from './GitGraphModal'
import { Icon } from './Icon'
import { KitsDialog } from './KitsDialog'
import { MediaPreviewModal } from './MediaPreviewModal'
import { QuickDiffModal, type DiffSource } from './QuickDiffModal'
import { QuickEditorModal } from './QuickEditorModal'
import {
  persistDiffViewMode,
  readStoredDiffViewMode,
  type DiffViewMode
} from './SideBySideDiff'
import { WorkspaceCenterPane } from './WorkspaceCenterPane'
import { classifyMediaPath } from '../lib/chatRichContent'

export type RightPaneTab = 'explorer' | 'git' | 'audit'

type ActiveOverlay =
  | { kind: 'diff'; source: DiffSource }
  | { kind: 'editor' }
  | { kind: 'media'; path: string }
  | { kind: 'graph' }
  | null

const LEFT_WIDTH_KEY = 'roblue:ws-sessions-w'
const RIGHT_WIDTH_KEY = 'roblue:ws-right-w'
const LEFT_COLLAPSED_KEY = 'roblue:ws-sessions-collapsed'
const RIGHT_COLLAPSED_KEY = 'roblue:ws-right-collapsed'

const LEFT_DEFAULT = 248
const LEFT_MIN = 200
const LEFT_MAX = 380
const RIGHT_DEFAULT = 300
const RIGHT_MIN = 240
const RIGHT_MAX = 500

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(Math.max(parsed, min), max)
  } catch {
    return fallback
  }
}

function readStoredBool(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

function persist(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Layout persistence is best-effort.
  }
}

export interface WorkspaceViewProps {
  project: Project | null
  agent: AgentDetection | null
  agents: AgentDetection[]
  activeAgentId: AgentId
  featureAgentConfig?: FeatureAgentConfig
  gitFeatureAgentConfig?: FeatureAgentConfig
  defaultModelByAgent?: Record<string, string>
  defaultEffortByAgent?: Record<string, string>
  mcpServers?: McpServerView[]
  editorFontSize: number
  autoStartChatProjectId: string | null
  initialChatDraft: string | null
  initialCodeFile: string | null
  toggleLeftSignal: number
  toggleRightSignal: number
  openChatSignal: number
  openEditorSignal?: number
  openDiffSignal?: number
  openGitSignal?: number
  openContextSignal?: number
  onContextOpenChange?: (open: boolean) => void
  onSelectAgent: (agentId: AgentId) => void
  onSetChatFeatureAgent?: (config: FeatureAgentConfig) => void
  onSetGitFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoStarter: () => void
  onGoSettings: () => void
  onDirtyChange?: (dirty: boolean) => void
  onAutoStartConsumed: () => void
  onInitialChatDraftConsumed: () => void
  onInitialCodeFileHandled: () => void
  onProjectsChanged: () => void
  onGitSummaryChange: (summary: { branch: string | null; dirtyCount: number }) => void
}

export function WorkspaceView({
  project,
  agent,
  agents,
  activeAgentId,
  featureAgentConfig,
  gitFeatureAgentConfig,
  defaultModelByAgent,
  defaultEffortByAgent,
  mcpServers = [],
  editorFontSize,
  autoStartChatProjectId,
  initialChatDraft,
  initialCodeFile,
  toggleLeftSignal,
  toggleRightSignal,
  openChatSignal,
  openEditorSignal = 0,
  openDiffSignal = 0,
  openGitSignal = 0,
  openContextSignal = 0,
  onContextOpenChange,
  onSelectAgent,
  onSetChatFeatureAgent,
  onSetGitFeatureAgent,
  onGoStarter,
  onGoSettings,
  onDirtyChange,
  onAutoStartConsumed,
  onInitialChatDraftConsumed,
  onInitialCodeFileHandled,
  onProjectsChanged,
  onGitSummaryChange
}: WorkspaceViewProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(null)
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>(() => readStoredDiffViewMode())
  const [rightTab, setRightTab] = useState<RightPaneTab>('explorer')
  const [auditScopePaths, setAuditScopePaths] = useState<string[] | null>(null)
  const [kitsOpen, setKitsOpen] = useState(false)
  const [reviewCloseSignal, setReviewCloseSignal] = useState(0)
  const [reviewFocusTarget, setReviewFocusTarget] = useState<{
    sessionId: string
    partId: string
    path: string
    nonce: number
  } | null>(null)
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredNumber(LEFT_WIDTH_KEY, LEFT_DEFAULT, LEFT_MIN, LEFT_MAX)
  )
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredNumber(RIGHT_WIDTH_KEY, RIGHT_DEFAULT, RIGHT_MIN, RIGHT_MAX)
  )
  const [leftCollapsed, setLeftCollapsed] = useState(() => readStoredBool(LEFT_COLLAPSED_KEY))
  const [rightCollapsed, setRightCollapsed] = useState(() => readStoredBool(RIGHT_COLLAPSED_KEY))

  const containerRef = useRef<HTMLDivElement>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const lastToggleLeftRef = useRef(toggleLeftSignal)
  const lastToggleRightRef = useRef(toggleRightSignal)
  const lastOpenChatRef = useRef(openChatSignal)
  const lastOpenEditorRef = useRef(openEditorSignal)
  const lastOpenDiffRef = useRef(openDiffSignal)
  const lastOpenGitRef = useRef(openGitSignal)
  const lastOpenContextRef = useRef(openContextSignal)
  const refreshGitRef = useRef<() => void>(() => undefined)
  const pruneCleanTabsRef = useRef<() => void>(() => undefined)
  const activeOverlayRef = useRef<ActiveOverlay>(activeOverlay)
  activeOverlayRef.current = activeOverlay

  useEffect(() => {
    setActiveOverlay(null)
  }, [projectId])

  const changeDiffViewMode = useCallback((mode: DiffViewMode) => {
    setDiffViewMode(mode)
    persistDiffViewMode(mode)
  }, [])

  const closeOverlay = useCallback(() => {
    if (activeOverlayRef.current?.kind === 'editor') {
      pruneCleanTabsRef.current()
    }
    setActiveOverlay(null)
  }, [])

  const handleFileOpened = useCallback(() => {
    setActiveOverlay({ kind: 'editor' })
  }, [])

  const handleLastTabClosed = useCallback(() => {
    setActiveOverlay((current) => (current?.kind === 'editor' ? null : current))
  }, [])

  const handleFilesMutated = useCallback(() => {
    refreshGitRef.current()
  }, [])

  const handleSearchShortcut = useCallback(() => {
    setRightCollapsed(false)
    persist(RIGHT_COLLAPSED_KEY, 'false')
    setRightTab('explorer')
  }, [])

  const handleDiffOpened = useCallback((kind: 'working' | 'commit') => {
    if (activeOverlayRef.current?.kind === 'editor') {
      pruneCleanTabsRef.current()
    }
    setActiveOverlay({ kind: 'diff', source: kind === 'commit' ? 'commit' : 'git' })
  }, [])

  const handleActivateChat = useCallback(() => {
    closeOverlay()
  }, [closeOverlay])

  const handleOpenMedia = useCallback((filePath: string) => {
    if (activeOverlayRef.current?.kind === 'editor') {
      pruneCleanTabsRef.current()
    }
    setActiveOverlay({ kind: 'media', path: filePath })
  }, [])

  const code = useCodeWorkspace({
    project,
    editorActive: activeOverlay?.kind === 'editor',
    onDirtyChange,
    initialFilePath: initialCodeFile,
    onInitialFilePathHandled: onInitialCodeFileHandled,
    onFileOpened: handleFileOpened,
    onMediaFileOpened: handleOpenMedia,
    onFilesMutated: handleFilesMutated,
    onSearchShortcut: handleSearchShortcut,
    onLastTabClosed: handleLastTabClosed
  })
  pruneCleanTabsRef.current = code.pruneCleanTabs

  const git = useGitWorkspace({
    project,
    activeAgentId,
    featureAgentConfig: gitFeatureAgentConfig,
    onProjectsChanged,
    onDiffOpened: handleDiffOpened,
    onGitSummaryChange
  })
  refreshGitRef.current = git.triggerRefresh

  const handleTurnFinished = useCallback(() => {
    void code.refreshCleanTabs()
    git.triggerRefresh()
  }, [code, git])

  const chat = useChatWorkspace({
    activeProject: project,
    agent,
    agents,
    activeAgentId,
    featureAgentConfig,
    defaultModelByAgent,
    defaultEffortByAgent,
    mcpServers,
    onActivateChat: handleActivateChat,
    onTurnFinished: handleTurnFinished,
    autoStartProjectId: autoStartChatProjectId,
    onAutoStartConsumed,
    initialDraftText: initialChatDraft,
    onInitialDraftConsumed: onInitialChatDraftConsumed
  })

  // Unified Ctrl+W across Quick Editor, Quick Diff, and active Chat.
  const ctrlWStateRef = useRef({
    projectId,
    activeOverlay,
    chat,
    code,
    git
  })
  ctrlWStateRef.current = { projectId, activeOverlay, chat, code, git }

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent): void => {
      const modifier = event.ctrlKey || event.metaKey
      if (!modifier || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'w') {
        return
      }
      const current = ctrlWStateRef.current
      if (!current.projectId) {
        return
      }
      if (
        document.querySelector('[role="alertdialog"]') ||
        document.querySelector('[data-testid="quick-open-dialog"]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()

      if (current.activeOverlay?.kind === 'editor') {
        if (current.code.activePath) {
          void current.code.handleCloseTab(current.code.activePath)
        } else {
          setActiveOverlay(null)
        }
        return
      }

      if (current.activeOverlay?.kind === 'diff') {
        if (document.querySelector('.review-qa-lightbox')) {
          setReviewCloseSignal((n) => n + 1)
          return
        }
        if (current.activeOverlay.source === 'git') {
          current.git.handleClearDiff()
        } else if (current.activeOverlay.source === 'commit') {
          current.git.handleClearCommitDetail()
        }
        setActiveOverlay(null)
        return
      }

      if (current.activeOverlay?.kind === 'media') {
        setActiveOverlay(null)
        return
      }

      if (current.activeOverlay?.kind === 'graph') {
        setActiveOverlay(null)
        return
      }

      if (current.chat.selectedSessionId || current.chat.draftNewChat) {
        current.chat.handleCloseActiveChat()
      }
    }
    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [])

  const toggleLeft = useCallback(() => {
    setLeftCollapsed((current) => {
      const next = !current
      persist(LEFT_COLLAPSED_KEY, String(next))
      return next
    })
  }, [])

  const toggleRight = useCallback(() => {
    setRightCollapsed((current) => {
      const next = !current
      persist(RIGHT_COLLAPSED_KEY, String(next))
      return next
    })
  }, [])

  const expandLeft = useCallback(() => {
    setLeftCollapsed(false)
    persist(LEFT_COLLAPSED_KEY, 'false')
  }, [])

  const expandRight = useCallback(() => {
    setRightCollapsed(false)
    persist(RIGHT_COLLAPSED_KEY, 'false')
  }, [])

  useEffect(() => {
    if (toggleLeftSignal !== lastToggleLeftRef.current) {
      lastToggleLeftRef.current = toggleLeftSignal
      toggleLeft()
    }
  }, [toggleLeftSignal, toggleLeft])

  useEffect(() => {
    if (toggleRightSignal !== lastToggleRightRef.current) {
      lastToggleRightRef.current = toggleRightSignal
      toggleRight()
    }
  }, [toggleRightSignal, toggleRight])

  useEffect(() => {
    if (openChatSignal !== lastOpenChatRef.current) {
      lastOpenChatRef.current = openChatSignal
      handleActivateChat()
    }
  }, [openChatSignal, handleActivateChat])

  useEffect(() => {
    if (openEditorSignal !== lastOpenEditorRef.current) {
      lastOpenEditorRef.current = openEditorSignal
      setActiveOverlay({ kind: 'editor' })
    }
  }, [openEditorSignal])

  useEffect(() => {
    if (openDiffSignal !== lastOpenDiffRef.current) {
      lastOpenDiffRef.current = openDiffSignal
      if (activeOverlayRef.current?.kind === 'editor') {
        pruneCleanTabsRef.current()
      }
      setActiveOverlay({
        kind: 'diff',
        source: 'git'
      })
    }
  }, [openDiffSignal])

  useEffect(() => {
    if (openGitSignal !== lastOpenGitRef.current) {
      lastOpenGitRef.current = openGitSignal
      setRightCollapsed(false)
      persist(RIGHT_COLLAPSED_KEY, 'false')
      setRightTab('git')
    }
  }, [openGitSignal])

  useEffect(() => {
    onContextOpenChange?.(chat.activeToolModal !== null)
  }, [chat.activeToolModal, onContextOpenChange])

  useEffect(() => {
    if (openContextSignal !== lastOpenContextRef.current) {
      lastOpenContextRef.current = openContextSignal
      if (chat.activeToolModal !== null) {
        chat.closeToolModal()
      } else {
        if (activeOverlayRef.current?.kind === 'editor') {
          pruneCleanTabsRef.current()
        }
        setActiveOverlay(null)
        chat.openToolModal('playbook')
      }
    }
  }, [openContextSignal, chat])

  const handleOpenDiffModal = useCallback(() => {
    if (activeOverlayRef.current?.kind === 'editor') {
      pruneCleanTabsRef.current()
    }
    setActiveOverlay({
      kind: 'diff',
      source: 'git'
    })
  }, [])

  const handleOpenEditorModal = useCallback(() => {
    setActiveOverlay({ kind: 'editor' })
  }, [])

  const handleOpenGraph = useCallback(() => {
    if (activeOverlayRef.current?.kind === 'editor') {
      pruneCleanTabsRef.current()
    }
    setActiveOverlay({ kind: 'graph' })
  }, [])

  const handleOpenChangeDiff = useCallback(
    (sessionId: string, partId: string, filePath: string) => {
      if (classifyMediaPath(filePath)) {
        handleOpenMedia(filePath)
        return
      }
      if (activeOverlayRef.current?.kind === 'editor') {
        pruneCleanTabsRef.current()
      }
      setReviewFocusTarget({ sessionId, partId, path: filePath, nonce: Date.now() })
      setActiveOverlay({ kind: 'diff', source: 'review' })
    },
    [handleOpenMedia]
  )

  useEffect(() => {
    if (initialChatDraft) {
      handleActivateChat()
    }
  }, [initialChatDraft, handleActivateChat])

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])

  const startResize = useCallback(
    (side: 'left' | 'right', event: React.MouseEvent) => {
      event.preventDefault()
      dragCleanupRef.current?.()
      const startX = event.clientX
      const startLeft = leftWidth
      const startRight = rightWidth
      document.body.classList.add('is-resizing-panes')

      const onMove = (moveEvent: MouseEvent): void => {
        const delta = moveEvent.clientX - startX
        if (side === 'left') {
          const next = Math.min(Math.max(startLeft + delta, LEFT_MIN), LEFT_MAX)
          setLeftWidth(next)
          persist(LEFT_WIDTH_KEY, String(Math.round(next)))
        } else {
          const next = Math.min(Math.max(startRight - delta, RIGHT_MIN), RIGHT_MAX)
          setRightWidth(next)
          persist(RIGHT_WIDTH_KEY, String(Math.round(next)))
        }
      }

      const onUp = (): void => {
        document.body.classList.remove('is-resizing-panes')
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        dragCleanupRef.current = null
      }

      dragCleanupRef.current = onUp
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [leftWidth, rightWidth]
  )

  const handleReviewFilesChanged = useCallback(() => {
    void code.refreshCleanTabs()
    git.triggerRefresh()
  }, [code, git])

  const handleOpenCodeFile = useCallback(
    (relativePath: string, line?: number) => {
      if (classifyMediaPath(relativePath)) {
        handleOpenMedia(relativePath)
        return
      }
      setActiveOverlay({ kind: 'editor' })
      if (typeof line === 'number' && Number.isFinite(line) && line >= 1) {
        code.openFileAtLocation(relativePath, line, 1)
      } else {
        void code.openFile(relativePath)
      }
    },
    [code, handleOpenMedia]
  )

  const handleOpenActiveEditorDiff = useCallback(() => {
    const activeFile = code.activePath
    if (!activeFile) {
      return
    }
    const matching = git.status?.files.find((entry) => entry.path === activeFile)
    if (!matching) {
      return
    }
    git.handleSelectDiff(matching.path, Boolean(matching.staged && !matching.unstaged))
    pruneCleanTabsRef.current()
    setActiveOverlay({ kind: 'diff', source: 'git' })
  }, [code.activePath, git])

  if (!project) {
    return (
      <div className="workspace-empty">
        <Icon name="folder" size={26} />
        <h2>No project open</h2>
        <p>Pick a project from the Starter screen.</p>
        <button type="button" className="btn btn--primary" onClick={onGoStarter}>
          Go to Projects
        </button>
      </div>
    )
  }

  if (!project.exists) {
    return (
      <div className="workspace-empty">
        <Icon name="alert" size={26} />
        <h2>Project folder missing</h2>
        <p>{project.path}</p>
        <button type="button" className="btn btn--primary" onClick={onGoStarter}>
          Back to Projects
        </button>
      </div>
    )
  }

  const gitDirtyCount = git.status?.isRepo ? git.status.files.length : 0
  const canOpenDiffForActiveFile = Boolean(
    code.activePath && git.status?.files.some((entry) => entry.path === code.activePath)
  )

  return (
    <div className="workspace-view" ref={containerRef} data-testid="workspace-view">
      {!leftCollapsed ? (
        <>
          <aside
            className="workspace-pane workspace-pane--left"
            style={{ width: `${leftWidth}px` }}
            aria-label="Chat sessions pane"
          >
            <ChatSessionsPane chat={chat} onCollapsePane={toggleLeft} />
          </aside>
          <div
            className="workspace-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Sessions pane"
            onMouseDown={(event) => startResize('left', event)}
          />
        </>
      ) : null}

      <div className="workspace-pane workspace-pane--center">
        <WorkspaceCenterPane
          project={project}
          chat={chat}
          agent={agent}
          featureAgentConfig={featureAgentConfig}
          isChatActive={activeOverlay === null}
          leftCollapsed={leftCollapsed}
          rightCollapsed={rightCollapsed}
          onExpandLeft={expandLeft}
          onExpandRight={expandRight}
          onSelectAgent={onSelectAgent}
          onSetChatFeatureAgent={onSetChatFeatureAgent}
          onGoStarter={onGoStarter}
          onGoSettings={onGoSettings}
          onOpenCodeFile={handleOpenCodeFile}
          onOpenChangeDiff={handleOpenChangeDiff}
          onOpenDiffModal={handleOpenDiffModal}
          onOpenEditorModal={handleOpenEditorModal}
        />
      </div>

      {!rightCollapsed ? (
        <>
          <div
            className="workspace-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Explorer and Git pane"
            onMouseDown={(event) => startResize('right', event)}
          />
          <aside
            className="workspace-pane workspace-pane--right"
            style={{ width: `${rightWidth}px` }}
            aria-label="Explorer and Git pane"
          >
            <div className="workspace-pane__head">
              <div className="workspace-right-tabs" role="tablist" aria-label="Right sidebar tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'explorer'}
                  data-testid="right-tab-explorer"
                  className={`workspace-right-tab ${rightTab === 'explorer' ? 'is-active' : ''}`}
                  onClick={() => setRightTab('explorer')}
                >
                  <Icon name="folder" size={13} />
                  Explorer
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'git'}
                  data-testid="right-tab-git"
                  className={`workspace-right-tab ${rightTab === 'git' ? 'is-active' : ''}`}
                  onClick={() => setRightTab('git')}
                >
                  <Icon name="git" size={13} />
                  Git
                  {gitDirtyCount > 0 ? (
                    <span className="workspace-tab-count">{gitDirtyCount}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'audit'}
                  data-testid="right-tab-audit"
                  className={`workspace-right-tab ${rightTab === 'audit' ? 'is-active' : ''}`}
                  onClick={() => setRightTab('audit')}
                >
                  <Icon name="shield" size={13} />
                  Audit
                </button>
              </div>
              <button
                type="button"
                className="icon-btn workspace-pane-collapse"
                aria-label="Open Game Kits"
                title="Drop-in Luau Game Kits"
                data-testid="open-kits-btn"
                onClick={() => {
                  if (activeOverlayRef.current?.kind === 'editor') {
                    pruneCleanTabsRef.current()
                  }
                  setActiveOverlay(null)
                  setKitsOpen(true)
                }}
              >
                <Icon name="sparkles" size={13} />
              </button>
              <button
                type="button"
                className="icon-btn workspace-pane-collapse"
                aria-label="Collapse Explorer and Git pane"
                title="Collapse right pane (Ctrl+B)"
                onClick={toggleRight}
              >
                <Icon name="chevronRight" size={14} />
              </button>
            </div>
            <div className="workspace-pane__body">
              {rightTab === 'explorer' ? (
                <CodeExplorerPane
                  project={project}
                  code={code}
                  gitFiles={git.status?.isRepo ? git.status.files : undefined}
                />
              ) : rightTab === 'audit' ? (
                <AuditPanel
                  project={project}
                  scopedPaths={auditScopePaths}
                  onClearScope={() => setAuditScopePaths(null)}
                  onOpenLocation={(filePath, line, column) => {
                    code.openFileAtLocation(filePath, line, column)
                    setActiveOverlay({ kind: 'editor' })
                  }}
                  onSendToChat={(prompt) => {
                    chat.handleInsertPrompt(prompt)
                    handleActivateChat()
                  }}
                />
              ) : (
                <GitRightPane
                  project={project}
                  git={git}
                  agents={agents}
                  activeAgentId={activeAgentId}
                  featureAgentConfig={gitFeatureAgentConfig}
                  onSetFeatureAgent={onSetGitFeatureAgent}
                  onOpenCodeFile={handleOpenCodeFile}
                  onOpenGraph={handleOpenGraph}
                />
              )}
            </div>
          </aside>
        </>
      ) : null}

      {activeOverlay !== null ? (
        <div
          className="workspace-overlay-backdrop"
          data-testid="workspace-overlay-backdrop"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget &&
              !(activeOverlay.kind === 'editor' && code.saving) &&
              !document.querySelector('[role="alertdialog"]') &&
              !document.querySelector('[data-testid="quick-open-dialog"]') &&
              !document.querySelector('.review-qa-lightbox')
            ) {
              closeOverlay()
            }
          }}
        >
          <div className="workspace-overlay-frame">
            {activeOverlay.kind === 'diff' ? (
              <QuickDiffModal
                project={project}
                git={git}
                source={activeOverlay.source}
                diffViewMode={diffViewMode}
                reviewCloseSignal={reviewCloseSignal}
                reviewFocusTarget={reviewFocusTarget}
                onChangeSource={(nextSource) =>
                  setActiveOverlay({ kind: 'diff', source: nextSource })
                }
                onChangeDiffViewMode={changeDiffViewMode}
                onClose={closeOverlay}
                onReviewFilesChanged={handleReviewFilesChanged}
                onOpenInEditor={handleOpenCodeFile}
                onOpenMediaFile={handleOpenMedia}
                onAuditPaths={(paths) => {
                  setAuditScopePaths(paths)
                  setRightTab('audit')
                  if (rightCollapsed) expandRight()
                }}
                onOpenRequestedChat={(sessionId, draftPrompt) => {
                  chat.handleSelectSession(sessionId)
                  if (draftPrompt) {
                    chat.handleInsertPrompt(draftPrompt)
                  }
                  handleActivateChat()
                }}
              />
            ) : activeOverlay.kind === 'editor' ? (
              <QuickEditorModal
                code={code}
                editorFontSize={editorFontSize}
                canOpenDiffForActiveFile={canOpenDiffForActiveFile}
                onOpenActiveFileDiff={handleOpenActiveEditorDiff}
                onClose={closeOverlay}
              />
            ) : activeOverlay.kind === 'media' ? (
              <MediaPreviewModal
                project={project}
                path={activeOverlay.path}
                onClose={closeOverlay}
              />
            ) : (
              <GitGraphModal git={git} onClose={closeOverlay} />
            )}
          </div>
        </div>
      ) : null}

      {kitsOpen ? (
        <KitsDialog
          project={project}
          onClose={() => setKitsOpen(false)}
          onInstalled={() => {
            code.triggerTreeRefresh()
            void code.refreshCleanTabs()
            git.triggerRefresh()
          }}
          onOpenCodeFile={handleOpenCodeFile}
        />
      ) : null}
      {chat.confirmDialog}
      {code.confirmDialog}
      {git.confirmDialog}
      {code.quickOpenModal}
    </div>
  )
}
