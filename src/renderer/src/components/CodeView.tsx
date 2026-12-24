import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import type {
  FileNode,
  Project,
  ProjectFileTree,
  TextFileContent
} from '@shared/contracts'
import { Icon } from './Icon'
import { MonacoCodeEditor, type MonacoCodeEditorHandle } from './MonacoCodeEditor'
import { ReviewPanel } from './ReviewPanel'
import { useConfirmDialog } from './ConfirmDialog'
import { languageForPath, languageLabelForPath } from '../lib/languages'
import '../styles/code-enhancements.css'

interface CodeViewProps {
  project: Project | null
  onGoProjects: () => void
  onGoChat: () => void
  onDirtyChange?: (dirty: boolean) => void
  initialFilePath?: string | null
  onInitialFilePathHandled?: () => void
}

type CodeMode = 'editor' | 'review'

interface EditorTab {
  path: string
  loadedFile: TextFileContent | null
  draftContent: string
  dirty: boolean
  loading: boolean
  error: string | null
}

interface CachedProjectState {
  tabs: EditorTab[]
  activePath: string | null
}

interface ConflictState {
  path: string
  message: string
}

interface CrudFormState {
  kind: 'createFile' | 'createFolder' | 'rename'
  value: string
  targetPath?: string
  targetKind?: FileNode['kind']
}

const projectEditorCache = new Map<string, CachedProjectState>()

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

function baseName(filePath: string): string {
  const index = filePath.lastIndexOf('/')
  return index >= 0 ? filePath.slice(index + 1) : filePath
}

