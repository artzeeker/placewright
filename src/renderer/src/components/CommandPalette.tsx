import { useEffect, useRef, useState } from 'react'
import type { Project, StudioCockpitStatus } from '@shared/contracts'
import { Icon, type IconName } from './Icon'
import type { AppView } from './TopTabBar'
import {
  getStudioCache,
  patchStudioCache,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
import { isFeatureEnabled, useProjectEnvironment } from '../lib/environment'

interface CommandPaletteProps {
  activeProject: Project | null
  projects: Project[]
  onClose: () => void
  onNavigate: (view: AppView) => void
  onNewProject: () => void
  onAddProject: () => void
  onToggleChatPane: () => void
  onToggleRightPane: () => void
  onRefreshStudio: () => void
  onSelectProject: (project: Project) => void
  onOpenStudio?: () => void
  onOpenThumbnailTester?: () => void
  onOpenPromoStudio?: () => void
  onOpenMarket?: () => void
  onOpenCompanion?: () => void
  onOpenMcp?: () => void
  onOpenDiff?: () => void
  onOpenEditor?: () => void
}

interface PaletteCommand {
  id: string
  group: string
  title: string
  keywords: string
  icon: IconName
  hint?: string
  run: () => void
}

function mergeStudioStatus(projectId: string, status: StudioCockpitStatus): void {
  const current = getStudioCache(projectId)
  const selectedStudioId =
    current.selectedStudioId &&
    status.studios.some((studio) => studio.id === current.selectedStudioId)
      ? current.selectedStudioId
      : (status.studios[0]?.id ?? null)
  patchStudioCache(projectId, { status, selectedStudioId })
}

export function CommandPalette({
  activeProject,
  projects,
  onClose,
  onNavigate,
  onNewProject,
  onAddProject,
  onToggleChatPane,
  onToggleRightPane,
  onRefreshStudio,
  onSelectProject,
  onOpenStudio,
  onOpenThumbnailTester,
  onOpenPromoStudio,
  onOpenMarket,
  onOpenCompanion,
  onOpenMcp,
  onOpenDiff,
  onOpenEditor
}: CommandPaletteProps): React.JSX.Element {
  const activeProjectId = activeProject?.id ?? ''
  const environment = useProjectEnvironment(activeProjectId)
  const environmentStatus =
    environment.projectId === activeProjectId ? environment.status : null
  const rojoEnabled = isFeatureEnabled(environmentStatus, 'studio.rojo')
  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache | null
  }>(() => ({
    projectId: activeProjectId,
    cache: activeProjectId ? getStudioCache(activeProjectId) : null
  }))
  const cache =
    cacheState.projectId === activeProjectId
      ? cacheState.cache
      : activeProjectId
        ? getStudioCache(activeProjectId)
        : null
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  // The Studio snapshot is shared with the top bar and Studio view; this
  // palette only listens while it is open and never polls on its own.
  useEffect(() => {
    if (!activeProjectId) {
      setCacheState({ projectId: '', cache: null })
      return
    }
    setCacheState({ projectId: activeProjectId, cache: getStudioCache(activeProjectId) })
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === activeProjectId) {
        setCacheState({
          projectId: activeProjectId,
          cache: getStudioCache(activeProjectId)
        })
      }
    })
  }, [activeProjectId])

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    inputRef.current?.focus()
    return () => {
      const previous = previousFocusRef.current
      if (!previous || !document.contains(previous)) {
        return
      }
      const active = document.activeElement
      const anotherSurfaceHasFocus =
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== previous &&
        (active.closest('[role="dialog"], [role="alertdialog"]') !== null ||
          active.matches('input, textarea, select, [contenteditable="true"]') ||
          active.closest('.monaco-editor') !== null)
      if (!anotherSurfaceHasFocus) {
        previous.focus()
      }
    }
  }, [])

  const status = cache?.status ?? null
  const rojo = status?.rojo ?? null
  const rojoRunning = rojo?.state === 'running' || rojo?.state === 'starting'
  const rojoActive = Boolean(activeProject && rojoRunning && rojo?.projectId === activeProject.id)

  async function runOpenStudio(): Promise<void> {
    if (!activeProject || !rojoEnabled) {
      return
    }
    const targetProjectId = activeProject.id
    try {
      const result = await window.roblue.scene.openInStudio(targetProjectId)
      if (!result.ok) {
        return
      }
      const studioRes = await window.roblue.studio.status(targetProjectId, true)
      if (studioRes.ok) {
        mergeStudioStatus(targetProjectId, studioRes.value)
      }
    } catch {
      // The Studio cockpit reports action failures.
    }
  }

  async function runRojoToggle(): Promise<void> {
    if (!activeProject) {
      return
    }
    const targetProjectId = activeProject.id
    try {
      const result = rojoActive
        ? await window.roblue.studio.rojoStop(targetProjectId)
        : await window.roblue.studio.rojoStart(targetProjectId)
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // The Studio cockpit reports action failures.
    }
  }

  const commands: PaletteCommand[] = [
    ...(activeProject
      ? [
          {
            id: 'nav-workspace',
            group: 'Navigate',
            title: 'Workspace (Chat, Code & Git)',
            keywords: 'workspace chat code git editor diff explorer',
            icon: 'code' as IconName,
            hint: 'Ctrl 1',
            run: () => onNavigate('workspace')
          },
          {
            id: 'nav-assets',
            group: 'Navigate',
            title: 'Assets (3D Forge)',
            keywords: 'assets 3d model procedural generate glb roblox mesh viewport lod budget upload',
            icon: 'cube' as IconName,
            hint: 'Ctrl 2',
            run: () => onNavigate('assets')
          }
        ]
      : []),
    {
      id: 'nav-settings',
      group: 'Navigate',
      title: 'Settings',
      keywords: 'settings preferences agent acp mcp updates configuration',
      icon: 'settings',
      hint: 'Ctrl ,',
      run: () => onNavigate('settings')
    },
    {
      id: 'nav-starter',
      group: 'Navigate',
      title: 'Projects (Starter)',
      keywords: 'projects starter home switch open folder',
      icon: 'folder',
      run: () => onNavigate('starter')
    },
    ...(onOpenMarket
      ? [
          {
            id: 'nav-market',
            group: 'Navigate',
            title: 'Market & Trend Explorer',
            keywords: 'market trends roblox charts genres ccu idea score',
            icon: 'globe' as IconName,
            run: onOpenMarket
          }
        ]
      : []),
    ...(onOpenCompanion
      ? [
          {
            id: 'nav-companion',
            group: 'Navigate',
            title: 'Phone Companion (LAN QR)',
            keywords: 'phone companion mobile lan wifi qr approve remote',
            icon: 'plug' as IconName,
            run: onOpenCompanion
          }
        ]
      : []),
    {
      id: 'workspace-new-project',
      group: 'Workspace',
      title: 'New project',
      keywords: 'new project scaffold create template',
      icon: 'plus',
      run: onNewProject
    },
    {
      id: 'workspace-add-folder',
      group: 'Workspace',
      title: 'Add existing folder',
      keywords: 'add existing folder register import project',
      icon: 'folderPlus',
      run: onAddProject
    },
    ...(activeProject
      ? [
          {
            id: 'workspace-toggle-chat',
            group: 'Workspace',
            title: 'Toggle Sessions pane',
            keywords: 'toggle chat sessions history sidebar pane left panel collapse expand',
            icon: 'panelLeft' as IconName,
            run: onToggleChatPane
          },
          {
            id: 'workspace-toggle-right',
            group: 'Workspace',
            title: 'Toggle Explorer / Git pane',
            keywords: 'toggle explorer git pane right panel collapse expand',
            icon: 'panelRight' as IconName,
            hint: 'Ctrl B',
            run: onToggleRightPane
          },
          ...(onOpenDiff
            ? [
                {
                  id: 'workspace-quick-diff',
                  group: 'Workspace',
                  title: 'Open Quick Diff',
                  keywords: 'diff changes review staged git unified split',
                  icon: 'columns' as IconName,
                  run: onOpenDiff
                }
              ]
            : []),
          ...(onOpenEditor
            ? [
                {
                  id: 'workspace-quick-editor',
                  group: 'Workspace',
                  title: 'Open Quick Editor',
                  keywords: 'editor code file edit monaco luau',
                  icon: 'code' as IconName,
                  run: onOpenEditor
                }
              ]
            : [])
        ]
      : []),
    ...(onOpenMcp
      ? [
          {
            id: 'nav-mcp',
            group: 'Workspace',
            title: 'MCP servers',
            keywords: 'mcp model context protocol servers tools roblox studio',
            icon: 'plug' as IconName,
            run: onOpenMcp
          }
        ]
      : []),
    {
      id: 'workspace-refresh-studio',
      group: 'Workspace',
      title: 'Refresh Studio status',
      keywords: 'refresh studio status reload cockpit roblox',
      icon: 'refresh',
      run: onRefreshStudio
    }
  ]

  for (const project of projects) {
    commands.push({
      id: `project-${project.id}`,
      group: 'Projects',
      title: `Switch to project: ${project.name}`,
      keywords: `project switch open ${project.name} ${project.path}`,
      icon: 'folder',
      hint: project.id === activeProjectId ? 'Active' : undefined,
      run: () => onSelectProject(project)
    })
  }

  if (activeProject && onOpenStudio) {
    commands.push({
      id: 'studio-cockpit',
      group: 'Studio',
      title: 'Studio & Rojo cockpit',
      keywords: 'studio roblox cockpit playtest rojo console place',
      icon: 'studio',
      run: onOpenStudio
    })
  }
  if (activeProject && onOpenThumbnailTester) {
    commands.push({
      id: 'studio-thumbnail-tester',
      group: 'Studio',
      title: 'Thumbnail Tester',
      keywords: 'thumbnail icon tester preview roblox ctr crop',
      icon: 'sparkles',
      run: onOpenThumbnailTester
    })
  }
  if (activeProject && onOpenPromoStudio) {
    commands.push({
      id: 'studio-promo-studio',
      group: 'Studio',
      title: 'Promo Studio',
      keywords: 'promo video clip trailer short tiktok youtube ffmpeg',
      icon: 'play',
      run: onOpenPromoStudio
    })
  }
  if (activeProject && (rojoActive || rojoEnabled)) {
    commands.push({
      id: 'studio-rojo',
      group: 'Studio',
      title: rojoActive ? 'Stop Rojo server' : 'Start Rojo server',
      keywords: 'studio rojo server terminal sync start stop',
      icon: 'terminal',
      run: () => void runRojoToggle()
    })
  }
  if (activeProject && rojoEnabled) {
    commands.push({
      id: 'studio-open-place',
      group: 'Studio',
      title: 'Open place in Roblox Studio',
      keywords: 'studio open place rbxlx launch roblox',
      icon: 'studio',
      run: () => void runOpenStudio()
    })
  }

  const normalizedQuery = query.trim().toLowerCase()
  const filteredCommands = normalizedQuery
    ? commands.filter((command) => {
        const haystack = `${command.title} ${command.group} ${command.keywords}`.toLowerCase()
        return normalizedQuery.split(/\s+/).every((token) => haystack.includes(token))
      })
    : commands
  const safeIndex =
    filteredCommands.length === 0 ? 0 : Math.min(selectedIndex, filteredCommands.length - 1)
  const selectedOptionId =
    filteredCommands.length > 0 ? `command-option-${safeIndex}` : null

  const groups: Array<{ name: string; items: PaletteCommand[] }> = []
  for (const command of filteredCommands) {
    const last = groups[groups.length - 1]
    if (last && last.name === command.group) {
      last.items.push(command)
    } else {
      groups.push({ name: command.group, items: [command] })
    }
  }

  useEffect(() => {
    if (!selectedOptionId) {
      return
    }
    const element = listRef.current?.querySelector<HTMLElement>(`#${selectedOptionId}`)
    element?.scrollIntoView({ block: 'nearest' })
  }, [selectedOptionId])

  function moveSelection(delta: number): void {
    if (filteredCommands.length === 0) {
      return
    }
    const next = (safeIndex + delta + filteredCommands.length) % filteredCommands.length
    setSelectedIndex(next)
  }

  function runCommand(command: PaletteCommand): void {
    onClose()
    command.run()
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSelection(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(-1)
      return
    }
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      const command = filteredCommands[safeIndex]
      if (command) {
        event.preventDefault()
        runCommand(command)
      }
    }
  }

  function handleQueryChange(nextQuery: string): void {
    setQuery(nextQuery)
    setSelectedIndex(0)
  }

  return (
    <div
      className="command-backdrop"
      data-testid="command-palette-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-testid="command-palette"
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette__head">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            className="command-palette__input"
            type="text"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            placeholder="Type a command or search…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={selectedOptionId ?? undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="command-palette__esc">Esc</kbd>
        </div>
        <div
          ref={listRef}
          id="command-palette-list"
          className="command-palette__list"
          role="listbox"
          aria-label="Commands"
        >
          {groups.map((group) => (
            <div
              key={group.name}
              className="command-palette__group"
              role="group"
              aria-label={group.name}
            >
              <div className="command-palette__group-label" aria-hidden="true">
                {group.name}
              </div>
              {group.items.map((command) => {
                const index = filteredCommands.indexOf(command)
                return (
                  <button
                    key={command.id}
                    type="button"
                    id={`command-option-${index}`}
                    className="command-palette__item"
                    role="option"
                    aria-selected={index === safeIndex}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => runCommand(command)}
                  >
                    <Icon name={command.icon} size={15} />
                    <span className="command-palette__title">{command.title}</span>
                    {command.hint ? (
                      <span className="command-palette__hint">{command.hint}</span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          ))}
          {filteredCommands.length === 0 ? (
            <div className="command-palette__empty">No matching commands</div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
