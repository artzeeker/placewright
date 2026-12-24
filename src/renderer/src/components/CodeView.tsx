import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  FileNode,
  Project,
  ProjectFileTree,
  TextFileContent
} from '@shared/contracts'
import { Icon } from './Icon'
import { MonacoCodeEditor } from './MonacoCodeEditor'
import { ReviewPanel } from './ReviewPanel'
import { languageForPath } from '../lib/monaco'

interface CodeViewProps {
  project: Project | null
  onGoProjects: () => void
  onGoChat: () => void
  onDirtyChange?: (dirty: boolean) => void
}

type CodeMode = 'editor' | 'review'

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

function FileTreeRow({
  node,
  depth,
  expanded,
  onToggle,
  selectedPath,
  dirty,
  onOpen
}: {
  node: FileNode
  depth: number
  expanded: Set<string>
  onToggle: (path: string) => void
  selectedPath: string | null
  dirty: boolean
  onOpen: (path: string) => void
}): React.JSX.Element {
  const paddingLeft = `${8 + depth * 14}px`

  if (node.kind === 'directory') {
    const isExpanded = expanded.has(node.path)
    return (
      <div role="treeitem" aria-expanded={isExpanded}>
        <button
          type="button"
          className="file-row file-row--dir"
          style={{ paddingLeft }}
          onClick={() => onToggle(node.path)}
          title={node.path}
        >
          <Icon name={isExpanded ? 'chevronDown' : 'chevronRight'} size={13} />
          <Icon name="folder" size={15} />
          <span>{node.name}</span>
        </button>
        {isExpanded && node.children && node.children.length > 0 ? (
          <div role="group">
            {node.children.map((child) => (
              <FileTreeRow
                key={child.path}
                node={child}
                depth={depth + 1}
                expanded={expanded}
                onToggle={onToggle}
                selectedPath={selectedPath}
                dirty={dirty}
                onOpen={onOpen}
              />
            ))}
          </div>
        ) : null}
      </div>
    )
  }

  const isSelected = selectedPath === node.path
  return (
    <div role="treeitem" aria-selected={isSelected}>
      <button
        type="button"
        className={`file-row file-row--file ${isSelected ? 'is-selected' : ''}`}
        style={{ paddingLeft }}
        onClick={() => onOpen(node.path)}
        title={node.path}
      >
        <span className="file-row__spacer" />
        <Icon name="file" size={15} />
        <span className="file-row__name">{node.name}</span>
        {isSelected && dirty ? (
          <span className="file-row__dirty" title="Unsaved changes" aria-label="Unsaved changes" />
        ) : null}
      </button>
    </div>
  )
}

