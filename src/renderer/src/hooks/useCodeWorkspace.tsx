import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import type {
  FileChangedEvent,
  FileNode,
  FileSearchMatch,
  FileSearchOptions,
  FileSearchResult,
  Project,
  ProjectFileTree,
  SeleneDiagnostic,
  SeleneLintResult,
  TextFileContent
} from '@shared/contracts'
import { FileTypeIcon } from '../components/FileTypeIcon'
import { Icon } from '../components/Icon'
import type { MonacoCodeEditorHandle } from '../components/MonacoCodeEditor'
import { useConfirmDialog } from '../components/ConfirmDialog'
import { classifyMediaPath } from '../lib/chatRichContent'
import { languageForPath, languageLabelForPath } from '../lib/languages'
import {
  featureBlockedMessage,
  isFeatureEnabled,
  useProjectEnvironment
} from '../lib/environment'
import { collectSubtreeDirectoryPaths } from '../lib/explorerGitStatus'
import { pushToast } from '../lib/toast'

export type ExplorerMode = 'files' | 'search'

export interface RevealTarget {
  path: string
  line: number
  column: number
}

export interface EditorTab {
  path: string
  loadedFile: TextFileContent | null
  draftContent: string
  dirty: boolean
  loading: boolean
  error: string | null
  externalChanged: boolean
}

interface CachedProjectState {
  tabs: EditorTab[]
  activePath: string | null
}

export interface ConflictState {
  path: string
  message: string
}

export interface CrudFormState {
  kind: 'createFile' | 'createFolder' | 'rename'
  value: string
  targetPath?: string
  targetKind?: FileNode['kind']
}

const projectEditorCache = new Map<string, CachedProjectState>()

const OWN_WRITE_IGNORE_MS = 800
const WATCH_TREE_REFRESH_MS = 220
const SEARCH_DEBOUNCE_MS = 280
const QUICK_OPEN_LIMIT = 20

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

export function baseName(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  return index >= 0 ? filePath.slice(index + 1) : filePath
}

export function parentDirectory(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  return index >= 0 ? filePath.slice(0, index) : ''
}

function ancestorsOf(filePath: string, includeSelf: boolean): string[] {
  const trimmed = filePath.replace(/^\/+|\/+$/g, '')
  if (!trimmed) {
    return []
  }
  const parts = trimmed.split('/')
  if (!includeSelf) {
    parts.pop()
  }
  const directories: string[] = []
  let current = ''
  for (const part of parts) {
    current = current ? `${current}/${part}` : part
    directories.push(current)
  }
  return directories
}

function collectDirectories(nodes: FileNode[], into: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    if (node.kind === 'directory') {
      into.add(node.path)
      if (node.children) {
        collectDirectories(node.children, into)
      }
    }
  }
  return into
}

function collectTopLevelDirectories(nodes: FileNode[]): Set<string> {
  const directories = new Set<string>()
  for (const node of nodes) {
    if (node.kind === 'directory') {
      directories.add(node.path)
    }
  }
  return directories
}

function filterFileTree(
  nodes: FileNode[],
  query: string
): { nodes: FileNode[]; expanded: Set<string> } {
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return { nodes, expanded: new Set() }
  }
  const expanded = new Set<string>()
  const walk = (node: FileNode): FileNode | null => {
    const matches =
      node.name.toLowerCase().includes(needle) || node.path.toLowerCase().includes(needle)
    if (node.kind === 'file') {
      return matches ? node : null
    }
    if (matches) {
      expanded.add(node.path)
      return node
    }
    const children = (node.children ?? [])
      .map(walk)
      .filter((child): child is FileNode => child !== null)
    if (children.length === 0) {
      return null
    }
    expanded.add(node.path)
    return { ...node, children }
  }
  return {
    nodes: nodes.map(walk).filter((node): node is FileNode => node !== null),
    expanded
  }
}

function readCachedState(projectId: string): { tabs: EditorTab[]; activePath: string | null } {
  if (!projectId) {
    return { tabs: [], activePath: null }
  }
  const cached = projectEditorCache.get(projectId)
  if (!cached) {
    return { tabs: [], activePath: null }
  }
  const tabs = cached.tabs
    .filter((tab) => Boolean(tab.path))
    .map((tab) => ({ ...tab, loading: false, externalChanged: Boolean(tab.externalChanged) }))
  const activePath = tabs.some((tab) => tab.path === cached.activePath)
    ? cached.activePath
    : (tabs[0]?.path ?? null)
  return { tabs, activePath }
}

function isDiskConflictError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('changed on disk') ||
    lower.includes('reload before saving') ||
    lower.includes('file has changed') ||
    lower.includes('conflict')
  )
}

function isMissingFileError(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('not found') || lower.includes('enoent') || lower.includes('no such file')
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B'
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatFilePath(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

export function normalizeRelativePath(filePath: string): string {
  return formatFilePath(filePath)
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
}

export function isLuauOrLuaPath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return lower.endsWith('.luau') || lower.endsWith('.lua')
}

function flattenFilePaths(nodes: FileNode[], into: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === 'file') {
      into.push(node.path)
    } else if (node.children) {
      flattenFilePaths(node.children, into)
    }
  }
  return into
}

function filterQuickOpenPaths(files: string[], query: string): string[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) {
    return files.slice(0, QUICK_OPEN_LIMIT)
  }
  const tokens = trimmed.split(/[\s/]+/).filter(Boolean)
  if (tokens.length === 0) {
    return files.slice(0, QUICK_OPEN_LIMIT)
  }
  const scored: { path: string; score: number }[] = []
  for (const filePath of files) {
    const lowerPath = filePath.toLowerCase()
    if (!tokens.every((token) => lowerPath.includes(token))) {
      continue
    }
    const lowerBase = baseName(lowerPath)
    let score = 3
    if (lowerBase === trimmed) {
      score = 0
    } else if (tokens.every((token) => lowerBase.includes(token))) {
      score = 1
    } else if (lowerBase.startsWith(tokens[0] ?? '')) {
      score = 2
    }
    scored.push({ path: filePath, score })
  }
  scored.sort((left, right) => left.score - right.score || left.path.localeCompare(right.path))
  return scored.slice(0, QUICK_OPEN_LIMIT).map((entry) => entry.path)
}

export interface UseCodeWorkspaceOptions {
  project: Project | null
  editorActive?: boolean
  onDirtyChange?: (dirty: boolean) => void
  initialFilePath?: string | null
  onInitialFilePathHandled?: () => void
  onFileOpened?: () => void
  onMediaFileOpened?: (relativePath: string) => void
  onFilesMutated?: () => void
  onSearchShortcut?: () => void
  onLastTabClosed?: () => void
}

