import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileNode, GitFileEntry, Project } from '@shared/contracts'
import type { CodeWorkspaceController } from '../hooks/useCodeWorkspace'
import {
  buildExplorerGitDecorations,
  joinProjectAbsolutePath,
  type ExplorerGitDecoration
} from '../lib/explorerGitStatus'
import { copyTextToClipboard } from '../lib/streamText'
import { pushToast } from '../lib/toast'
import { FileTypeIcon, FolderTypeIcon } from './FileTypeIcon'
import { Icon } from './Icon'
import '../styles/code-enhancements.css'

function getParentDirectory(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(0, idx) : ''
}

function getFileBaseName(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

interface ContextMenuState {
  x: number
  y: number
  node: FileNode | null
}

interface FileTreeRowProps {
  node: FileNode
  depth: number
  expanded: ReadonlySet<string>
  selectedPath: string | null
  contextTargetPath: string | null
  dirtyPaths: ReadonlySet<string>
  gitDecorations: ReadonlyMap<string, ExplorerGitDecoration>
  disabled: boolean
  onToggle: (node: FileNode, recursive?: boolean) => void
  onOpen: (path: string) => void
  onRename: (node: FileNode) => void
  onDelete: (node: FileNode) => void
  onCopyPath: (node: FileNode) => void
  onCopyRelativePath: (node: FileNode) => void
  onContextMenu: (event: React.MouseEvent, node: FileNode) => void
}

const FileTreeRow = memo(function FileTreeRow({
  node,
  depth,
  expanded,
  selectedPath,
  contextTargetPath,
  dirtyPaths,
  gitDecorations,
  disabled,
  onToggle,
  onOpen,
  onRename,
  onDelete,
  onCopyPath,
  onCopyRelativePath,
  onContextMenu
}: FileTreeRowProps): React.JSX.Element {
  const paddingLeft = `${8 + depth * 14}px`
  const decoration = gitDecorations.get(node.path)
  const isContextTarget = contextTargetPath === node.path
  const gitClass = decoration ? `file-row--git-${decoration.kind}` : ''

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    if (event.key === 'F2') {
      event.preventDefault()
      event.stopPropagation()
      onRename(node)
    } else if (event.key === 'Delete') {
      event.preventDefault()
      event.stopPropagation()
      onDelete(node)
    } else if (event.altKey && event.shiftKey && event.code === 'KeyC') {
      event.preventDefault()
      event.stopPropagation()
      if (event.ctrlKey || event.metaKey) {
        onCopyRelativePath(node)
      } else {
        onCopyPath(node)
      }
    }
  }

  if (node.kind === 'directory') {
    const isExpanded = expanded.has(node.path)
    return (
      <div className="file-tree-node" role="treeitem" aria-expanded={isExpanded}>
        <div
          className={`file-row-wrap ${isContextTarget ? 'is-context-target' : ''}`}
          onContextMenu={(event) => onContextMenu(event, node)}
        >
          <button
            type="button"
            className={`file-row file-row--dir ${gitClass}`}
            style={{ paddingLeft }}
            onClick={(event) => onToggle(node, event.shiftKey)}
            onKeyDown={handleKeyDown}
            title={node.path}
            disabled={disabled}
          >
            <span
              className="file-row__chevron"
              title="Click to toggle · Shift+Click to expand/collapse all"
            >
              <Icon name={isExpanded ? 'chevronDown' : 'chevronRight'} size={13} />
            </span>
            <FolderTypeIcon path={node.path} open={isExpanded} size={14} />
            <span className="file-row__name">{node.name}</span>
            {decoration ? (
              <span
                className={`file-row__git-badge file-row__git-badge--${decoration.kind}`}
                data-git-status={decoration.kind}
                aria-label={decoration.kind}
              >
                {decoration.code}
              </span>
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
        {isExpanded && node.children && node.children.length > 0 ? (
          <div role="group">
            {node.children.map((child) => (
              <FileTreeRow
                key={child.path}
                node={child}
                depth={depth + 1}
                expanded={expanded}
                selectedPath={selectedPath}
                contextTargetPath={contextTargetPath}
                dirtyPaths={dirtyPaths}
                gitDecorations={gitDecorations}
                disabled={disabled}
                onToggle={onToggle}
                onOpen={onOpen}
                onRename={onRename}
                onDelete={onDelete}
                onCopyPath={onCopyPath}
                onCopyRelativePath={onCopyRelativePath}
                onContextMenu={onContextMenu}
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
      <div
        className={`file-row-wrap ${isContextTarget ? 'is-context-target' : ''}`}
        onContextMenu={(event) => onContextMenu(event, node)}
      >
        <button
          type="button"
          className={`file-row file-row--file ${isSelected ? 'is-selected' : ''} ${gitClass}`}
          style={{ paddingLeft }}
          onClick={() => onOpen(node.path)}
          onKeyDown={handleKeyDown}
          title={node.path}
          disabled={disabled}
        >
          <span className="file-row__spacer" />
          <FileTypeIcon path={node.path} size={14} />
          <span className="file-row__name">{node.name}</span>
          {isDirty ? (
            <span
              className="file-row__dirty"
              title="Unsaved changes"
              aria-label="Unsaved changes"
            />
          ) : null}
          {decoration ? (
            <span
              className={`file-row__git-badge file-row__git-badge--${decoration.kind}`}
              data-git-status={decoration.kind}
              aria-label={decoration.kind}
            >
              {decoration.code}
            </span>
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

interface CodeExplorerPaneProps {
  project: Project
  code: CodeWorkspaceController
  gitFiles?: readonly GitFileEntry[]
}

export function CodeExplorerPane({
  project,
  code,
  gitFiles
}: CodeExplorerPaneProps): React.JSX.Element {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const gitDecorations = useMemo(() => buildExplorerGitDecorations(gitFiles), [gitFiles])

  const closeMenu = useCallback(() => {
    setContextMenu(null)
  }, [])

  useEffect(() => {
    if (!contextMenu) {
      return undefined
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (
        menuRef.current &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        closeMenu()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu()
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', closeMenu)
    window.addEventListener('blur', closeMenu)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
    }
  }, [contextMenu, closeMenu])

  const openContextMenu = useCallback(
    (event: React.MouseEvent, node: FileNode | null): void => {
      event.preventDefault()
      event.stopPropagation()
      const menuWidth = 220
      const menuHeight = node ? 250 : 88
      const maxX = Math.max(8, window.innerWidth - menuWidth - 8)
      const maxY = Math.max(8, window.innerHeight - menuHeight - 8)
      setContextMenu({
        x: Math.min(Math.max(8, event.clientX), maxX),
        y: Math.min(Math.max(8, event.clientY), maxY),
        node
      })
    },
    []
  )

  const handleCopyItem = useCallback(
    async (node: FileNode): Promise<void> => {
      if (node.kind === 'file') {
        try {
          const result = await window.roblue.files.read(project.id, node.path)
          if (result.ok) {
            const ok = await copyTextToClipboard(result.value.content)
            if (ok) {
              pushToast({ tone: 'info', message: `Copied ${node.name}` })
            }
            return
          }
        } catch {
          // Fall back to copying filename when binary or unreadable.
        }
      }
      const ok = await copyTextToClipboard(node.name)
      if (ok) {
        pushToast({ tone: 'info', message: `Copied "${node.name}"` })
      }
    },
    [project.id]
  )

  const handleCopyPath = useCallback(
    (node: FileNode): void => {
      const absPath = joinProjectAbsolutePath(project.path, node.path)
      void copyTextToClipboard(absPath).then((ok) => {
        if (ok) {
          pushToast({ tone: 'info', message: 'Copied path' })
        }
      })
    },
    [project.path]
  )

  const handleCopyRelativePath = useCallback((node: FileNode): void => {
    void copyTextToClipboard(node.path).then((ok) => {
      if (ok) {
        pushToast({ tone: 'info', message: 'Copied relative path' })
      }
    })
  }, [])

  const contextNode = contextMenu?.node ?? null
  const createTargetDir = contextNode
    ? contextNode.kind === 'directory'
      ? contextNode.path
      : getParentDirectory(contextNode.path)
    : ''
  const hasActiveQuery = code.searchOpen && code.searchQuery.trim().length > 0
  const hasFilterGlobs = Boolean(code.searchInclude.trim() || code.searchExclude.trim())
  const textMatches = code.searchResults?.matches ?? []
  const fileMatches = code.searchFileMatches

  return (
    <div className="code-explorer code-explorer--pane" aria-label="Project files">
      <div className="code-explorer__header">
        <span className="code-explorer__project-name" title={project.path}>
          {project.name}
        </span>
        <div className="code-explorer__header-actions">
          <button
            type="button"
            className={`icon-btn code-explorer__header-btn ${code.searchOpen ? 'is-active' : ''}`}
            data-testid="explorer-search-toggle"
            aria-label="Search"
            aria-pressed={code.searchOpen}
            title="Search files and text (Ctrl+Shift+F)"
            onClick={code.toggleSearch}
          >
            <Icon name="search" size={14} />
          </button>
          <button
            type="button"
            className="icon-btn code-explorer__header-btn"
            aria-label="Refresh files"
            title={`Refresh files in ${project.name}`}
            onClick={code.triggerTreeRefresh}
            disabled={code.treeLoading}
          >
            <Icon name="refresh" size={13} />
          </button>
        </div>
      </div>

      {code.searchOpen ? (
        <div className="explorer-search" data-testid="workspace-search">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              code.submitSearchNow()
            }}
          >
            <div className="explorer-search__box">
              <Icon name="search" size={13} />
              <input
                ref={code.searchInputRef}
                type="text"
                className="explorer-search__input"
                aria-label="Search workspace"
                placeholder="Search"
                value={code.searchQuery}
                onChange={(event) => code.setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    if (code.searchQuery) {
                      code.setSearchQuery('')
                    } else {
                      code.closeSearch()
                    }
                  }
                }}
                spellCheck={false}
                autoComplete="off"
              />
              {code.searchQuery ? (
                <button
                  type="button"
                  className="code-explorer__filter-clear"
                  aria-label="Clear search"
                  title="Clear search"
                  onClick={() => code.setSearchQuery('')}
                >
                  <Icon name="close" size={11} />
                </button>
              ) : null}
              <div className="explorer-search__opts">
                <button
                  type="button"
                  className={`explorer-search__opt ${code.searchCaseSensitive ? 'is-active' : ''}`}
                  data-testid="search-opt-case"
                  aria-label="Match case"
                  aria-pressed={code.searchCaseSensitive}
                  title="Match case"
                  onClick={() => code.setSearchCaseSensitive((prev) => !prev)}
                >
                  Aa
                </button>
                <button
                  type="button"
                  className={`explorer-search__opt ${code.searchWholeWord ? 'is-active' : ''}`}
                  data-testid="search-opt-whole-word"
                  aria-label="Match whole word"
                  aria-pressed={code.searchWholeWord}
                  title="Match whole word"
                  onClick={() => code.setSearchWholeWord((prev) => !prev)}
                >
                  <span className="explorer-search__opt-word">ab</span>
                </button>
                <button
                  type="button"
                  className={`explorer-search__opt ${code.searchRegex ? 'is-active' : ''}`}
                  data-testid="search-opt-regex"
                  aria-label="Use regular expression"
                  aria-pressed={code.searchRegex}
                  title="Use regular expression"
                  onClick={() => code.setSearchRegex((prev) => !prev)}
                >
                  .*
                </button>
                <button
                  type="button"
                  className={`explorer-search__opt ${
                    code.searchFiltersOpen || hasFilterGlobs ? 'is-active' : ''
                  }`}
                  data-testid="search-opt-filters"
                  aria-label="Toggle search filters"
                  aria-pressed={code.searchFiltersOpen}
                  title="Files to include / exclude"
                  onClick={() => code.setSearchFiltersOpen((prev) => !prev)}
                >
                  <Icon name="filter" size={13} />
                </button>
              </div>
            </div>
          </form>

          {code.searchFiltersOpen ? (
            <div className="explorer-search__filters" data-testid="search-filters-panel">
              <p className="explorer-search__note">
                Filters and match options apply to Text results, not Files.
              </p>
              <label className="explorer-search__field">
                <span className="explorer-search__field-label">files to include</span>
                <input
                  type="text"
                  className="explorer-search__filter-input"
                  aria-label="Files to include"
                  placeholder="e.g. *.ts, src/**"
                  value={code.searchInclude}
                  onChange={(event) => code.setSearchInclude(event.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="explorer-search__field">
                <span className="explorer-search__field-label">files to exclude</span>
                <input
                  type="text"
                  className="explorer-search__filter-input"
                  aria-label="Files to exclude"
                  placeholder="e.g. *.min.js, dist/**"
                  value={code.searchExclude}
                  onChange={(event) => code.setSearchExclude(event.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className="code-explorer__body"
        onScroll={closeMenu}
        onContextMenu={(event) => openContextMenu(event, null)}
      >
        {hasActiveQuery ? (
          <div className="explorer-search__results">
            {fileMatches.length > 0 ? (
              <section className="explorer-search__section" aria-label="Matching files">
                <div className="explorer-search__section-head">
                  <span>Files</span>
                  <span>{fileMatches.length}</span>
                </div>
                {fileMatches.map((filePath) => {
                  const dir = getParentDirectory(filePath)
                  return (
                    <button
                      key={`file:${filePath}`}
                      type="button"
                      className="explorer-search__file-row"
                      title={filePath}
                      onClick={() => code.handleTreeOpen(filePath)}
                    >
                      <FileTypeIcon path={filePath} size={13} />
                      <span className="explorer-search__file-name">
                        {getFileBaseName(filePath)}
                      </span>
                      {dir ? <span className="explorer-search__file-dir">{dir}</span> : null}
                    </button>
                  )
                })}
              </section>
            ) : null}

            <section className="explorer-search__section" aria-label="Text matches">
              {code.searchError ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={14} />
                  <span>{code.searchError}</span>
                </div>
              ) : code.searchLoading && !code.searchResults ? (
                <div className="code-explorer__status" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <span>Searching…</span>
                </div>
              ) : textMatches.length > 0 ? (
                <>
                  <div className="explorer-search__section-head">
                    <span>Text</span>
                    <span>
                      {textMatches.length}
                      {code.searchResults?.truncated ? '+' : ''}
                    </span>
                  </div>
                  <div className="workspace-search__results">
                    {textMatches.map((match, index) => (
                      <button
                        key={`${match.path}:${match.line}:${match.column}:${index}`}
                        type="button"
                        className="search-result"
                        title={`${match.path}:${match.line}:${match.column}`}
                        onClick={() => code.handleOpenSearchMatch(match)}
                      >
                        <span className="search-result__loc">
                          <FileTypeIcon path={match.path} size={12} />
                          <code>{match.path}</code>
                          <span>:{match.line}</span>
                        </span>
                        <code className="search-result__preview">{match.preview || ' '}</code>
                      </button>
                    ))}
                  </div>
                </>
              ) : !code.searchLoading && fileMatches.length === 0 ? (
                <p className="code-explorer__hint">
                  No matches for “{code.searchQuery.trim()}”.
                </p>
              ) : null}
            </section>
          </div>
        ) : (
          <>
            {code.crudForm ? (
              <form className="explorer-crud" onSubmit={(event) => void code.submitCrud(event)}>
                <label className="explorer-crud__label" htmlFor="explorer-crud-input">
                  {code.crudForm.kind === 'createFile'
                    ? 'New file path'
                    : code.crudForm.kind === 'createFolder'
                      ? 'New folder path'
                      : 'Rename to'}
                </label>
                <div className="explorer-crud__row">
                  <input
                    id="explorer-crud-input"
                    ref={code.crudInputRef}
                    className="explorer-crud__input"
                    value={code.crudForm.value}
                    onChange={(event) =>
                      code.setCrudForm((previous) =>
                        previous ? { ...previous, value: event.target.value } : previous
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        code.cancelCrud()
                      }
                    }}
                    placeholder={
                      code.crudForm.kind === 'createFile'
                        ? 'src/new-file.luau'
                        : code.crudForm.kind === 'createFolder'
                          ? 'src/new-folder'
                          : 'new/path'
                    }
                    disabled={code.crudBusy}
                    autoFocus
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="btn btn--primary btn--small"
                    disabled={code.crudBusy || !code.crudForm.value.trim()}
                  >
                    {code.crudBusy
                      ? 'Working…'
                      : code.crudForm.kind === 'rename'
                        ? 'Rename'
                        : 'Create'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={code.cancelCrud}
                    disabled={code.crudBusy}
                  >
                    Cancel
                  </button>
                </div>
                {code.crudError ? (
                  <p className="explorer-crud__error" role="alert">
                    {code.crudError}
                  </p>
                ) : null}
              </form>
            ) : null}

            {code.treeError && code.tree ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{code.treeError}</span>
              </div>
            ) : null}

            {code.treeLoading && !code.tree ? (
              <div className="code-explorer__status" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Loading files…</span>
              </div>
            ) : code.treeError && !code.tree ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{code.treeError}</span>
              </div>
            ) : code.tree && code.tree.nodes.length === 0 ? (
              <p className="code-explorer__hint">Empty folder. Right-click to create files.</p>
            ) : code.tree ? (
              <div role="tree" aria-label="Files">
                {code.visibleNodes.map((node) => (
                  <FileTreeRow
                    key={node.path}
                    node={node}
                    depth={0}
                    expanded={code.effectiveExpanded}
                    selectedPath={code.activePath}
                    contextTargetPath={contextNode?.path ?? null}
                    dirtyPaths={code.dirtyPaths}
                    gitDecorations={gitDecorations}
                    disabled={code.saving}
                    onToggle={code.handleTreeToggle}
                    onOpen={code.handleTreeOpen}
                    onRename={code.handleTreeRename}
                    onDelete={code.handleTreeDelete}
                    onCopyPath={handleCopyPath}
                    onCopyRelativePath={handleCopyRelativePath}
                    onContextMenu={openContextMenu}
                  />
                ))}
              </div>
            ) : (
              <p className="code-explorer__hint">No files loaded.</p>
            )}
            {code.tree?.truncated ? (
              <p className="code-explorer__hint">Some entries omitted (large project).</p>
            ) : null}
          </>
        )}
      </div>

      {contextMenu ? (
        <div
          ref={menuRef}
          className="explorer-context-menu"
          role="menu"
          aria-label="Explorer actions"
          data-testid="explorer-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            className="explorer-context-menu__item"
            disabled={!code.tree || code.saving || code.crudBusy}
            onClick={() => {
              closeMenu()
              code.beginCreate('createFile', createTargetDir)
            }}
          >
            <Icon name="filePlus" size={14} />
            <span>New File</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="explorer-context-menu__item"
            disabled={!code.tree || code.saving || code.crudBusy}
            onClick={() => {
              closeMenu()
              code.beginCreate('createFolder', createTargetDir)
            }}
          >
            <Icon name="folderPlus" size={14} />
            <span>New Folder</span>
          </button>

          {contextNode ? (
            <>
              <div className="explorer-context-menu__sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="explorer-context-menu__item"
                onClick={() => {
                  const target = contextNode
                  closeMenu()
                  void handleCopyItem(target)
                }}
              >
                <Icon name="copy" size={14} />
                <span>Copy</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="explorer-context-menu__item"
                onClick={() => {
                  const target = contextNode
                  closeMenu()
                  handleCopyPath(target)
                }}
              >
                <Icon name="copy" size={14} />
                <span>Copy Path</span>
                <span className="explorer-context-menu__kbd">Alt+Shift+C</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="explorer-context-menu__item"
                onClick={() => {
                  const target = contextNode
                  closeMenu()
                  handleCopyRelativePath(target)
                }}
              >
                <Icon name="copy" size={14} />
                <span>Copy Relative Path</span>
                <span className="explorer-context-menu__kbd">Ctrl+Alt+Shift+C</span>
              </button>

              <div className="explorer-context-menu__sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="explorer-context-menu__item"
                disabled={code.saving}
                onClick={() => {
                  const target = contextNode
                  closeMenu()
                  code.handleTreeRename(target)
                }}
              >
                <Icon name="pencil" size={14} />
                <span>Rename</span>
                <span className="explorer-context-menu__kbd">F2</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="explorer-context-menu__item explorer-context-menu__item--danger"
                disabled={code.saving}
                onClick={() => {
                  const target = contextNode
                  closeMenu()
                  code.handleTreeDelete(target)
                }}
              >
                <Icon name="trash" size={14} />
                <span>Delete</span>
                <span className="explorer-context-menu__kbd">Delete</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
