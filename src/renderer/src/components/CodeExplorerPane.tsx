import { memo } from 'react'
import type { FileNode, Project } from '@shared/contracts'
import type { CodeWorkspaceController } from '../hooks/useCodeWorkspace'
import { Icon } from './Icon'
import '../styles/code-enhancements.css'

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
            <Icon name="folder" size={14} />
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
          <Icon name="file" size={14} />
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

interface CodeExplorerPaneProps {
  project: Project
  code: CodeWorkspaceController
}

export function CodeExplorerPane({
  project,
  code
}: CodeExplorerPaneProps): React.JSX.Element {
  return (
    <div className="code-explorer code-explorer--pane" aria-label="Project files">
      <div className="code-explorer__modes" role="group" aria-label="Explorer mode">
        <button
          type="button"
          className={`code-explorer__mode ${code.explorerMode === 'files' ? 'is-active' : ''}`}
          aria-pressed={code.explorerMode === 'files'}
          onClick={() => code.setExplorerMode('files')}
        >
          <Icon name="folder" size={13} />
          Files
        </button>
        <button
          type="button"
          className={`code-explorer__mode ${code.explorerMode === 'search' ? 'is-active' : ''}`}
          aria-pressed={code.explorerMode === 'search'}
          title="Workspace search (Ctrl+Shift+F)"
          onClick={code.focusSearch}
        >
          <Icon name="search" size={13} />
          Search
        </button>
      </div>

      {code.explorerMode === 'files' ? (
        <>
          <div className="code-explorer__filter">
            <Icon name="search" size={13} />
            <input
              type="search"
              className="code-explorer__filter-input"
              aria-label="Filter files"
              placeholder="Filter files…"
              value={code.filterText}
              onChange={(event) => code.setFilterText(event.target.value)}
              spellCheck={false}
            />
            {code.filterText ? (
              <button
                type="button"
                className="code-explorer__filter-clear"
                aria-label="Clear filter"
                title="Clear filter"
                onClick={() => code.setFilterText('')}
              >
                <Icon name="close" size={11} />
              </button>
            ) : null}
          </div>

          <div className="code-explorer__toolbar">
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => code.beginCreate('createFile')}
              disabled={!code.tree || code.saving || code.crudBusy}
            >
              <Icon name="plus" size={12} />
              New file
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => code.beginCreate('createFolder')}
              disabled={!code.tree || code.saving || code.crudBusy}
            >
              <Icon name="folderPlus" size={12} />
              New folder
            </button>
            <div className="code-explorer__toolbar-spacer" />
            <button
              type="button"
              className="icon-btn code-explorer__icon-sm"
              aria-label="Quick open"
              title="Quick open (Ctrl+P)"
              onClick={code.openQuickOpenDialog}
            >
              <Icon name="file" size={13} />
            </button>
            <button
              type="button"
              className="icon-btn code-explorer__icon-sm"
              aria-label="Refresh files"
              title={`Refresh files in ${project.name}`}
              onClick={code.triggerTreeRefresh}
              disabled={code.treeLoading}
            >
              <Icon name="refresh" size={13} />
            </button>
            <button
              type="button"
              className="icon-btn code-explorer__icon-sm"
              aria-label="Collapse all"
              title="Collapse all folders"
              onClick={code.handleCollapseAll}
              disabled={!code.tree || code.tree.nodes.length === 0}
            >
              <Icon name="chevronRight" size={13} />
            </button>
            <button
              type="button"
              className="icon-btn code-explorer__icon-sm"
              aria-label="Expand top"
              title="Expand top-level folders"
              onClick={code.handleExpandTop}
              disabled={!code.tree || code.tree.nodes.length === 0}
            >
              <Icon name="chevronDown" size={13} />
            </button>
          </div>

          <div className="code-explorer__body">
            {code.explorerError ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{code.explorerError}</span>
                <button
                  type="button"
                  className="global-error__close"
                  aria-label="Dismiss explorer error"
                  onClick={() => code.setExplorerError(null)}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            ) : null}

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
              <p className="code-explorer__hint">Empty folder.</p>
            ) : code.tree ? (
              code.visibleNodes.length === 0 && code.isFiltering ? (
                <p className="code-explorer__hint">No match for “{code.filterText.trim()}”.</p>
              ) : (
                <div role="tree" aria-label="Files">
                  {code.visibleNodes.map((node) => (
                    <FileTreeRow
                      key={node.path}
                      node={node}
                      depth={0}
                      expanded={code.effectiveExpanded}
                      selectedPath={code.activePath}
                      dirtyPaths={code.dirtyPaths}
                      disabled={code.saving}
                      onToggle={code.handleTreeToggle}
                      onOpen={code.handleTreeOpen}
                      onRename={code.handleTreeRename}
                      onDelete={code.handleTreeDelete}
                    />
                  ))}
                </div>
              )
            ) : (
              <p className="code-explorer__hint">No files loaded.</p>
            )}
            {code.tree?.truncated ? (
              <p className="code-explorer__hint">Some entries omitted (large project).</p>
            ) : null}
          </div>
        </>
      ) : (
        <div className="workspace-search" data-testid="workspace-search">
          <form
            className="workspace-search__form"
            onSubmit={(event) => {
              event.preventDefault()
              code.submitSearchNow()
            }}
          >
            <div className="workspace-search__field">
              <Icon name="search" size={13} />
              <input
                ref={code.searchInputRef}
                type="search"
                className="workspace-search__input"
                aria-label="Search workspace"
                placeholder="Search in files…"
                value={code.searchQuery}
                onChange={(event) => code.setSearchQuery(event.target.value)}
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
            </div>
            <div className="workspace-search__controls">
              <button
                type="button"
                className={`workspace-search__case ${code.searchCaseSensitive ? 'is-active' : ''}`}
                aria-pressed={code.searchCaseSensitive}
                title="Match case"
                onClick={() => code.setSearchCaseSensitive((previous) => !previous)}
              >
                Aa
              </button>
              <button
                type="submit"
                className="btn btn--secondary btn--small workspace-search__submit"
                disabled={!code.searchQuery.trim() || code.searchLoading}
                title="Run search now"
              >
                {code.searchLoading ? 'Searching…' : 'Find'}
              </button>
            </div>
          </form>
          <div className="workspace-search__body">
            {code.searchError ? (
              <div className="notice notice--danger" role="alert">
                <Icon name="alert" size={15} />
                <span>{code.searchError}</span>
              </div>
            ) : !code.searchQuery.trim() ? (
              <p className="code-explorer__hint">
                Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> anytime to search.
              </p>
            ) : code.searchLoading && !code.searchResults ? (
              <div className="code-explorer__status" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Searching…</span>
              </div>
            ) : code.searchResults ? (
              code.searchResults.matches.length === 0 ? (
                <p className="code-explorer__hint">No matches for “{code.searchResults.query}”.</p>
              ) : (
                <>
                  <p className="workspace-search__summary">
                    {code.searchResults.matches.length} match
                    {code.searchResults.matches.length === 1 ? '' : 'es'}
                    {code.searchResults.truncated ? ' · truncated' : ''}
                  </p>
                  <div className="workspace-search__results">
                    {code.searchResults.matches.map((match, index) => (
                      <button
                        key={`${match.path}:${match.line}:${match.column}:${index}`}
                        type="button"
                        className="search-result"
                        title={`${match.path}:${match.line}:${match.column}`}
                        onClick={() => code.handleOpenSearchMatch(match)}
                      >
                        <span className="search-result__loc">
                          <code>{match.path}</code>
                          <span>:{match.line}</span>
                        </span>
                        <code className="search-result__preview">{match.preview || ' '}</code>
                      </button>
                    ))}
                  </div>
                </>
              )
            ) : code.searchLoading ? (
              <div className="code-explorer__status" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Searching…</span>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