export function CodeView({
  project,
  onGoProjects,
  onGoChat,
  onDirtyChange
}: CodeViewProps): React.JSX.Element {
  const [mode, setMode] = useState<CodeMode>('editor')
  const [tree, setTree] = useState<ProjectFileTree | null>(null)
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [treeTick, setTreeTick] = useState(0)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [loadedFile, setLoadedFile] = useState<TextFileContent | null>(null)
  const [editorValue, setEditorValue] = useState('')
  const [editorRevision, setEditorRevision] = useState(0)
  const [fileLoading, setFileLoading] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)

  const fileRequestRef = useRef(0)
  const dirty = loadedFile !== null && editorValue !== loadedFile.content
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange

  useEffect(() => {
    onDirtyChangeRef.current?.(dirty)
  }, [dirty])

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false)
    }
  }, [])

  // Reset per-project state when the active project changes.
  useEffect(() => {
    fileRequestRef.current += 1
    setMode('editor')
    setTree(null)
    setTreeError(null)
    setTreeLoading(false)
    setTreeTick(0)
    setExpanded(new Set())
    setSelectedPath(null)
    setLoadedFile(null)
    setEditorValue('')
    setEditorRevision((revision) => revision + 1)
    setFileLoading(false)
    setFileError(null)
    setSaving(false)
    setSaveError(null)
    setSaveNotice(null)
  }, [project?.id])

  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false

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
        if (cancelled) return
        if (!result.ok) {
          setTreeError(result.error)
          return
        }
        setTree(result.value)
        const directories = collectDirectories(result.value.nodes)
        setExpanded((previous) => {
          if (previous.size === 0) {
            return directories
          }
          return new Set([...previous].filter((path) => directories.has(path)))
        })
      } catch (caught) {
        if (!cancelled) {
          setTreeError(caught instanceof Error ? caught.message : 'Could not load files.')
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

  const language = useMemo(
    () => languageForPath(loadedFile?.path ?? selectedPath ?? ''),
    [loadedFile?.path, selectedPath]
  )

  function handleToggleDirectory(path: string): void {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  async function loadFile(filePath: string): Promise<void> {
    if (!projectId) return
    const requestId = fileRequestRef.current + 1
    fileRequestRef.current = requestId
    setSelectedPath(filePath)
    setFileLoading(true)
    setFileError(null)
    setSaveError(null)
    setSaveNotice(null)
    setLoadedFile(null)
    setEditorValue('')

    try {
      const result = await window.placewright.files.read(projectId, filePath)
      if (requestId !== fileRequestRef.current) return
      if (!result.ok) {
        setFileError(result.error)
        return
      }
      setLoadedFile(result.value)
      setEditorValue(result.value.content)
      setEditorRevision((revision) => revision + 1)
    } catch (caught) {
      if (requestId === fileRequestRef.current) {
        setFileError(caught instanceof Error ? caught.message : 'Could not open file.')
      }
    } finally {
      if (requestId === fileRequestRef.current) {
        setFileLoading(false)
      }
    }
  }

  async function handleOpenFile(filePath: string): Promise<void> {
    if (mode === 'editor' && selectedPath === filePath && loadedFile && !fileError) {
      return
    }
    if (dirty && loadedFile) {
      if (
        !window.confirm(
          `Discard unsaved changes to "${loadedFile.path}" and open "${filePath}"?`
        )
      ) {
        return
      }
    }
    setMode('editor')
    await loadFile(filePath)
  }

  async function handleShowEditor(): Promise<void> {
    if (mode === 'editor') {
      return
    }
    setMode('editor')
    if (!selectedPath) {
      return
    }
    if (dirty && loadedFile) {
      if (
        !window.confirm(
          `Reload "${loadedFile.path}" from disk and discard your unsaved editor changes?`
        )
      ) {
        return
      }
    }
    await loadFile(selectedPath)
  }

  async function handleReload(): Promise<void> {
    if (!selectedPath || fileLoading || saving) {
      return
    }
    if (dirty && loadedFile) {
      if (!window.confirm(`Discard unsaved changes to "${loadedFile.path}" and reload?`)) {
        return
      }
    }
    await loadFile(selectedPath)
  }

  function handleDiscard(): void {
    if (!loadedFile || !dirty || saving) {
      return
    }
    if (!window.confirm(`Discard unsaved changes to "${loadedFile.path}"?`)) {
      return
    }
    setEditorValue(loadedFile.content)
    setEditorRevision((revision) => revision + 1)
    setSaveNotice(null)
    setSaveError(null)
  }

  async function handleSave(): Promise<void> {
    if (!projectId || !loadedFile || saving || fileLoading || !dirty) {
      return
    }
    setSaving(true)
    setSaveError(null)
    setSaveNotice(null)
    try {
      const result = await window.placewright.files.write(
        projectId,
        loadedFile.path,
        editorValue
      )
      if (!result.ok) {
        setSaveError(result.error)
        return
      }
      setLoadedFile({
        ...loadedFile,
        content: editorValue,
        size: result.value.size,
        modifiedAt: result.value.modifiedAt
      })
      setSaveNotice(`Saved ${new Date(result.value.modifiedAt).toLocaleTimeString()}`)
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : 'Could not save file.')
    } finally {
      setSaving(false)
    }
  }

  const explorer =
    project && projectExists ? (
      <aside className="code-explorer card" aria-label="Project files">
        <div className="code-explorer__head">
          <div className="code-explorer__titles">
            <span className="code-explorer__eyebrow">Explorer</span>
            <strong title={project.path}>{project.name}</strong>
          </div>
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
        </div>
        <div className="code-explorer__body">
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
            <div role="tree" aria-label="Files">
              {tree.nodes.map((node) => (
                <FileTreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  expanded={expanded}
                  onToggle={handleToggleDirectory}
                  selectedPath={selectedPath}
                  dirty={dirty}
                  onOpen={(path) => void handleOpenFile(path)}
                />
              ))}
            </div>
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
                  onClick={() => void handleShowEditor()}
                >
                  <Icon name="code" size={15} />
                  Editor
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'review'}
                  className={`code-tab ${mode === 'review' ? 'is-active' : ''}`}
                  onClick={() => setMode('review')}
                >
                  <Icon name="columns" size={15} />
                  Review
                </button>
              </div>

              {mode === 'editor' && loadedFile ? (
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
                      onClick={handleDiscard}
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

            {mode === 'editor' ? (
              <div className="editor-pane">
                {selectedPath ? (
                  <div className="editor-filebar">
                    <Icon name="file" size={14} />
                    <code title={selectedPath}>{selectedPath}</code>
                    {loadedFile ? (
                      <span className="language-badge">{language.label}</span>
                    ) : null}
                    {fileLoading ? <span className="save-note">Loading…</span> : null}
                  </div>
                ) : null}

                {saveError ? (
                  <div className="notice notice--danger editor-notice" role="alert">
                    <Icon name="alert" size={15} />
                    <span>{saveError}</span>
                  </div>
                ) : null}

                <div className="editor-body">
                  {!selectedPath ? (
                    <div className="editor-placeholder">
                      <Icon name="file" size={26} />
                      <h3>Select a file to start editing</h3>
                      <p>
                        Choose a file from the explorer. Luau and Lua files open with syntax
                        highlighting and can be saved back to the project with{' '}
                        <kbd>Ctrl</kbd>+<kbd>S</kbd>.
                      </p>
                    </div>
                  ) : fileLoading ? (
                    <div className="editor-placeholder" role="status">
                      <span className="spinner" aria-hidden="true" />
                      <p>Opening {selectedPath}…</p>
                    </div>
                  ) : fileError ? (
                    <div className="editor-placeholder">
                      <div className="notice notice--danger" role="alert">
                        <Icon name="alert" size={16} />
                        <span>{fileError}</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn--secondary btn--small"
                        onClick={() => void loadFile(selectedPath)}
                      >
                        Retry
                      </button>
                    </div>
                  ) : loadedFile ? (
                    <MonacoCodeEditor
                      key={`${loadedFile.path}:${editorRevision}`}
                      filePath={loadedFile.path}
                      defaultValue={editorValue}
                      languageId={language.id}
                      onChange={(value) => {
                        setEditorValue(value)
                        if (saveError) setSaveError(null)
                      }}
                      onSave={() => void handleSave()}
                    />
                  ) : (
                    <div className="editor-placeholder">
                      <Icon name="file" size={26} />
                      <p>Select a file to start editing.</p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <ReviewPanel project={project} onGoChat={onGoChat} />
            )}
          </section>
        </div>
      )}
    </div>
  )
}