export function useCodeWorkspace({
  project,
  editorActive = true,
  onDirtyChange,
  initialFilePath,
  onInitialFilePathHandled,
  onFileOpened,
  onMediaFileOpened,
  onFilesMutated,
  onSearchShortcut,
  onLastTabClosed
}: UseCodeWorkspaceOptions) {
  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const environment = useProjectEnvironment(projectId)
  const formatEnabled = isFeatureEnabled(environment.status, 'code.format')
  const lintEnabled = isFeatureEnabled(environment.status, 'code.lint')
  const formatBlockedMessage = featureBlockedMessage(environment.status, 'code.format')
  const lintBlockedMessage = featureBlockedMessage(environment.status, 'code.lint')

  const initialCache = useMemo(() => readCachedState(projectId), [projectId])
  const [tree, setTree] = useState<ProjectFileTree | null>(null)
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [treeTick, setTreeTick] = useState(0)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [filterText, setFilterText] = useState('')
  const [tabs, setTabs] = useState<EditorTab[]>(initialCache.tabs)
  const [activePath, setActivePath] = useState<string | null>(initialCache.activePath)
  const [editorRevision, setEditorRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [crudForm, setCrudForm] = useState<CrudFormState | null>(null)
  const [crudBusy, setCrudBusy] = useState(false)
  const [crudError, setCrudError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [quickOpenOpen, setQuickOpenOpen] = useState(false)
  const [quickOpenQuery, setQuickOpenQuery] = useState('')
  const [quickOpenIndex, setQuickOpenIndex] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false)
  const [searchWholeWord, setSearchWholeWord] = useState(false)
  const [searchRegex, setSearchRegex] = useState(false)
  const [searchInclude, setSearchInclude] = useState('')
  const [searchExclude, setSearchExclude] = useState('')
  const [searchFiltersOpen, setSearchFiltersOpen] = useState(false)
  const [searchResults, setSearchResults] = useState<FileSearchResult | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchFocusTick, setSearchFocusTick] = useState(0)
  const [formatting, setFormatting] = useState(false)
  const [linting, setLinting] = useState(false)
  const [lintResult, setLintResult] = useState<SeleneLintResult | null>(null)
  const [problemsExpanded, setProblemsExpanded] = useState(true)
  const [pendingReveal, setPendingReveal] = useState<RevealTarget | null>(null)

  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activePath) ?? null,
    [tabs, activePath]
  )
  const dirty = activeTab?.dirty ?? false
  const fileLoading = activeTab?.loading ?? false
  const dirtyPaths = useMemo(
    () => new Set(tabs.filter((tab) => tab.dirty).map((tab) => tab.path)),
    [tabs]
  )
  const codeDirty = useMemo(() => tabs.some((tab) => tab.dirty), [tabs])
  const allFiles = useMemo(() => (tree ? flattenFilePaths(tree.nodes) : []), [tree])
  const quickOpenResults = useMemo(
    () => filterQuickOpenPaths(allFiles, quickOpenQuery),
    [allFiles, quickOpenQuery]
  )
  const searchFileMatches = useMemo(() => {
    if (!searchOpen || !searchQuery.trim()) {
      return []
    }
    return filterQuickOpenPaths(allFiles, searchQuery)
  }, [allFiles, searchOpen, searchQuery])
  const highlightedQuickIndex =
    quickOpenResults.length === 0
      ? -1
      : Math.min(Math.max(quickOpenIndex, 0), quickOpenResults.length - 1)

  const editorRef = useRef<MonacoCodeEditorHandle | null>(null)
  const fileRequestRef = useRef(0)
  const tabRequestsRef = useRef<Map<string, number>>(new Map())
  const liveDraftsRef = useRef<Map<string, string>>(new Map())
  const hasInitializedExpandedRef = useRef(false)
  const loadedProjectIdRef = useRef(projectId)
  const handledInitialPathRef = useRef<string | null>(null)
  const crudInputRef = useRef<HTMLInputElement | null>(null)
  const unmountedRef = useRef(false)
  const quickOpenInputRef = useRef<HTMLInputElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const searchTimerRef = useRef<number | null>(null)
  const searchRequestRef = useRef(0)
  const treeRefreshTimerRef = useRef<number | null>(null)
  const recentWritesRef = useRef<Map<string, number>>(new Map())
  const formattingRef = useRef(false)
  const lintingRef = useRef(false)
  const quickOpenOpenRef = useRef(false)
  const closeQuickOpenRef = useRef<() => void>(() => undefined)
  const openQuickOpenRef = useRef<() => void>(() => undefined)
  const handleFileChangeEventRef = useRef<(event: FileChangedEvent) => void>(() => undefined)
  const performSearchRef = useRef<
    ((rawQuery: string, options: FileSearchOptions) => Promise<void>) | null
  >(null)

  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activePathRef = useRef(activePath)
  activePathRef.current = activePath
  const savingRef = useRef(saving)
  savingRef.current = saving
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const projectExistsRef = useRef(projectExists)
  projectExistsRef.current = projectExists
  const editorActiveRef = useRef(editorActive)
  editorActiveRef.current = editorActive

  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  const onInitialFilePathHandledRef = useRef(onInitialFilePathHandled)
  onInitialFilePathHandledRef.current = onInitialFilePathHandled
  const onFileOpenedRef = useRef(onFileOpened)
  onFileOpenedRef.current = onFileOpened
  const onMediaFileOpenedRef = useRef(onMediaFileOpened)
  onMediaFileOpenedRef.current = onMediaFileOpened
  const onFilesMutatedRef = useRef(onFilesMutated)
  onFilesMutatedRef.current = onFilesMutated
  const onSearchShortcutRef = useRef(onSearchShortcut)
  onSearchShortcutRef.current = onSearchShortcut
  const onLastTabClosedRef = useRef(onLastTabClosed)
  onLastTabClosedRef.current = onLastTabClosed

  const openFileRef = useRef<
    ((path: string, options?: { forceReload?: boolean }) => Promise<void>) | null
  >(null)
  const saveRef = useRef<(() => Promise<void>) | null>(null)
  const closeTabRef = useRef<((path: string) => Promise<void>) | null>(null)
  const beginRenameRef = useRef<(node: FileNode) => void>(() => undefined)
  const handleDeleteNodeRef = useRef<(node: FileNode) => Promise<void>>(async () => undefined)

  const handleEditorDirtyChange = useCallback((path: string, nextDirty: boolean): void => {
    setTabs((previous) => {
      const index = previous.findIndex((tab) => tab.path === path)
      if (index < 0 || previous[index].dirty === nextDirty) {
        return previous
      }
      const next = previous.slice()
      next[index] = { ...next[index], dirty: nextDirty }
      return next
    })
    if (!nextDirty) {
      setConflict((previous) => (previous?.path === path ? null : previous))
    }
  }, [])

  const handleCursorChange = useCallback((line: number, column: number): void => {
    setCursor((previous) =>
      previous.line === line && previous.column === column ? previous : { line, column }
    )
  }, [])

  const handleEditorBeforeDispose = useCallback(
    (path: string, value: string | null, isDirtyValue: boolean): void => {
      if (unmountedRef.current) {
        return
      }
      const pid = projectIdRef.current
      if (!pid) {
        return
      }
      if (value !== null) {
        liveDraftsRef.current.set(path, value)
      }
      const cached = projectEditorCache.get(pid)
      if (!cached) {
        return
      }
      const index = cached.tabs.findIndex((tab) => tab.path === path)
      if (index < 0) {
        return
      }
      const current = cached.tabs[index]
      const nextTab: EditorTab = {
        ...current,
        draftContent: value ?? current.draftContent,
        dirty: value === null ? current.dirty : isDirtyValue,
        loading: false
      }
      const nextTabs = cached.tabs.slice()
      nextTabs[index] = nextTab
      projectEditorCache.set(pid, { tabs: nextTabs, activePath: cached.activePath })
    },
    []
  )

  const captureActiveDraft = useCallback((): void => {
    const editor = editorRef.current
    const path = activePathRef.current
    if (!editor || !path) {
      return
    }
    const value = editor.getValue()
    const isDirtyValue = editor.isDirty()
    liveDraftsRef.current.set(path, value)
    setTabs((previous) =>
      previous.map((tab) =>
        tab.path === path && (tab.dirty !== isDirtyValue || tab.draftContent !== value)
          ? { ...tab, draftContent: value, dirty: isDirtyValue }
          : tab
      )
    )
  }, [])

  const pruneCleanTabs = useCallback((): void => {
    const editor = editorRef.current
    const currentActive = activePathRef.current
    const liveValue = editor && currentActive ? editor.getValue() : undefined
    const liveDirty = editor && currentActive ? editor.isDirty() : undefined

    const remaining: EditorTab[] = []
    for (const tab of tabsRef.current) {
      const isCurrent = tab.path === currentActive
      const dirtyNow = isCurrent && liveDirty !== undefined ? liveDirty : tab.dirty
      if (!dirtyNow) {
        liveDraftsRef.current.delete(tab.path)
        continue
      }
      const draftNow = isCurrent && liveValue !== undefined ? liveValue : tab.draftContent
      if (isCurrent && liveValue !== undefined) {
        liveDraftsRef.current.set(tab.path, liveValue)
      }
      remaining.push({ ...tab, draftContent: draftNow, dirty: true })
    }

    const nextActive =
      currentActive && remaining.some((tab) => tab.path === currentActive)
        ? currentActive
        : (remaining[0]?.path ?? null)

    tabsRef.current = remaining
    activePathRef.current = nextActive
    setTabs(remaining)
    setActivePath(nextActive)
    if (!nextActive) {
      setConflict(null)
      setSaveNotice(null)
    }

    const pid = projectIdRef.current
    if (pid) {
      projectEditorCache.set(pid, { tabs: remaining, activePath: nextActive })
    }
  }, [])

  async function activateTab(path: string): Promise<void> {
    if (savingRef.current) {
      return
    }
    if (activePathRef.current === path) {
      onFileOpenedRef.current?.()
      return
    }
    captureActiveDraft()
    setActivePath(path)
    onFileOpenedRef.current?.()
    setConflict((previous) => (previous?.path === path ? previous : null))
    setSaveNotice(null)
  }

  async function openFile(rawPath: string, options: { forceReload?: boolean } = {}): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || !projectExistsRef.current) {
      return
    }
    const path = formatFilePath(rawPath)
    if (!path || savingRef.current) {
      return
    }
    if (classifyMediaPath(path) && onMediaFileOpenedRef.current) {
      onMediaFileOpenedRef.current(path)
      return
    }
    onFileOpenedRef.current?.()
    if (activePathRef.current !== path) {
      captureActiveDraft()
      setActivePath(path)
      setConflict((previous) => (previous && previous.path !== path ? null : previous))
      setSaveNotice(null)
    }

    const existing = tabsRef.current.find((tab) => tab.path === path)
    if (existing && !options.forceReload) {
      if (existing.loading) {
        return
      }
      if (existing.loadedFile && !existing.error) {
        return
      }
    }

    setTabs((previous) => {
      if (previous.some((tab) => tab.path === path)) {
        return previous.map((tab) =>
          tab.path === path ? { ...tab, loading: true, error: null } : tab
        )
      }
      return [
        ...previous,
        {
          path,
          loadedFile: null,
          draftContent: '',
          dirty: false,
          loading: true,
          error: null,
          externalChanged: false
        }
      ]
    })

    const requestId = fileRequestRef.current + 1
    fileRequestRef.current = requestId
    tabRequestsRef.current.set(path, requestId)

    try {
      const result = await window.roblue.files.read(pid, path)
      if (projectIdRef.current !== pid) {
        return
      }
      if (tabRequestsRef.current.get(path) !== requestId) {
        return
      }
      if (!result.ok) {
        setTabs((previous) =>
          previous.map((tab) =>
            tab.path === path ? { ...tab, loading: false, error: result.error } : tab
          )
        )
        return
      }
      const loaded = result.value
      liveDraftsRef.current.delete(path)
      setTabs((previous) => {
        if (!previous.some((tab) => tab.path === path)) {
          return previous
        }
        return previous.map((tab) =>
          tab.path === path
            ? {
                ...tab,
                loadedFile: loaded,
                draftContent: loaded.content,
                dirty: false,
                loading: false,
                error: null
              }
            : tab
        )
      })
      if (activePathRef.current === path) {
        setConflict((previous) => (previous?.path === path ? null : previous))
        setSaveNotice(null)
        setEditorRevision((revision) => revision + 1)
      }
    } catch (caught) {
      if (projectIdRef.current === pid && tabRequestsRef.current.get(path) === requestId) {
        setTabs((previous) =>
          previous.map((tab) =>
            tab.path === path
              ? { ...tab, loading: false, error: errorMessage(caught, 'Could not open file.') }
              : tab
          )
        )
      }
    } finally {
      if (tabRequestsRef.current.get(path) === requestId) {
        tabRequestsRef.current.delete(path)
      }
    }
  }

  async function reloadTab(path: string, confirmDirty: boolean): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || savingRef.current) {
      return
    }
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab) {
      return
    }
    if (confirmDirty && tab.dirty) {
      const confirmed = await confirm({
        title: 'Reload from disk?',
        message: `Reload "${path}" from disk and discard your unsaved changes?`,
        confirmLabel: 'Reload',
        tone: 'danger'
      })
      if (!confirmed) {
        return
      }
      if (projectIdRef.current !== pid || savingRef.current) {
        return
      }
    }

    const requestId = fileRequestRef.current + 1
    fileRequestRef.current = requestId
    tabRequestsRef.current.set(path, requestId)
    setTabs((previous) =>
      previous.map((item) => (item.path === path ? { ...item, loading: true, error: null } : item))
    )

    try {
      const result = await window.roblue.files.read(pid, path)
      if (projectIdRef.current !== pid) {
        return
      }
      if (tabRequestsRef.current.get(path) !== requestId) {
        return
      }
      if (!result.ok) {
        setTabs((previous) =>
          previous.map((item) =>
            item.path === path ? { ...item, loading: false, error: result.error } : item
          )
        )
        return
      }
      const loaded = result.value
      liveDraftsRef.current.delete(path)
      setTabs((previous) =>
        previous.map((item) =>
          item.path === path
            ? {
                ...item,
                loadedFile: loaded,
                draftContent: loaded.content,
                dirty: false,
                loading: false,
                error: null,
                externalChanged: false
              }
            : item
        )
      )
      if (activePathRef.current === path) {
        setEditorRevision((revision) => revision + 1)
        setConflict((previous) => (previous?.path === path ? null : previous))
        setSaveNotice(null)
      }
    } catch (caught) {
      if (projectIdRef.current === pid && tabRequestsRef.current.get(path) === requestId) {
        setTabs((previous) =>
          previous.map((item) =>
            item.path === path
              ? {
                  ...item,
                  loading: false,
                  error: errorMessage(caught, 'Could not reload file.')
                }
              : item
          )
        )
      }
    } finally {
      if (tabRequestsRef.current.get(path) === requestId) {
        tabRequestsRef.current.delete(path)
      }
    }
  }

  async function handleSave(force = false): Promise<void> {
    const pid = projectIdRef.current
    const path = activePathRef.current
    if (!pid || !path || savingRef.current) {
      return
    }
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab || tab.loading || !tab.loadedFile) {
      return
    }
    const editor = editorRef.current
    const content = editor ? editor.getValue() : tab.draftContent
    const versionAtSave = editor ? editor.getVersionId() : null
    const dirtyNow = editor ? editor.isDirty() : tab.dirty
    if (!dirtyNow && !force) {
      return
    }

    const requestId = fileRequestRef.current
    const saveProjectId = pid
    savingRef.current = true
    setSaving(true)

    try {
      const result = await window.roblue.files.write(
        saveProjectId,
        path,
        content,
        force ? {} : { expectedModifiedAt: tab.loadedFile.modifiedAt }
      )
      if (projectIdRef.current !== saveProjectId || fileRequestRef.current !== requestId) {
        return
      }
      if (!result.ok) {
        if (!force && isDiskConflictError(result.error)) {
          setConflict({ path, message: result.error })
        } else {
          pushToast({ message: result.error, tone: 'danger' })
        }
        return
      }
      const saved = result.value
      recentWritesRef.current.set(normalizeRelativePath(path), Date.now())
      const currentEditor = editorRef.current
      const editorStillActive = Boolean(currentEditor) && activePathRef.current === path
      let stillDirty = false
      if (currentEditor && editorStillActive && versionAtSave !== null) {
        stillDirty = currentEditor.markSaved(versionAtSave)
      }
      let nextDraft = content
      if (currentEditor && editorStillActive && stillDirty) {
        const live = currentEditor.getValue()
        liveDraftsRef.current.set(path, live)
        nextDraft = live
      } else {
        liveDraftsRef.current.delete(path)
      }

      setTabs((previous) =>
        previous.map((item) => {
          if (item.path !== path) {
            return item
          }
          const loadedBaseline: TextFileContent = item.loadedFile ?? {
            path,
            content: '',
            size: saved.size,
            modifiedAt: saved.modifiedAt
          }
          return {
            ...item,
            loadedFile: {
              ...loadedBaseline,
              content,
              size: saved.size,
              modifiedAt: saved.modifiedAt
            },
            draftContent: nextDraft,
            dirty: stillDirty,
            error: null,
            externalChanged: false
          }
        })
      )
      setSaveNotice(`Saved ${new Date(saved.modifiedAt).toLocaleTimeString()}`)
      setConflict((previous) => (previous?.path === path ? null : previous))
      onFilesMutatedRef.current?.()
    } catch (caught) {
      if (projectIdRef.current === saveProjectId) {
        const message = errorMessage(caught, 'Could not save file.')
        if (!force && isDiskConflictError(message)) {
          setConflict({ path, message })
        } else {
          pushToast({ message, tone: 'danger' })
        }
      }
    } finally {
      savingRef.current = false
      if (projectIdRef.current === saveProjectId) {
        setSaving(false)
      }
    }
  }

  async function handleDiscard(): Promise<void> {
    const pid = projectIdRef.current
    const path = activePathRef.current
    if (!pid || !path || savingRef.current) {
      return
    }
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab?.loadedFile || !tab.dirty) {
      return
    }
    const confirmed = await confirm({
      title: 'Discard unsaved changes?',
      message: `Discard unsaved changes to "${path}"?`,
      confirmLabel: 'Discard',
      tone: 'danger'
    })
    if (!confirmed) {
      return
    }
    if (projectIdRef.current !== pid || savingRef.current) {
      return
    }
    const current = tabsRef.current.find((item) => item.path === path)
    if (!current?.loadedFile) {
      return
    }
    const baseline = current.loadedFile.content
    liveDraftsRef.current.delete(path)
    const editor = editorRef.current
    if (editor && activePathRef.current === path) {
      editor.setValue(baseline)
    } else {
      setEditorRevision((revision) => revision + 1)
    }
    setTabs((previous) =>
      previous.map((item) =>
        item.path === path
          ? { ...item, draftContent: baseline, dirty: false, error: null, externalChanged: false }
          : item
      )
    )
    setSaveNotice(null)
    setConflict((previous) => (previous?.path === path ? null : previous))
  }

  async function handleReload(): Promise<void> {
    const path = activePathRef.current
    if (!path || savingRef.current) {
      return
    }
    await reloadTab(path, true)
  }

  async function handleConflictReload(): Promise<void> {
    const target = conflict?.path ?? activePathRef.current
    if (!target || savingRef.current) {
      return
    }
    setConflict(null)
    await reloadTab(target, false)
  }

  async function handleOverwriteConflict(): Promise<void> {
    const current = conflict
    if (!current || savingRef.current) {
      return
    }
    const pid = projectIdRef.current
    const confirmed = await confirm({
      title: 'Overwrite file on disk?',
      message: `"${current.path}" changed on disk after it was opened. Overwriting will replace the newer disk version with your editor content.`,
      confirmLabel: 'Overwrite anyway',
      tone: 'danger'
    })
    if (!confirmed) {
      return
    }
    if (projectIdRef.current !== pid || activePathRef.current !== current.path) {
      return
    }
    setConflict(null)
    await handleSave(true)
  }

  async function handleCloseTab(path: string): Promise<void> {
    if (savingRef.current) {
      return
    }
    const pid = projectIdRef.current
    const tab = tabsRef.current.find((item) => item.path === path)
    if (!tab) {
      return
    }
    if (tab.dirty) {
      const confirmed = await confirm({
        title: 'Close unsaved tab?',
        message: `Close "${path}" without saving? Your unsaved changes will be lost.`,
        confirmLabel: 'Close tab',
        tone: 'danger'
      })
      if (!confirmed) {
        return
      }
      if (projectIdRef.current !== pid || savingRef.current) {
        return
      }
    }
    const currentTabs = tabsRef.current
    const index = currentTabs.findIndex((item) => item.path === path)
    if (index < 0) {
      return
    }
    const wasActive = activePathRef.current === path
    liveDraftsRef.current.delete(path)
    const nextTabs = currentTabs.filter((item) => item.path !== path)
    setTabs(nextTabs)
    if (wasActive) {
      const nextActive = nextTabs[Math.min(index, nextTabs.length - 1)]?.path ?? null
      activePathRef.current = nextActive
      setActivePath(nextActive)
      setConflict(null)
      setSaveNotice(null)
    }
    if (nextTabs.length === 0) {
      onLastTabClosedRef.current?.()
    }
  }

  const expandPath = useCallback((path: string, includeSelf: boolean): void => {
    const directories = ancestorsOf(path, includeSelf)
    if (directories.length === 0) {
      return
    }
    setExpanded((previous) => {
      const next = new Set(previous)
      let changed = false
      for (const directory of directories) {
        if (!next.has(directory)) {
          next.add(directory)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [])

  function applyRenameSuccess(oldPath: string, newPath: string): void {
    const editor = editorRef.current
    const currentActive = activePathRef.current
    const liveValue = editor?.getValue()
    const liveDirty = editor?.isDirty()
    const matches = (path: string): boolean => path === oldPath || path.startsWith(`${oldPath}/`)
    const remap = (path: string): string =>
      path === oldPath
        ? newPath
        : path.startsWith(`${oldPath}/`)
          ? `${newPath}${path.slice(oldPath.length)}`
          : path

    const nextTabs = tabsRef.current.map((tab) => {
      if (!matches(tab.path)) {
        return tab
      }
      const remappedPath = remap(tab.path)
      let next: EditorTab = { ...tab, path: remappedPath }
      if (currentActive === tab.path && liveValue !== undefined) {
        next = { ...next, draftContent: liveValue, dirty: liveDirty ?? tab.dirty }
        liveDraftsRef.current.set(remappedPath, liveValue)
      } else if (liveDraftsRef.current.has(tab.path)) {
        const draft = liveDraftsRef.current.get(tab.path)
        if (draft !== undefined) {
          liveDraftsRef.current.set(remappedPath, draft)
        }
      }
      liveDraftsRef.current.delete(tab.path)
      return next
    })
    tabsRef.current = nextTabs
    setTabs(nextTabs)

    const activeChanged = Boolean(currentActive && matches(currentActive))
    if (activeChanged && currentActive) {
      const nextActive = remap(currentActive)
      activePathRef.current = nextActive
      setActivePath(nextActive)
      setEditorRevision((revision) => revision + 1)
    }
    setConflict((previous) =>
      previous && matches(previous.path) ? { ...previous, path: remap(previous.path) } : previous
    )
  }

  function beginCreate(kind: 'createFile' | 'createFolder', targetDir?: string): void {
    if (savingRef.current || !tree) {
      return
    }
    const baseDir =
      targetDir !== undefined
        ? formatFilePath(targetDir).replace(/^\/+|\/+$/g, '')
        : activePathRef.current
          ? parentDirectory(activePathRef.current)
          : ''
    if (baseDir) {
      expandPath(baseDir, true)
    }
    setCrudError(null)
    setCrudForm({ kind, value: baseDir ? `${baseDir}/` : '' })
  }

  function beginRename(node: FileNode): void {
    if (savingRef.current) {
      return
    }
    setCrudError(null)
    setCrudForm({
      kind: 'rename',
      value: node.path,
      targetPath: node.path,
      targetKind: node.kind
    })
  }

  function cancelCrud(): void {
    if (crudBusy) {
      return
    }
    setCrudForm(null)
    setCrudError(null)
  }

  async function submitCrud(event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault()
    const form = crudForm
    const pid = projectIdRef.current
    if (!form || !pid || crudBusy || savingRef.current) {
      return
    }
    const raw = formatFilePath(form.value.trim()).replace(/^\/+/, '').replace(/\/+$/, '')
    if (!raw) {
      setCrudError('Enter a file or folder path.')
      return
    }
    if (form.kind === 'rename' && form.targetPath === raw) {
      setCrudForm(null)
      setCrudError(null)
      return
    }
    if (form.kind === 'createFile' && raw.endsWith('/')) {
      setCrudError('File path cannot end with a slash.')
      return
    }

    setCrudBusy(true)
    setCrudError(null)
    try {
      if (form.kind === 'createFile') {
        const result = await window.roblue.files.createFile(pid, raw, '')
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        recentWritesRef.current.set(normalizeRelativePath(result.value.path), Date.now())
        setCrudForm(null)
        expandPath(result.value.path, false)
        setTreeTick((tick) => tick + 1)
        onFilesMutatedRef.current?.()
        await openFile(result.value.path)
      } else if (form.kind === 'createFolder') {
        const result = await window.roblue.files.createDirectory(pid, raw)
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        recentWritesRef.current.set(normalizeRelativePath(result.value.path), Date.now())
        setCrudForm(null)
        expandPath(result.value.path, true)
        setTreeTick((tick) => tick + 1)
        onFilesMutatedRef.current?.()
      } else {
        const targetPath = form.targetPath
        if (!targetPath) {
          return
        }
        const result = await window.roblue.files.rename(pid, targetPath, raw)
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        const now = Date.now()
        recentWritesRef.current.set(normalizeRelativePath(targetPath), now)
        recentWritesRef.current.set(normalizeRelativePath(raw), now)
        setCrudForm(null)
        applyRenameSuccess(targetPath, raw)
        expandPath(raw, form.targetKind === 'directory')
        setTreeTick((tick) => tick + 1)
        onFilesMutatedRef.current?.()
      }
    } catch (caught) {
      if (projectIdRef.current === pid) {
        setCrudError(errorMessage(caught, 'Could not update files.'))
      }
    } finally {
      if (projectIdRef.current === pid) {
        setCrudBusy(false)
      }
    }
  }

  async function handleDeleteNode(node: FileNode): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || savingRef.current || crudBusy) {
      return
    }
    const affectedDirty = tabsRef.current.filter(
      (tab) => tab.dirty && (tab.path === node.path || tab.path.startsWith(`${node.path}/`))
    )
    const message =
      affectedDirty.length > 0
        ? `Delete "${node.path}" and its contents? ${affectedDirty.length} open tab${
            affectedDirty.length === 1 ? '' : 's'
          } with unsaved changes will also be closed.`
        : `Delete "${node.path}"? This cannot be undone.`
    const confirmed = await confirm({
      title: node.kind === 'directory' ? 'Delete folder?' : 'Delete file?',
      message,
      detail:
        node.kind === 'directory'
          ? 'All files and folders inside will be removed from disk.'
          : undefined,
      confirmLabel: 'Delete',
      tone: 'danger'
    })
    if (!confirmed) {
      return
    }
    if (projectIdRef.current !== pid || savingRef.current) {
      return
    }
    try {
      const result = await window.roblue.files.delete(pid, node.path)
      if (projectIdRef.current !== pid) {
        return
      }
      if (!result.ok) {
        pushToast({ message: result.error, tone: 'danger' })
        return
      }
      recentWritesRef.current.set(normalizeRelativePath(node.path), Date.now())
      const matches = (path: string): boolean =>
        path === node.path || path.startsWith(`${node.path}/`)
      const currentTabs = tabsRef.current
      const remaining = currentTabs.filter((tab) => !matches(tab.path))
      for (const tab of currentTabs) {
        if (matches(tab.path)) {
          liveDraftsRef.current.delete(tab.path)
        }
      }
      setTabs(remaining)
      const previousActive = activePathRef.current
      if (previousActive && matches(previousActive)) {
        const nextActive = remaining[0]?.path ?? null
        activePathRef.current = nextActive
        setActivePath(nextActive)
        setConflict(null)
        setSaveNotice(null)
      }
      setTreeTick((tick) => tick + 1)
      onFilesMutatedRef.current?.()
    } catch (caught) {
      if (projectIdRef.current === pid) {
        pushToast({ message: errorMessage(caught, 'Could not delete entry.'), tone: 'danger' })
      }
    }
  }

  const refreshCleanTabs = useCallback(async (): Promise<void> => {
    const pid = projectIdRef.current
    if (!pid) {
      return
    }
    setTreeTick((tick) => tick + 1)
    const cleanTabs = tabsRef.current.filter((tab) => !tab.dirty && tab.loadedFile && !tab.loading)
    if (cleanTabs.length === 0) {
      return
    }
    let activeRefreshed = false
    for (const tab of cleanTabs) {
      try {
        const result = await window.roblue.files.read(pid, tab.path)
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          if (isMissingFileError(result.error)) {
            const currentTabs = tabsRef.current
            const index = currentTabs.findIndex((item) => item.path === tab.path)
            if (index >= 0) {
              const nextTabs = currentTabs.filter((item) => item.path !== tab.path)
              liveDraftsRef.current.delete(tab.path)
              setTabs(nextTabs)
              if (activePathRef.current === tab.path) {
                const nextActive = nextTabs[Math.min(index, nextTabs.length - 1)]?.path ?? null
                activePathRef.current = nextActive
                setActivePath(nextActive)
                activeRefreshed = true
              }
            }
          }
          continue
        }
        const current = tabsRef.current.find((item) => item.path === tab.path)
        if (!current || current.dirty) {
          continue
        }
        const loaded = result.value
        liveDraftsRef.current.delete(tab.path)
        setTabs((previous) =>
          previous.map((item) =>
            item.path === tab.path
              ? {
                  ...item,
                  loadedFile: loaded,
                  draftContent: loaded.content,
                  dirty: false,
                  loading: false,
                  error: null
                }
              : item
          )
        )
        if (activePathRef.current === tab.path) {
          activeRefreshed = true
        }
      } catch {
        // Explorer still refreshes even if an individual tab cannot be reloaded.
      }
    }
    if (activeRefreshed) {
      setEditorRevision((revision) => revision + 1)
      setConflict((previous) =>
        previous && cleanTabs.some((tab) => tab.path === previous.path) ? null : previous
      )
    }
  }, [])

  const handleOpenInEditor = useCallback((relativePath: string): void => {
    void openFileRef.current?.(relativePath)
  }, [])

  async function reloadCleanTabFromDisk(path: string): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || !projectExistsRef.current) {
      return
    }
    let result
    try {
      result = await window.roblue.files.read(pid, path)
    } catch {
      return
    }
    if (projectIdRef.current !== pid) {
      return
    }
    const current = tabsRef.current.find((tab) => tab.path === path)
    if (!current) {
      return
    }
    if (current.dirty) {
      setTabs((previous) =>
        previous.map((tab) => (tab.path === path ? { ...tab, externalChanged: true } : tab))
      )
      return
    }
    if (!result.ok) {
      if (isMissingFileError(result.error)) {
        const currentTabs = tabsRef.current
        const index = currentTabs.findIndex((tab) => tab.path === path)
        if (index >= 0) {
          const nextTabs = currentTabs.filter((tab) => tab.path !== path)
          liveDraftsRef.current.delete(path)
          setTabs(nextTabs)
          if (activePathRef.current === path) {
            const nextActive = nextTabs[Math.min(index, nextTabs.length - 1)]?.path ?? null
            activePathRef.current = nextActive
            setActivePath(nextActive)
            setConflict((previous) => (previous?.path === path ? null : previous))
            setSaveNotice(null)
          }
        }
      }
      return
    }
    const loaded = result.value
    if (activePathRef.current === path && editorRef.current && editorRef.current.isDirty()) {
      setTabs((previous) =>
        previous.map((tab) => (tab.path === path ? { ...tab, externalChanged: true } : tab))
      )
      return
    }
    liveDraftsRef.current.delete(path)
    setTabs((previous) =>
      previous.map((tab) =>
        tab.path === path
          ? {
              ...tab,
              loadedFile: loaded,
              draftContent: loaded.content,
              dirty: false,
              loading: false,
              error: null,
              externalChanged: false
            }
          : tab
      )
    )
    if (activePathRef.current === path) {
      const editor = editorRef.current
      if (editor) {
        editor.setValue(loaded.content)
      } else {
        setEditorRevision((revision) => revision + 1)
      }
      setConflict((previous) => (previous?.path === path ? null : previous))
      setSaveNotice(null)
    }
  }

  function handleFileChangeEvent(event: FileChangedEvent): void {
    const pid = projectIdRef.current
    if (!pid || !projectExistsRef.current || event.projectId !== pid) {
      return
    }
    const now = Date.now()
    const changedPaths: string[] = []
    for (const rawPath of event.paths) {
      const changedPath = normalizeRelativePath(rawPath)
      if (!changedPath) {
        continue
      }
      const ownWriteAt = recentWritesRef.current.get(changedPath)
      if (ownWriteAt !== undefined) {
        if (now - ownWriteAt <= OWN_WRITE_IGNORE_MS) {
          continue
        }
        recentWritesRef.current.delete(changedPath)
      }
      changedPaths.push(changedPath)
    }
    for (const [writtenPath, writtenAt] of recentWritesRef.current) {
      if (now - writtenAt > OWN_WRITE_IGNORE_MS * 4) {
        recentWritesRef.current.delete(writtenPath)
      }
    }
    if (changedPaths.length === 0) {
      return
    }
    if (treeRefreshTimerRef.current !== null) {
      window.clearTimeout(treeRefreshTimerRef.current)
    }
    treeRefreshTimerRef.current = window.setTimeout(() => {
      treeRefreshTimerRef.current = null
      if (projectIdRef.current === pid) {
        setTreeTick((tick) => tick + 1)
      }
    }, WATCH_TREE_REFRESH_MS)
    for (const changedPath of changedPaths) {
      const tab = tabsRef.current.find((item) => item.path === changedPath)
      if (!tab) {
        continue
      }
      const liveDirty =
        activePathRef.current === tab.path && editorRef.current
          ? editorRef.current.isDirty()
          : tab.dirty
      if (tab.dirty || liveDirty) {
        setTabs((previous) =>
          previous.map((item) =>
            item.path === changedPath && !item.externalChanged
              ? { ...item, externalChanged: true }
              : item
          )
        )
        continue
      }
      void reloadCleanTabFromDisk(changedPath)
    }
  }

  function closeQuickOpen(): void {
    setQuickOpenOpen(false)
    setQuickOpenQuery('')
    setQuickOpenIndex(0)
  }

  function openQuickOpenDialog(): void {
    if (!projectIdRef.current || !projectExistsRef.current) {
      return
    }
    setQuickOpenQuery('')
    setQuickOpenIndex(0)
    setQuickOpenOpen(true)
  }

  function openQuickOpenFile(filePath: string): void {
    closeQuickOpen()
    setPendingReveal(null)
    void openFileRef.current?.(filePath)
  }

  function handleQuickOpenKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (quickOpenResults.length === 0) {
        return
      }
      setQuickOpenIndex((previous) => (previous + 1) % quickOpenResults.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (quickOpenResults.length === 0) {
        return
      }
      setQuickOpenIndex(
        (previous) => (previous - 1 + quickOpenResults.length) % quickOpenResults.length
      )
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const chosen = quickOpenResults[highlightedQuickIndex]
      if (chosen) {
        openQuickOpenFile(chosen)
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeQuickOpen()
    }
  }

  async function performSearch(rawQuery: string, options: FileSearchOptions): Promise<void> {
    const pid = projectIdRef.current
    const query = rawQuery.trim()
    const requestId = searchRequestRef.current + 1
    searchRequestRef.current = requestId
    if (!pid || !projectExistsRef.current || !query) {
      setSearchLoading(false)
      setSearchError(null)
      setSearchResults(null)
      return
    }
    setSearchLoading(true)
    setSearchError(null)
    try {
      const result = await window.roblue.files.search(pid, query, options)
      if (projectIdRef.current !== pid || searchRequestRef.current !== requestId) {
        return
      }
      if (!result.ok) {
        setSearchResults(null)
        setSearchError(result.error)
        return
      }
      setSearchResults(result.value)
    } catch (caught) {
      if (projectIdRef.current === pid && searchRequestRef.current === requestId) {
        setSearchResults(null)
        setSearchError(errorMessage(caught, 'Could not search project files.'))
      }
    } finally {
      if (projectIdRef.current === pid && searchRequestRef.current === requestId) {
        setSearchLoading(false)
      }
    }
  }

  function submitSearchNow(): void {
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    void performSearch(searchQuery, {
      caseSensitive: searchCaseSensitive,
      wholeWord: searchWholeWord,
      regex: searchRegex,
      include: searchInclude,
      exclude: searchExclude
    })
  }

  function handleOpenSearchMatch(match: FileSearchMatch): void {
    const path = normalizeRelativePath(match.path)
    if (!path) {
      return
    }
    setPendingReveal({ path, line: match.line, column: match.column })
    expandPath(path, false)
    void openFileRef.current?.(path)
  }

  function handleOpenDiagnostic(diagnostic: SeleneDiagnostic): void {
    const path = normalizeRelativePath(diagnostic.path)
    if (!path) {
      return
    }
    setPendingReveal({ path, line: diagnostic.line, column: diagnostic.column })
    expandPath(path, false)
    void openFileRef.current?.(path)
  }

  const openFileAtLocation = useCallback(
    (rawPath: string, line?: number, column = 1): void => {
      const normalized = normalizeRelativePath(rawPath)
      if (!normalized) {
        return
      }
      if (typeof line === 'number' && Number.isFinite(line) && line >= 1) {
        setPendingReveal({ path: normalized, line, column })
      }
      expandPath(normalized, false)
      void openFileRef.current?.(normalized)
    },
    [expandPath]
  )

  async function handleExternalReload(path: string): Promise<void> {
    if (savingRef.current) {
      return
    }
    await reloadTab(path, false)
  }

  function dismissExternalChanged(path: string): void {
    setTabs((previous) =>
      previous.map((tab) => (tab.path === path ? { ...tab, externalChanged: false } : tab))
    )
  }

  async function handleFormat(): Promise<void> {
    const pid = projectIdRef.current
    const path = activePathRef.current
    if (!pid || !path || !projectExistsRef.current || formattingRef.current || savingRef.current) {
      return
    }
    const editor = editorRef.current
    if (!editor) {
      return
    }
    const content = editor.getValue()
    formattingRef.current = true
    setFormatting(true)
    try {
      const result = await window.roblue.files.formatStylua(pid, path, content)
      if (projectIdRef.current !== pid || activePathRef.current !== path) {
        return
      }
      if (!result.ok) {
        pushToast({ tone: 'warning', message: result.error })
        return
      }
      if (!result.value.changed) {
        pushToast({ tone: 'info', message: 'Already formatted with StyLua.' })
        return
      }
      const currentEditor = editorRef.current
      if (!currentEditor) {
        return
      }
      currentEditor.applyFormat(result.value.formatted)
      captureActiveDraft()
      handleEditorDirtyChange(path, true)
      pushToast({ tone: 'success', message: 'Formatted with StyLua.' })
    } catch (caught) {
      if (projectIdRef.current === pid) {
        pushToast({
          tone: 'warning',
          message: errorMessage(caught, 'StyLua could not format this file.')
        })
      }
    } finally {
      formattingRef.current = false
      if (projectIdRef.current === pid) {
        setFormatting(false)
      }
    }
  }

  async function handleLint(): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || !projectExistsRef.current || lintingRef.current || savingRef.current) {
      return
    }
    lintingRef.current = true
    setLinting(true)
    try {
      const result = await window.roblue.files.lintSelene(pid)
      if (projectIdRef.current !== pid) {
        return
      }
      if (!result.ok) {
        setLintResult(null)
        pushToast({ tone: 'warning', message: result.error })
        return
      }
      const value = result.value
      setLintResult(value)
      if (!value.available) {
        if (value.message) {
          pushToast({ tone: 'info', message: value.message })
        }
        return
      }
      if (value.diagnostics.length > 0 || value.message) {
        setProblemsExpanded(true)
      } else {
        pushToast({ tone: 'success', message: 'Selene found no problems.' })
      }
    } catch (caught) {
      if (projectIdRef.current === pid) {
        setLintResult(null)
        pushToast({
          tone: 'warning',
          message: errorMessage(caught, 'Selene could not lint this project.')
        })
      }
    } finally {
      lintingRef.current = false
      if (projectIdRef.current === pid) {
        setLinting(false)
      }
    }
  }

  const handleTreeToggle = useCallback((node: FileNode, recursive = false): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (recursive && node.kind === 'directory') {
        const subtreePaths = collectSubtreeDirectoryPaths(node)
        if (next.has(node.path)) {
          for (const dirPath of subtreePaths) {
            next.delete(dirPath)
          }
        } else {
          for (const dirPath of subtreePaths) {
            next.add(dirPath)
          }
        }
        return next
      }
      if (next.has(node.path)) {
        next.delete(node.path)
      } else {
        next.add(node.path)
      }
      return next
    })
  }, [])

  const handleTreeOpen = useCallback((path: string): void => {
    void openFileRef.current?.(path)
  }, [])

  const handleTreeRename = useCallback((node: FileNode): void => {
    beginRenameRef.current(node)
  }, [])

  const handleTreeDelete = useCallback((node: FileNode): void => {
    void handleDeleteNodeRef.current(node)
  }, [])

  const handleCollapseAll = useCallback((): void => {
    setExpanded(new Set())
  }, [])

  const handleExpandTop = useCallback((): void => {
    if (tree) {
      setExpanded(collectTopLevelDirectories(tree.nodes))
    }
  }, [tree])

  const triggerTreeRefresh = useCallback((): void => {
    setTreeTick((tick) => tick + 1)
  }, [])

  const focusSearch = useCallback((): void => {
    setSearchOpen(true)
    setSearchFocusTick((tick) => tick + 1)
  }, [])

  const toggleSearch = useCallback((): void => {
    setSearchOpen((prev) => {
      const next = !prev
      if (next) {
        setSearchFocusTick((tick) => tick + 1)
      }
      return next
    })
  }, [])

  const closeSearch = useCallback((): void => {
    setSearchOpen(false)
    setSearchQuery('')
    setSearchResults(null)
    setSearchError(null)
    setSearchLoading(false)
    searchRequestRef.current += 1
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
  }, [])

  openFileRef.current = openFile
  saveRef.current = () => handleSave()
  closeTabRef.current = handleCloseTab
  beginRenameRef.current = beginRename
  handleDeleteNodeRef.current = handleDeleteNode
  quickOpenOpenRef.current = quickOpenOpen
  closeQuickOpenRef.current = closeQuickOpen
  openQuickOpenRef.current = openQuickOpenDialog
  handleFileChangeEventRef.current = handleFileChangeEvent
  performSearchRef.current = performSearch

  useEffect(() => {
    onDirtyChangeRef.current?.(codeDirty)
  }, [codeDirty])

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false)
    }
  }, [])

  useEffect(() => {
    const liveDrafts = liveDraftsRef.current
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      const pid = projectIdRef.current
      liveDrafts.clear()
      if (!pid) {
        return
      }
      const cached = projectEditorCache.get(pid)
      if (!cached) {
        return
      }
      const cleanTabs = cached.tabs.map((tab) =>
        tab.dirty && tab.loadedFile
          ? { ...tab, draftContent: tab.loadedFile.content, dirty: false }
          : tab
      )
      projectEditorCache.set(pid, { tabs: cleanTabs, activePath: cached.activePath })
    }
  }, [])

  useEffect(() => {
    if (loadedProjectIdRef.current === projectId) {
      return
    }
    loadedProjectIdRef.current = projectId
    fileRequestRef.current += 1
    tabRequestsRef.current.clear()
    liveDraftsRef.current.clear()
    hasInitializedExpandedRef.current = false
    handledInitialPathRef.current = null
    savingRef.current = false

    const restored = readCachedState(projectId)
    setTree(null)
    setTreeError(null)
    setTreeLoading(false)
    setTreeTick(0)
    setExpanded(new Set())
    setFilterText('')
    setTabs(restored.tabs)
    setActivePath(restored.activePath)
    setEditorRevision((revision) => revision + 1)
    setSaving(false)
    setSaveNotice(null)
    setConflict(null)
    setCursor({ line: 1, column: 1 })
    setCrudForm(null)
    setCrudBusy(false)
    setCrudError(null)
    setSearchOpen(false)
    setQuickOpenOpen(false)
    setQuickOpenQuery('')
    setQuickOpenIndex(0)
    setSearchQuery('')
    setSearchCaseSensitive(false)
    setSearchWholeWord(false)
    setSearchRegex(false)
    setSearchInclude('')
    setSearchExclude('')
    setSearchFiltersOpen(false)
    setSearchResults(null)
    setSearchError(null)
    setSearchLoading(false)
    searchRequestRef.current += 1
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    if (treeRefreshTimerRef.current !== null) {
      window.clearTimeout(treeRefreshTimerRef.current)
      treeRefreshTimerRef.current = null
    }
    recentWritesRef.current.clear()
    formattingRef.current = false
    lintingRef.current = false
    setFormatting(false)
    setLinting(false)
    setLintResult(null)
    setProblemsExpanded(true)
    setPendingReveal(null)
  }, [projectId])

  useEffect(() => {
    if (!projectId || !projectExists) {
      setTree(null)
      setTreeError(null)
      setTreeLoading(false)
      return
    }

    let cancelled = false
    setTreeLoading(true)
    setTreeError(null)

    void (async () => {
      try {
        const result = await window.roblue.files.list(projectId)
        if (cancelled) {
          return
        }
        if (!result.ok) {
          setTreeError(result.error)
          return
        }
        setTree(result.value)
        const directories = collectDirectories(result.value.nodes)
        if (!hasInitializedExpandedRef.current) {
          hasInitializedExpandedRef.current = true
          setExpanded(collectTopLevelDirectories(result.value.nodes))
        } else {
          setExpanded((previous) => {
            const next = new Set([...previous].filter((path) => directories.has(path)))
            return next.size === previous.size ? previous : next
          })
        }
      } catch (caught) {
        if (!cancelled) {
          setTreeError(errorMessage(caught, 'Could not load files.'))
        }
      } finally {
        if (!cancelled) {
          setTreeLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [projectId, projectExists, treeTick])

  useEffect(() => {
    if (!projectId || !projectExists) {
      return
    }
    let active = true
    void window.roblue.files.watch(projectId).catch(() => undefined)
    const unsubscribe = window.roblue.files.onChanged((event) => {
      if (active) {
        handleFileChangeEventRef.current(event)
      }
    })
    return () => {
      active = false
      unsubscribe()
      void window.roblue.files.unwatch().catch(() => undefined)
      if (treeRefreshTimerRef.current !== null) {
        window.clearTimeout(treeRefreshTimerRef.current)
        treeRefreshTimerRef.current = null
      }
    }
  }, [projectId, projectExists])

  useEffect(() => {
    if (!quickOpenOpen) {
      return
    }
    const input = quickOpenInputRef.current
    if (!input) {
      return
    }
    input.focus()
    input.select()
  }, [quickOpenOpen])

  useEffect(() => {
    if (!projectId || !projectExists || !searchOpen) {
      searchRequestRef.current += 1
      setSearchResults(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    const query = searchQuery.trim()
    if (!query) {
      searchRequestRef.current += 1
      setSearchResults(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    searchTimerRef.current = window.setTimeout(() => {
      searchTimerRef.current = null
      if (projectIdRef.current === projectId) {
        void performSearchRef.current?.(searchQuery, {
          caseSensitive: searchCaseSensitive,
          wholeWord: searchWholeWord,
          regex: searchRegex,
          include: searchInclude,
          exclude: searchExclude
        })
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current)
        searchTimerRef.current = null
      }
    }
  }, [
    searchOpen,
    searchQuery,
    searchCaseSensitive,
    searchWholeWord,
    searchRegex,
    searchInclude,
    searchExclude,
    projectId,
    projectExists
  ])

  useEffect(() => {
    if (!searchOpen) {
      return
    }
    const input = searchInputRef.current
    if (!input) {
      return
    }
    input.focus()
    if (searchFocusTick > 0) {
      input.select()
    }
  }, [searchOpen, searchFocusTick])

  useEffect(() => {
    if (!pendingReveal || activePath !== pendingReveal.path) {
      return
    }
    const targetTab = tabs.find((tab) => tab.path === pendingReveal.path)
    if (!targetTab || targetTab.loading || !targetTab.loadedFile || targetTab.error) {
      return
    }
    const frame = window.requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) {
        return
      }
      editor.revealLine(pendingReveal.line, pendingReveal.column)
      setPendingReveal((current) => (current === pendingReveal ? null : current))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [pendingReveal, activePath, tabs])

  const activeDiagnostics = useMemo(() => {
    if (!lintResult || !lintResult.available || !activePath) {
      return []
    }
    return lintResult.diagnostics.filter(
      (diagnostic) => normalizeRelativePath(diagnostic.path) === activePath
    )
  }, [lintResult, activePath])

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) {
      return
    }
    editor.setDiagnostics(lintResult?.available ? activeDiagnostics : [])
  }, [activeDiagnostics, lintResult, activePath, activeTab, editorRevision])

  useEffect(() => {
    if (!projectId) {
      return
    }
    const cacheTabs = tabs
      .filter((tab) => !tab.loading || tab.loadedFile !== null)
      .map((tab) => {
        const liveDraft = liveDraftsRef.current.get(tab.path)
        return {
          ...tab,
          draftContent: tab.dirty && liveDraft !== undefined ? liveDraft : tab.draftContent,
          loading: false
        }
      })
    const cacheActive = cacheTabs.some((tab) => tab.path === activePath)
      ? activePath
      : (cacheTabs[0]?.path ?? null)
    projectEditorCache.set(projectId, { tabs: cacheTabs, activePath: cacheActive })
  }, [projectId, tabs, activePath])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const modifier = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (modifier && !event.altKey && key === 's') {
        if (!editorActiveRef.current) {
          return
        }
        event.preventDefault()
        void saveRef.current?.()
        return
      }
      if (event.key === 'Escape' && quickOpenOpenRef.current) {
        event.preventDefault()
        closeQuickOpenRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent): void => {
      const modifier = event.ctrlKey || event.metaKey
      if (!modifier || event.altKey) {
        return
      }
      const key = event.key.toLowerCase()
      if (event.shiftKey && key === 'f') {
        if (!projectIdRef.current || !projectExistsRef.current) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        setSearchOpen(true)
        setSearchFocusTick((tick) => tick + 1)
        onSearchShortcutRef.current?.()
        return
      }
      if (!event.shiftKey && key === 'p') {
        if (!projectIdRef.current || !projectExistsRef.current) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        openQuickOpenRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => window.removeEventListener('keydown', onKeyDownCapture, true)
  }, [])

  useEffect(() => {
    if (!initialFilePath) {
      handledInitialPathRef.current = null
      return
    }
    if (!projectId || !projectExists) {
      return
    }
    const key = `${projectId}:${initialFilePath}`
    if (handledInitialPathRef.current === key) {
      return
    }
    handledInitialPathRef.current = key
    void openFileRef.current?.(initialFilePath)
    onInitialFilePathHandledRef.current?.()
  }, [initialFilePath, projectId, projectExists])

  const crudFormOpen = crudForm !== null
  const crudFormKind = crudForm?.kind
  const crudFormTargetPath = crudForm?.targetPath
  useEffect(() => {
    if (!crudFormOpen) {
      return
    }
    const input = crudInputRef.current
    if (!input) {
      return
    }
    input.focus()
    const end = input.value.length
    input.setSelectionRange(end, end)
  }, [crudFormOpen, crudFormKind, crudFormTargetPath])

  const filteredTree = useMemo(() => {
    if (!tree) {
      return null
    }
    return filterFileTree(tree.nodes, filterText)
  }, [tree, filterText])

  const isFiltering = filterText.trim().length > 0
  const visibleNodes = filteredTree?.nodes ?? []
  const effectiveExpanded = useMemo(() => {
    if (!isFiltering || !filteredTree || filteredTree.expanded.size === 0) {
      return expanded
    }
    return new Set([...expanded, ...filteredTree.expanded])
  }, [expanded, filteredTree, isFiltering])

  const languageId = activeTab ? languageForPath(activeTab.path) : 'plaintext'
  const languageBadge = activeTab ? languageLabelForPath(activeTab.path) : 'Plain Text'
  const conflictIsActive = Boolean(conflict && activeTab && conflict.path === activeTab.path)
  const statusText = conflictIsActive
    ? 'Conflict'
    : saving
      ? 'Saving…'
      : dirty
        ? 'Modified'
        : (saveNotice ?? 'Saved')

  const quickOpenModal = quickOpenOpen ? (
    <div
      className="quick-open-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closeQuickOpen()
        }
      }}
    >
      <div
        className="quick-open"
        role="dialog"
        aria-modal="true"
        aria-label="Quick open file"
        data-testid="quick-open-dialog"
      >
        <div className="quick-open__field">
          <Icon name="search" size={14} />
          <input
            ref={quickOpenInputRef}
            type="text"
            className="quick-open__input"
            aria-label="Quick open search"
            placeholder="Search files by name or path…"
            value={quickOpenQuery}
            onChange={(event) => {
              setQuickOpenQuery(event.target.value)
              setQuickOpenIndex(0)
            }}
            onKeyDown={handleQuickOpenKeyDown}
            spellCheck={false}
            autoComplete="off"
            autoFocus
          />
          <kbd className="quick-open__kbd">Esc</kbd>
        </div>
        {quickOpenResults.length === 0 ? (
          <p className="quick-open__empty">
            {allFiles.length === 0
              ? 'No files available in this project.'
              : `No files match “${quickOpenQuery.trim()}”.`}
          </p>
        ) : (
          <div className="quick-open__results">
            {quickOpenResults.map((filePath, index) => {
              const directory = parentDirectory(filePath)
              const isHighlighted = index === highlightedQuickIndex
              return (
                <button
                  key={filePath}
                  type="button"
                  className={`quick-open__item ${isHighlighted ? 'is-active' : ''}`}
                  onMouseEnter={() => setQuickOpenIndex(index)}
                  onClick={() => openQuickOpenFile(filePath)}
                >
                  <FileTypeIcon path={filePath} size={14} />
                  <span className="quick-open__path">
                    {directory ? <span className="quick-open__dir">{directory}/</span> : null}
                    <span className="quick-open__name">{baseName(filePath)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
        <div className="quick-open__footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
          <span className="quick-open__count">
            {quickOpenResults.length}
            {allFiles.length > quickOpenResults.length ? ` of ${allFiles.length}` : ''} files
          </span>
        </div>
      </div>
    </div>
  ) : null

  return {
    tree,
    treeLoading,
    treeError,
    visibleNodes,
    isFiltering,
    effectiveExpanded,
    filterText,
    setFilterText,
    searchOpen,
    setSearchOpen,
    toggleSearch,
    closeSearch,
    tabs,
    activeTab,
    activePath,
    dirty,
    dirtyPaths,
    codeDirty,
    fileLoading,
    editorRevision,
    editorRef,
    saving,
    saveNotice,
    conflict,
    conflictIsActive,
    cursor,
    languageId,
    languageBadge,
    statusText,
    crudForm,
    setCrudForm,
    crudBusy,
    crudError,
    crudInputRef,
    searchInputRef,
    searchQuery,
    setSearchQuery,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchWholeWord,
    setSearchWholeWord,
    searchRegex,
    setSearchRegex,
    searchInclude,
    setSearchInclude,
    searchExclude,
    setSearchExclude,
    searchFiltersOpen,
    setSearchFiltersOpen,
    searchFileMatches,
    searchResults,
    searchLoading,
    searchError,
    formatting,
    linting,
    lintResult,
    setLintResult,
    problemsExpanded,
    setProblemsExpanded,
    formatEnabled,
    lintEnabled,
    formatBlockedMessage,
    lintBlockedMessage,
    openFile,
    activateTab,
    handleCloseTab,
    handleSave,
    handleDiscard,
    handleReload,
    handleConflictReload,
    handleOverwriteConflict,
    handleExternalReload,
    dismissExternalChanged,
    handleFormat,
    handleLint,
    handleEditorDirtyChange,
    handleCursorChange,
    handleEditorBeforeDispose,
    captureActiveDraft,
    pruneCleanTabs,
    beginCreate,
    cancelCrud,
    submitCrud,
    handleTreeToggle,
    handleTreeOpen,
    handleTreeRename,
    handleTreeDelete,
    handleCollapseAll,
    handleExpandTop,
    triggerTreeRefresh,
    refreshCleanTabs,
    handleOpenInEditor,
    openQuickOpenDialog,
    submitSearchNow,
    handleOpenSearchMatch,
    handleOpenDiagnostic,
    openFileAtLocation,
    focusSearch,
    confirmDialog,
    quickOpenModal
  }
}

export type CodeWorkspaceController = ReturnType<typeof useCodeWorkspace>