function parentDirectory(filePath: string): string {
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

function filterFileTree(nodes: FileNode[], query: string): { nodes: FileNode[]; expanded: Set<string> } {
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
    .map((tab) => ({ ...tab, loading: false }))
  const activePath = tabs.some((tab) => tab.path === cached.activePath)
    ? cached.activePath
    : tabs[0]?.path ?? null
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

function formatFileSize(bytes: number): string {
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

interface FileTreeRowProps {
  node: FileNode
  depth: number
  expanded: ReadonlySet<string>
  selectedPath: string | null
  dirtyPaths: ReadonlySet<string>
  disabled: boolean
  onToggle: (path: string) => void
  onOpen: (path: string) => void
  onRename: (node: FileNode) => void
  onDelete: (node: FileNode) => void
}

const FileTreeRow = memo(function FileTreeRow({
  node,
  depth,
  expanded,
  selectedPath,
  dirtyPaths,
  disabled,
  onToggle,
  onOpen,
  onRename,
  onDelete
}: FileTreeRowProps): React.JSX.Element {
  const paddingLeft = `${8 + depth * 14}px`

  if (node.kind === 'directory') {
    const isExpanded = expanded.has(node.path)
    return (
      <div className="file-tree-node" role="treeitem" aria-expanded={isExpanded}>
        <div className="file-row-wrap">
          <button
            type="button"
            className="file-row file-row--dir"
            style={{ paddingLeft }}
            onClick={() => onToggle(node.path)}
            title={node.path}
            disabled={disabled}
          >
            <Icon name={isExpanded ? 'chevronDown' : 'chevronRight'} size={13} />
            <Icon name="folder" size={15} />
            <span className="file-row__name">{node.name}</span>
          </button>
          <div className="file-row__actions">
            <button
              type="button"
              className="file-row__action"
              aria-label="Rename"
              title={`Rename ${node.name}`}
              onClick={() => onRename(node)}
              disabled={disabled}
            >
              <Icon name="pencil" size={12} />
            </button>
            <button
              type="button"
              className="file-row__action file-row__action--danger"
              aria-label="Delete"
              title={`Delete ${node.name}`}
              onClick={() => onDelete(node)}
              disabled={disabled}
            >
              <Icon name="trash" size={12} />
            </button>
          </div>
        </div>
        {isExpanded && node.children && node.children.length > 0 ? (
          <div role="group">
            {node.children.map((child) => (
              <FileTreeRow
                key={child.path}
                node={child}
                depth={depth + 1}
                expanded={expanded}
                selectedPath={selectedPath}
                dirtyPaths={dirtyPaths}
                disabled={disabled}
                onToggle={onToggle}
                onOpen={onOpen}
                onRename={onRename}
                onDelete={onDelete}
              />
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const isSelected = selectedPath === node.path
  const isDirty = dirtyPaths.has(node.path)
  return (
    <div role="treeitem" aria-selected={isSelected}>
      <div className="file-row-wrap">
        <button
          type="button"
          className={`file-row file-row--file ${isSelected ? 'is-selected' : ''}`}
          style={{ paddingLeft }}
          onClick={() => onOpen(node.path)}
          title={node.path}
          disabled={disabled}
        >
          <span className="file-row__spacer" />
          <Icon name="file" size={15} />
          <span className="file-row__name">{node.name}</span>
          {isDirty ? (
            <span
              className="file-row__dirty"
              title="Unsaved changes"
              aria-label="Unsaved changes"
            />
          ) : null}
        </button>
        <div className="file-row__actions">
          <button
            type="button"
            className="file-row__action"
            aria-label="Rename"
            title={`Rename ${node.name}`}
            onClick={() => onRename(node)}
            disabled={disabled}
          >
            <Icon name="pencil" size={12} />
          </button>
          <button
            type="button"
            className="file-row__action file-row__action--danger"
            aria-label="Delete"
            title={`Delete ${node.name}`}
            onClick={() => onDelete(node)}
            disabled={disabled}
          >
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>
    </div>
  )
})

export function CodeView({
  project,
  onGoProjects,
  onGoChat,
  onDirtyChange,
  initialFilePath,
  onInitialFilePathHandled
}: CodeViewProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false

  const initialCache = useMemo(() => readCachedState(projectId), [projectId])
  const [mode, setMode] = useState<CodeMode>('editor')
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
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [crudForm, setCrudForm] = useState<CrudFormState | null>(null)
  const [crudBusy, setCrudBusy] = useState(false)
  const [crudError, setCrudError] = useState<string | null>(null)
  const [explorerError, setExplorerError] = useState<string | null>(null)

  const { confirm, dialog } = useConfirmDialog()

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

  const editorRef = useRef<MonacoCodeEditorHandle | null>(null)
  const fileRequestRef = useRef(0)
  const tabRequestsRef = useRef<Map<string, number>>(new Map())
  const liveDraftsRef = useRef<Map<string, string>>(new Map())
  const hasInitializedExpandedRef = useRef(false)
  const loadedProjectIdRef = useRef(projectId)
  const handledInitialPathRef = useRef<string | null>(null)
  const crudInputRef = useRef<HTMLInputElement | null>(null)
  const unmountedRef = useRef(false)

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

  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  const onInitialFilePathHandledRef = useRef(onInitialFilePathHandled)
  onInitialFilePathHandledRef.current = onInitialFilePathHandled
  const openFileRef = useRef<((path: string, options?: { forceReload?: boolean }) => Promise<void>) | null>(
    null
  )
  const saveRef = useRef<(() => Promise<void>) | null>(null)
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
    if (nextDirty) {
      setSaveError(null)
    } else {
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

  async function activateTab(path: string): Promise<void> {
    if (savingRef.current) {
      return
    }
    if (activePathRef.current === path) {
      setMode('editor')
      return
    }
    captureActiveDraft()
    setActivePath(path)
    setMode('editor')
    setConflict((previous) => (previous?.path === path ? previous : null))
    setSaveError(null)
    setSaveNotice(null)
  }

  async function openFile(
    rawPath: string,
    options: { forceReload?: boolean } = {}
  ): Promise<void> {
    const pid = projectIdRef.current
    if (!pid || !projectExistsRef.current) {
      return
    }
    const path = formatFilePath(rawPath)
    if (!path || savingRef.current) {
      return
    }
    setMode('editor')
    if (activePathRef.current !== path) {
      captureActiveDraft()
      setActivePath(path)
      setConflict((previous) => (previous && previous.path !== path ? null : previous))
      setSaveError(null)
      setSaveNotice(null)
    }

    const existing = tabsRef.current.find((tab) => tab.path === path)
    if (existing && !options.forceReload) {
      if (existing.loading) {
        return
      }
      if (existing.loadedFile && !existing.error) {
        setMode('editor')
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
          error: null
        }
      ]
    })

    const requestId = fileRequestRef.current + 1
    fileRequestRef.current = requestId
    tabRequestsRef.current.set(path, requestId)

    try {
      const result = await window.placewright.files.read(pid, path)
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
        setSaveError(null)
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
      previous.map((item) =>
        item.path === path ? { ...item, loading: true, error: null } : item
      )
    )

    try {
      const result = await window.placewright.files.read(pid, path)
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
                error: null
              }
            : item
        )
      )
      if (activePathRef.current === path) {
        setEditorRevision((revision) => revision + 1)
        setConflict((previous) => (previous?.path === path ? null : previous))
        setSaveError(null)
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
    setSaveError(null)

    try {
      const result = await window.placewright.files.write(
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
          setSaveError(result.error)
        }
        return
      }
      const saved = result.value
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
            error: null
          }
        })
      )
      setSaveNotice(`Saved ${new Date(saved.modifiedAt).toLocaleTimeString()}`)
      setSaveError(null)
      setConflict((previous) => (previous?.path === path ? null : previous))
    } catch (caught) {
      if (projectIdRef.current === saveProjectId) {
        const message = errorMessage(caught, 'Could not save file.')
        if (!force && isDiskConflictError(message)) {
          setConflict({ path, message })
        } else {
          setSaveError(message)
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
          ? { ...item, draftContent: baseline, dirty: false, error: null }
          : item
      )
    )
    setSaveNotice(null)
    setSaveError(null)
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
      setSaveError(null)
      setSaveNotice(null)
    }
  }

  function expandPath(path: string, includeSelf: boolean): void {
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
  }

  function applyRenameSuccess(oldPath: string, newPath: string): void {
    const editor = editorRef.current
    const currentActive = activePathRef.current
    const liveValue = editor?.getValue()
    const liveDirty = editor?.isDirty()
    const matches = (path: string): boolean =>
      path === oldPath || path.startsWith(`${oldPath}/`)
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

  function beginCreate(kind: 'createFile' | 'createFolder'): void {
    if (savingRef.current || !tree) {
      return
    }
    const active = activePathRef.current
    const baseDir = active ? parentDirectory(active) : ''
    setCrudError(null)
    setExplorerError(null)
    setCrudForm({ kind, value: baseDir ? `${baseDir}/` : '' })
  }

  function beginRename(node: FileNode): void {
    if (savingRef.current) {
      return
    }
    setCrudError(null)
    setExplorerError(null)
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
    const raw = formatFilePath(form.value.trim())
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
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
    setExplorerError(null)
    try {
      if (form.kind === 'createFile') {
        const result = await window.placewright.files.createFile(pid, raw, '')
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        setCrudForm(null)
        expandPath(result.value.path, false)
        setTreeTick((tick) => tick + 1)
        await openFile(result.value.path)
      } else if (form.kind === 'createFolder') {
        const result = await window.placewright.files.createDirectory(pid, raw)
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        setCrudForm(null)
        expandPath(result.value.path, true)
        setTreeTick((tick) => tick + 1)
      } else {
        const targetPath = form.targetPath
        if (!targetPath) {
          return
        }
        const result = await window.placewright.files.rename(pid, targetPath, raw)
        if (projectIdRef.current !== pid) {
          return
        }
        if (!result.ok) {
          setCrudError(result.error)
          return
        }
        setCrudForm(null)
        applyRenameSuccess(targetPath, raw)
        expandPath(raw, form.targetKind === 'directory')
        setTreeTick((tick) => tick + 1)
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
    setExplorerError(null)
    try {
      const result = await window.placewright.files.delete(pid, node.path)
      if (projectIdRef.current !== pid) {
        return
      }
      if (!result.ok) {
        setExplorerError(result.error)
        return
      }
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
        setSaveError(null)
        setSaveNotice(null)
      }
      setTreeTick((tick) => tick + 1)
    } catch (caught) {
      if (projectIdRef.current === pid) {
        setExplorerError(errorMessage(caught, 'Could not delete entry.'))
      }
    }
  }

  const refreshCleanTabs = useCallback(async (): Promise<void> => {
    const pid = projectIdRef.current
    if (!pid) {
      return
    }
    setTreeTick((tick) => tick + 1)
    const cleanTabs = tabsRef.current.filter(
      (tab) => !tab.dirty && tab.loadedFile && !tab.loading
    )
    if (cleanTabs.length === 0) {
      return
    }
    let activeRefreshed = false
    for (const tab of cleanTabs) {
      try {
        const result = await window.placewright.files.read(pid, tab.path)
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
      setSaveError(null)
    }
  }, [])

  const handleReviewFilesChanged = useCallback((): void => {
    void refreshCleanTabs()
  }, [refreshCleanTabs])

  const handleOpenInEditor = useCallback((relativePath: string): void => {
    setMode('editor')
    void openFileRef.current?.(relativePath)
  }, [])

  const handleTreeToggle = useCallback((path: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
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

  function handleCollapseAll(): void {
    setExpanded(new Set())
  }

  function handleExpandTop(): void {
    if (tree) {
      setExpanded(collectTopLevelDirectories(tree.nodes))
    }
  }

  function handleShowEditor(): void {
    setMode('editor')
  }

  function handleShowReview(): void {
    setMode('review')
  }

  openFileRef.current = openFile
  saveRef.current = () => handleSave()
  beginRenameRef.current = beginRename
  handleDeleteNodeRef.current = handleDeleteNode

  useEffect(() => {
    onDirtyChangeRef.current?.(codeDirty)
  }, [codeDirty])

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false)
    }
  }, [])

  // Leaving Code always follows either clean tabs or a confirmed discard, so
  // keep open tabs for the next visit but drop any unsaved draft snapshots.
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

  // Reset per-project state when the active project changes, restoring cached tabs.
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
    setMode('editor')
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
    setSaveError(null)
    setSaveNotice(null)
    setConflict(null)
    setCursor({ line: 1, column: 1 })
    setCrudForm(null)
    setCrudBusy(false)
    setCrudError(null)
    setExplorerError(null)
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
        const result = await window.placewright.files.list(projectId)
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

  // Keep a lightweight module cache of open tabs (including live dirty drafts)
  // so switching away from Code and back preserves tabs and the active file.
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
      : cacheTabs[0]?.path ?? null
    projectEditorCache.set(projectId, { tabs: cacheTabs, activePath: cacheActive })
  }, [projectId, tabs, activePath])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 's'
      ) {
        event.preventDefault()
        void saveRef.current?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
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
    setMode('editor')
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
        : saveNotice ?? 'Saved'

  const explorer =
    project && projectExists ? (
      <aside className="code-explorer card" aria-label="Project files">
        <div className="code-explorer__head">
          <div className="code-explorer__titles">
            <span className="code-explorer__eyebrow">Explorer</span>
            <strong title={project.path}>{project.name}</strong>
          </div>
          <div className="code-explorer__head-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="Refresh files"
              title="Refresh files"
              onClick={() => setTreeTick((tick) => tick + 1)}
              disabled={treeLoading}
            >
              <Icon name="refresh" size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Collapse all"
              title="Collapse all folders"
              onClick={handleCollapseAll}
              disabled={!tree || tree.nodes.length === 0}
            >
              <Icon name="chevronRight" size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Expand top"
              title="Expand top-level folders"
              onClick={handleExpandTop}
              disabled={!tree || tree.nodes.length === 0}
            >
              <Icon name="chevronDown" size={15} />
            </button>
          </div>
        </div>

        <div className="code-explorer__filter">
          <Icon name="search" size={13} />
          <input
            type="search"
            className="code-explorer__filter-input"
            aria-label="Filter files"
            placeholder="Filter files…"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            spellCheck={false}
          />
          {filterText ? (
            <button
              type="button"
              className="code-explorer__filter-clear"
              aria-label="Clear filter"
              title="Clear filter"
              onClick={() => setFilterText('')}
            >
              <Icon name="close" size={11} />
            </button>
          ) : null}
        </div>

        <div className="code-explorer__toolbar">
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => beginCreate('createFile')}
            disabled={!tree || saving || crudBusy}
          >
            <Icon name="plus" size={12} />
            New file
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => beginCreate('createFolder')}
            disabled={!tree || saving || crudBusy}
          >
            <Icon name="folderPlus" size={12} />
            New folder
          </button>
        </div>

        <div className="code-explorer__body">
          {explorerError ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={15} />
              <span>{explorerError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss explorer error"
                onClick={() => setExplorerError(null)}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          ) : null}

          {crudForm ? (
            <form className="explorer-crud" onSubmit={(event) => void submitCrud(event)}>
              <label className="explorer-crud__label" htmlFor="explorer-crud-input">
                {crudForm.kind === 'createFile'
                  ? 'New file path'
                  : crudForm.kind === 'createFolder'
                    ? 'New folder path'
                    : 'Rename to'}
              </label>
              <div className="explorer-crud__row">
                <input
                  id="explorer-crud-input"
                  ref={crudInputRef}
                  className="explorer-crud__input"
                  value={crudForm.value}
                  onChange={(event) =>
                    setCrudForm((previous) =>
                      previous ? { ...previous, value: event.target.value } : previous
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      cancelCrud()
                    }
                  }}
                  placeholder={
                    crudForm.kind === 'createFile'
                      ? 'src/new-file.luau'
                      : crudForm.kind === 'createFolder'
                        ? 'src/new-folder'
                        : 'new/path'
                  }
                  disabled={crudBusy}
                  autoFocus
                  spellCheck={false}
                />
                <button
                  type="submit"
                  className="btn btn--primary btn--small"
                  disabled={crudBusy || !crudForm.value.trim()}
                >
                  {crudBusy
                    ? 'Working…'
                    : crudForm.kind === 'rename'
                      ? 'Rename'
                      : 'Create'}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={cancelCrud}
                  disabled={crudBusy}
                >
                  Cancel
                </button>
              </div>
              {crudError ? (
                <p className="explorer-crud__error" role="alert">
                  {crudError}
                </p>
              ) : null}
            </form>
          ) : null}

          {treeError && tree ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={15} />
              <span>{treeError}</span>
            </div>
          ) : null}

          {treeLoading && !tree ? (
            <div className="code-explorer__status" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Loading files…</span>
            </div>
          ) : treeError && !tree ? (
            <div className="notice notice--danger" role="alert">
              <Icon name="alert" size={15} />
              <span>{treeError}</span>
            </div>
          ) : tree && tree.nodes.length === 0 ? (
            <p className="code-explorer__hint">This project folder is empty.</p>
          ) : tree ? (
            visibleNodes.length === 0 && isFiltering ? (
              <p className="code-explorer__hint">
                No files match “{filterText.trim()}”.
              </p>
            ) : (
              <div role="tree" aria-label="Files">
                {visibleNodes.map((node) => (
                  <FileTreeRow
                    key={node.path}
                    node={node}
                    depth={0}
                    expanded={effectiveExpanded}
                    selectedPath={activePath}
                    dirtyPaths={dirtyPaths}
                    disabled={saving}
                    onToggle={handleTreeToggle}
                    onOpen={handleTreeOpen}
                    onRename={handleTreeRename}
                    onDelete={handleTreeDelete}
                  />
                ))}
              </div>
            )
          ) : (
            <p className="code-explorer__hint">No files loaded.</p>
          )}
          {tree?.truncated ? (
            <p className="code-explorer__hint">
              Some entries were omitted because this project is very large.
            </p>
          ) : null}
        </div>
      </aside>
    ) : null

  return (
    <div className="view code-view">
      <header className="page-header code-page-header">
        <div>
          <p className="eyebrow">Files &amp; review</p>
          <h1>Code</h1>
          <p className="page-subtitle">
            Browse project files, edit with Monaco, and review each agent turn side by side.
          </p>
        </div>
        {project ? (
          <div className="project-context" title={project.path}>
            <Icon name="folder" size={16} />
            <div className="project-context__text">
              <span>{project.name}</span>
              <code>{project.path}</code>
            </div>
          </div>
        ) : null}
      </header>

      {!project ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="code" size={26} />
          </div>
          <p className="eyebrow">No active project</p>
          <h2>Open a project to browse its code</h2>
          <p>
            The Code workspace reads files from the active project folder. Open or add a project,
            then return here to edit and review agent changes.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !project.exists ? (
        <div className="chat-inline-warning" role="alert">
          <Icon name="alert" size={16} />
          <span>
            Project folder not found: <code>{project.path}</code>. Reconnect the project before
            browsing files.
          </span>
          <button type="button" className="btn btn--secondary btn--small" onClick={onGoProjects}>
            Go to Projects
          </button>
        </div>
      ) : (
        <div className="code-layout">
          {explorer}
          <section className="code-main card">
            <div className="code-topbar">
              <div className="code-tabs" role="tablist" aria-label="Code workspace">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'editor'}
                  className={`code-tab ${mode === 'editor' ? 'is-active' : ''}`}
                  onClick={handleShowEditor}
                >
                  <Icon name="code" size={15} />
                  Editor
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'review'}
                  className={`code-tab ${mode === 'review' ? 'is-active' : ''}`}
                  onClick={handleShowReview}
                >
                  <Icon name="columns" size={15} />
                  Review
                </button>
              </div>

              {mode === 'editor' && activeTab?.loadedFile ? (
                <div className="editor-actions">
                  {dirty ? (
                    <span className="dirty-badge">Unsaved changes</span>
                  ) : saveNotice ? (
                    <span className="save-note">{saveNotice}</span>
                  ) : null}
                  {dirty ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleDiscard()}
                      disabled={saving}
                    >
                      Discard
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void handleReload()}
                    disabled={saving || fileLoading}
                  >
                    <Icon name="refresh" size={13} />
                    Reload
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => void handleSave()}
                    disabled={!dirty || saving || fileLoading}
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="editor-pane" hidden={mode !== 'editor'}>
              {tabs.length > 0 ? (
                <div className="editor-tabs" role="tablist" aria-label="Open files">
                  {tabs.map((tab) => {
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
                          onClick={() => void activateTab(tab.path)}
                          disabled={saving}
                        >
                          <span className="editor-tab__name">{baseName(tab.path)}</span>
                          {tab.dirty ? (
                            <span className="editor-tab__dirty" title="Unsaved changes" />
                          ) : null}
                        </button>
                        <button
                          type="button"
                          className="editor-tab__close"
                          aria-label={`Close ${baseName(tab.path)}`}
                          title="Close tab"
                          onClick={() => void handleCloseTab(tab.path)}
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
                  <Icon name="file" size={14} />
                  <code title={activePath}>{activePath}</code>
                  {activeTab?.loading ? <span className="save-note">Loading…</span> : null}
                </div>
              ) : null}

              {conflict && conflictIsActive ? (
                <div className="notice notice--warning editor-conflict" role="alert">
                  <Icon name="alert" size={15} />
                  <div className="editor-conflict__body">
                    <strong>File changed on disk</strong>
                    <span>{conflict.message}</span>
                    <div className="editor-conflict__actions">
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void handleConflictReload()}
                        disabled={saving}
                      >
                        Reload from disk
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger-soft btn--small"
                        onClick={() => void handleOverwriteConflict()}
                        disabled={saving}
                      >
                        Overwrite anyway
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              {saveError ? (
                <div className="notice notice--danger editor-notice" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{saveError}</span>
                </div>
              ) : null}

              <div className="editor-body">
                {!activeTab ? (
                  <div className="editor-placeholder">
                    <Icon name="file" size={26} />
                    <h3>Select a file to start editing</h3>
                    <p>
                      Choose a file from the explorer. Luau and Lua files open with syntax
                      highlighting and can be saved back to the project with{' '}
                      <kbd>Ctrl</kbd>+<kbd>S</kbd>.
                    </p>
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
                      onClick={() => void openFile(activeTab.path)}
                    >
                      Retry
                    </button>
                  </div>
                ) : activeTab.loadedFile ? (
                  <MonacoCodeEditor
                    key={`${activeTab.path}:${editorRevision}`}
                    ref={editorRef}
                    filePath={activeTab.path}
                    defaultValue={activeTab.draftContent}
                    savedValue={activeTab.loadedFile.content}
                    languageId={languageId}
                    onDirtyChange={(nextDirty) =>
                      handleEditorDirtyChange(activeTab.path, nextDirty)
                    }
                    onCursorChange={handleCursorChange}
                    onSave={() => void handleSave()}
                    onBeforeDispose={(value, isDirtyValue) =>
                      handleEditorBeforeDispose(activeTab.path, value, isDirtyValue)
                    }
                  />
                ) : (
                  <div className="editor-placeholder" role="status">
                    <span className="spinner" aria-hidden="true" />
                    <p>Opening {activeTab.path}…</p>
                  </div>
                )}
              </div>

              {activeTab?.loadedFile ? (
                <div className="editor-statusbar" data-testid="editor-statusbar">
                  <div className="editor-statusbar__group">
                    <span className="editor-statusbar__item">
                      Ln {cursor.line}, Col {cursor.column}
                    </span>
                    <span className="editor-statusbar__sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="language-badge" title="Language">
                      {languageBadge}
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
                      <span className="editor-statusbar__item editor-statusbar__path" title={activePath}>
                        {baseName(activePath)}
                      </span>
                    ) : null}
                    <span
                      className={`editor-statusbar__state ${
                        conflictIsActive
                          ? 'editor-statusbar__state--warn'
                          : dirty
                            ? 'editor-statusbar__state--dirty'
                            : 'editor-statusbar__state--saved'
                      }`}
                    >
                      {statusText}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>

            {mode === 'review' ? (
              <ReviewPanel
                project={project}
                onGoChat={onGoChat}
                onFilesChanged={handleReviewFilesChanged}
                onOpenInEditor={handleOpenInEditor}
              />
            ) : null}
          </section>
        </div>
      )}
      {dialog}
    </div>
  )
}
