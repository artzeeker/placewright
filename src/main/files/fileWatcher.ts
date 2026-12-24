import { watch, type FSWatcher } from 'node:fs'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { FileChangedEvent } from '@shared/contracts'
import type { Logger } from '../logging/logger'

const DEFAULT_DEBOUNCE_MS = 250

const EXCLUDED_WATCH_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'packages',
  'serverpackages',
  'devpackages',
  'build',
  '.rokit'
])

const TEMP_FILE_PATTERN = /^\.placewright-.*\.tmp$/i

export interface ProjectFileWatcherOptions {
  onChange: (event: FileChangedEvent) => void
  debounceMs?: number
  logger?: Pick<Logger, 'warn'>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeWatchPath(filename: string): string | null {
  const normalized = filename.replace(/\\/g, '/').replace(/^\.\/+/, '').trim()
  if (!normalized) {
    return null
  }
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length === 0) {
    return null
  }
  if (
    segments.some((segment) =>
      EXCLUDED_WATCH_DIRECTORIES.has(segment.toLowerCase())
    )
  ) {
    return null
  }
  if (TEMP_FILE_PATTERN.test(segments[segments.length - 1])) {
    return null
  }
  return segments.join('/')
}

export class ProjectFileWatcher {
  private watcher: FSWatcher | null = null
  private active: { projectId: string; root: string } | null = null
  private readonly pendingPaths = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private readonly debounceMs: number

  constructor(private readonly options: ProjectFileWatcherOptions) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  }

  get watchedProjectId(): string | null {
    return this.active?.projectId ?? null
  }

  async watchProject(projectId: string, projectPath: string): Promise<void> {
    this.unwatch()
    if (typeof projectId !== 'string' || projectId.trim() === '') {
      throw new Error('Project id is required.')
    }
    if (typeof projectPath !== 'string' || projectPath.trim() === '') {
      throw new Error('Project folder path is required.')
    }

    let root: string
    try {
      root = await realpath(path.resolve(projectPath))
    } catch {
      throw new Error(`Project folder not found: ${projectPath}`)
    }

    const active = { projectId, root }
    this.active = active

    const handleEvent = (_eventType: string, filename: string | Buffer | null): void => {
      if (this.active !== active) {
        return
      }
      const rawName =
        typeof filename === 'string'
          ? filename
          : Buffer.isBuffer(filename)
            ? filename.toString('utf8')
            : ''
      const relative = normalizeWatchPath(rawName)
      if (!relative) {
        return
      }
      this.pendingPaths.add(relative)
      this.scheduleFlush(active)
    }

    let watcher: FSWatcher
    try {
      watcher = watch(root, { recursive: true }, handleEvent)
    } catch (error) {
      this.options.logger?.warn(
        'Recursive file watching is unavailable; watching the project root only',
        { projectId, error: errorMessage(error) }
      )
      try {
        watcher = watch(root, {}, handleEvent)
      } catch (fallbackError) {
        this.options.logger?.warn('Could not watch project folder for changes', {
          projectId,
          error: errorMessage(fallbackError)
        })
        this.active = null
        return
      }
    }

    watcher.on('error', (error) => {
      this.options.logger?.warn('Project file watcher reported an error', {
        projectId,
        error: errorMessage(error)
      })
    })
    this.watcher = watcher
  }

  unwatch(): void {
    this.active = null
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pendingPaths.clear()
    if (this.watcher) {
      const watcher = this.watcher
      this.watcher = null
      try {
        watcher.close()
      } catch {
        // Ignore watcher teardown errors.
      }
    }
  }

  shutdown(): void {
    this.unwatch()
  }

  private scheduleFlush(active: { projectId: string; root: string }): void {
    if (this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.active !== active) {
        this.pendingPaths.clear()
        return
      }
      const paths = [...this.pendingPaths].sort()
      this.pendingPaths.clear()
      if (paths.length === 0) {
        return
      }
      try {
        this.options.onChange({ projectId: active.projectId, paths })
      } catch (error) {
        this.options.logger?.warn('Project file watcher change handler failed', {
          projectId: active.projectId,
          error: errorMessage(error)
        })
      }
    }, this.debounceMs)
    this.timer.unref?.()
  }
}
