import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  Project,
  SceneOpenStudioResult,
  SceneSyncActionResult,
  SceneSyncStatus,
  SceneUpdatedEvent
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import { captureCommand } from '../process/command'
import type { ProjectService } from '../projects/projectService'
import { stripAnsi, type ToolchainService } from '../scaffold/toolchainService'
import type { SettingsService } from '../settings/settingsService'
import type { StudioService } from './studioService'

const STATE_FILE_NAME = '.placewright-scene-state.json'
const BUILD_TIMEOUT_MS = 120_000
const SYNCBACK_TIMEOUT_MS = 120_000
const WATCH_DEBOUNCE_MS = 800

interface PersistedSceneState {
  lastBuiltAt: string | null
  lastBuiltHash: string | null
  lastSyncedAt: string | null
  lastSyncSummary: string | null
}

export interface SceneSyncServiceOptions {
  projectService: ProjectService
  studioService: StudioService
  toolchainService: ToolchainService
  settingsService: SettingsService
  logger: Logger
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  openPath?: (targetPath: string) => Promise<string>
  spawnDetached?: (executable: string, args: string[]) => void
  emitUpdated?: (event: SceneUpdatedEvent) => void
  now?: () => Date
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function sanitizePlaceFileName(projectName: string): string {
  const cleaned = projectName
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\- ]+|[.\- ]+$/g, '')
  return cleaned.slice(0, 64) || 'game'
}

async function hashFileSha256(filePath: string): Promise<string | null> {
  if (!isFile(filePath)) {
    return null
  }
  try {
    const content = await readFile(filePath)
    return createHash('sha256').update(content).digest('hex')
  } catch {
    return null
  }
}

function findProjectFile(projectDir: string): string | null {
  let entries: string[] = []
  try {
    entries = readdirSync(projectDir)
  } catch {
    return null
  }
  const files = entries
    .filter(
      (name) =>
        name.toLowerCase().endsWith('.project.json') &&
        isFile(path.join(projectDir, name))
    )
    .sort((a, b) => a.localeCompare(b))
  if (files.includes('default.project.json')) {
    return 'default.project.json'
  }
  return files.length === 1 ? files[0] : null
}

function inspectSceneMapping(projectDir: string, projectFile: string | null): boolean {
  if (!projectFile) return false
  const fullPath = path.join(projectDir, projectFile)
  if (!isFile(fullPath)) return false
  try {
    const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as {
      tree?: Record<string, unknown>
      syncbackRules?: unknown
    }
    if (parsed.syncbackRules) {
      return true
    }
    const tree = parsed.tree
    if (!tree || typeof tree !== 'object') return false
    for (const service of ['Workspace', 'Lighting', 'StarterGui', 'SoundService']) {
      const node = tree[service]
      if (node && typeof node === 'object' && '$path' in node) {
        return true
      }
    }
    return false
  } catch {
    return false
  }
}

function parseSyncbackList(output: string): string[] {
  return stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

export class SceneSyncService {
  private readonly projectService: ProjectService
  private readonly studioService: StudioService
  private readonly toolchainService: ToolchainService
  private readonly settingsService: SettingsService
  private readonly logger: Logger
  private readonly env: NodeJS.ProcessEnv
  private readonly openPath?: (targetPath: string) => Promise<string>
  private readonly spawnDetached: (executable: string, args: string[]) => void
  private readonly emitUpdated?: (event: SceneUpdatedEvent) => void
  private readonly now: () => Date

  private watcher: FSWatcher | null = null
  private watchedProjectId: string | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private internalWriteProjects = new Set<string>()
  private lastErrors = new Map<string, string | null>()

  constructor(options: SceneSyncServiceOptions) {
    this.projectService = options.projectService
    this.studioService = options.studioService
    this.toolchainService = options.toolchainService
    this.settingsService = options.settingsService
    this.logger = options.logger
    this.env = options.env ?? process.env
    this.openPath = options.openPath
    this.spawnDetached =
      options.spawnDetached ??
      ((executable, args) => {
        const child = spawn(executable, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false
        })
        child.unref()
      })
    this.emitUpdated = options.emitUpdated
    this.now = options.now ?? (() => new Date())
  }

  private requireProject(projectId: string): Project {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  getPlaceFilePath(project: Project): string {
    return path.join(
      project.path,
      'build',
      `${sanitizePlaceFileName(project.name)}.rbxlx`
    )
  }

  private stateFilePath(project: Project): string {
    return path.join(project.path, 'build', STATE_FILE_NAME)
  }

  private async readState(project: Project): Promise<PersistedSceneState> {
    const filePath = this.stateFilePath(project)
    if (!isFile(filePath)) {
      return {
        lastBuiltAt: null,
        lastBuiltHash: null,
        lastSyncedAt: null,
        lastSyncSummary: null
      }
    }
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<PersistedSceneState>
      return {
        lastBuiltAt: typeof parsed.lastBuiltAt === 'string' ? parsed.lastBuiltAt : null,
        lastBuiltHash: typeof parsed.lastBuiltHash === 'string' ? parsed.lastBuiltHash : null,
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        lastSyncSummary: typeof parsed.lastSyncSummary === 'string' ? parsed.lastSyncSummary : null
      }
    } catch {
      return {
        lastBuiltAt: null,
        lastBuiltHash: null,
        lastSyncedAt: null,
        lastSyncSummary: null
      }
    }
  }

  private async writeState(project: Project, state: PersistedSceneState): Promise<void> {
    const buildDir = path.join(project.path, 'build')
    await mkdir(buildDir, { recursive: true })
    await writeFile(
      this.stateFilePath(project),
      `${JSON.stringify(state, null, 2)}\n`,
      'utf8'
    )
  }

  async getStatus(projectId: string): Promise<SceneSyncStatus> {
    const project = this.requireProject(projectId)
    const projectFile = findProjectFile(project.path)
    const hasSceneMapping = inspectSceneMapping(project.path, projectFile)
    const placeFilePath = this.getPlaceFilePath(project)
    const placeFileExists = isFile(placeFilePath)
    const state = await this.readState(project)
    const currentHash = placeFileExists ? await hashFileSha256(placeFilePath) : null
    const unsyncedStudioChanges = Boolean(
      placeFileExists &&
        currentHash &&
        state.lastBuiltHash &&
        currentHash !== state.lastBuiltHash
    )

    return {
      projectId: project.id,
      projectFile,
      placeFilePath,
      placeFileExists,
      hasSceneMapping,
      unsyncedStudioChanges,
      autoSyncOnSave: this.settingsService.getAutoSyncSceneOnSave(),
      lastBuiltAt: state.lastBuiltAt,
      lastSyncedAt: state.lastSyncedAt,
      lastSyncSummary: state.lastSyncSummary,
      lastError: this.lastErrors.get(project.id) ?? null
    }
  }

  async buildPlace(
    projectId: string,
    reason: 'built' | 'git-rebuilt' = 'built'
  ): Promise<SceneSyncStatus> {
    const project = this.requireProject(projectId)
    const projectFile = findProjectFile(project.path)
    if (!projectFile) {
      throw new Error('No Rojo project file (*.project.json) was found in this project.')
    }
    const rojoPath = this.toolchainService.findRojoExecutable(project.path)
    if (!rojoPath) {
      throw new Error('Rojo was not found. Install Rojo via Environment setup first.')
    }

    const placeFilePath = this.getPlaceFilePath(project)
    await mkdir(path.dirname(placeFilePath), { recursive: true })

    this.internalWriteProjects.add(project.id)
    try {
      const env = { ...this.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = await captureCommand(
        rojoPath,
        ['build', projectFile, '-o', placeFilePath],
        {
          cwd: project.path,
          env,
          timeoutMs: BUILD_TIMEOUT_MS
        }
      )
      if (result.error || result.code !== 0) {
        const msg =
          stripAnsi(result.stderr || result.stdout || result.error?.message || '').trim() ||
          `rojo build exited with code ${result.code}`
        this.lastErrors.set(project.id, msg)
        throw new Error(`Could not build Roblox place: ${msg}`)
      }
      const newHash = await hashFileSha256(placeFilePath)
      const previous = await this.readState(project)
      await this.writeState(project, {
        ...previous,
        lastBuiltAt: this.now().toISOString(),
        lastBuiltHash: newHash
      })
      this.lastErrors.set(project.id, null)
    } finally {
      this.internalWriteProjects.delete(project.id)
    }

    const status = await this.getStatus(project.id)
    this.watchProject(project.id)
    this.emitUpdated?.({ projectId: project.id, status, reason })
    this.logger.info('Built canonical place file', {
      projectId: project.id,
      placeFilePath,
      reason
    })
    return status
  }

  async openInStudio(projectId: string): Promise<SceneOpenStudioResult> {
    const project = this.requireProject(projectId)
    const status = await this.buildPlace(projectId, 'built')

    let rojoStarted = false
    try {
      await this.studioService.startRojo(projectId)
      rojoStarted = true
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      if (!/already/i.test(msg)) {
        this.logger.warn('Could not start Rojo while opening Studio', {
          projectId,
          error: msg
        })
      }
    }

    let studioLaunched = false
    let message = `Built ${path.basename(status.placeFilePath!)}.`
    const snapshot = await this.studioService.getInstallationSnapshot(false)
    if (snapshot.info.studioExecutable && status.placeFilePath) {
      try {
        this.spawnDetached(snapshot.info.studioExecutable, [status.placeFilePath])
        studioLaunched = true
        message = `Opened ${path.basename(status.placeFilePath)} in Roblox Studio${
          rojoStarted ? ' with Rojo serve running.' : '.'
        }`
      } catch (error) {
        message = `Built ${path.basename(status.placeFilePath)}, but could not launch Roblox Studio: ${
          error instanceof Error ? error.message : String(error)
        }`
      }
    } else if (this.openPath && status.placeFilePath) {
      const openErr = await this.openPath(status.placeFilePath)
      if (!openErr) {
        studioLaunched = true
        message = `Opened ${path.basename(status.placeFilePath)}.`
      } else {
        message = `Built ${path.basename(status.placeFilePath)}. Open it manually in Roblox Studio (${openErr}).`
      }
    } else {
      message = `Built ${path.basename(status.placeFilePath!)}. Roblox Studio was not found on this machine.`
    }

    this.watchProject(project.id)
    return {
      status,
      rojoStarted,
      studioLaunched,
      message
    }
  }

  async syncFromStudio(
    projectId: string,
    options: { dryRun?: boolean } = {}
  ): Promise<SceneSyncActionResult> {
    const project = this.requireProject(projectId)
    const projectFile = findProjectFile(project.path)
    if (!projectFile) {
      throw new Error('No Rojo project file (*.project.json) was found in this project.')
    }
    const placeFilePath = this.getPlaceFilePath(project)
    if (!isFile(placeFilePath)) {
      throw new Error(
        'No built place file found yet. Click Open in Studio or Rebuild Place first.'
      )
    }
    const rojoPath = this.toolchainService.findRojoExecutable(project.path)
    if (!rojoPath) {
      throw new Error('Rojo was not found. Install Rojo via Environment setup first.')
    }
    const dryRun = options.dryRun === true
    const args = [
      'syncback',
      '--non-interactive',
      '--list',
      '--color',
      'never',
      ...(dryRun ? ['--dry-run'] : []),
      '--input',
      placeFilePath,
      projectFile
    ]

    this.internalWriteProjects.add(project.id)
    let output = ''
    let changedFiles: string[] = []
    try {
      const env = { ...this.env }
      delete env.ELECTRON_RUN_AS_NODE
      const result = await captureCommand(rojoPath, args, {
        cwd: project.path,
        env,
        timeoutMs: SYNCBACK_TIMEOUT_MS,
        maxOutputChars: 2_000_000
      })
      if (result.error || result.code !== 0) {
        const msg =
          stripAnsi(result.stderr || result.stdout || result.error?.message || '').trim() ||
          `rojo syncback exited with code ${result.code}`
        this.lastErrors.set(project.id, msg)
        throw new Error(`Could not sync scene from Studio: ${msg}`)
      }
      changedFiles = parseSyncbackList(result.stdout)
      output = stripAnsi([result.stderr, result.stdout].filter(Boolean).join('\n')).trim()
      if (!dryRun) {
        const currentHash = await hashFileSha256(placeFilePath)
        const previous = await this.readState(project)
        await this.writeState(project, {
          ...previous,
          lastBuiltHash: currentHash,
          lastSyncedAt: this.now().toISOString(),
          lastSyncSummary:
            changedFiles.length > 0
              ? `Synced ${changedFiles.length} scene file(s)`
              : 'Scene already up to date'
        })
        this.lastErrors.set(project.id, null)
      }
    } finally {
      this.internalWriteProjects.delete(project.id)
    }

    const status = await this.getStatus(project.id)
    if (!dryRun) {
      this.emitUpdated?.({ projectId: project.id, status, reason: 'synced' })
      this.logger.info('Synced scene from Studio via rojo syncback', {
        projectId: project.id,
        changedCount: changedFiles.length
      })
    }
    return {
      status,
      changedFiles,
      dryRun,
      output
    }
  }

  async setAutoSync(enabled: boolean): Promise<boolean> {
    const saved = this.settingsService.setAutoSyncSceneOnSave(enabled)
    if (this.watchedProjectId) {
      try {
        const status = await this.getStatus(this.watchedProjectId)
        this.emitUpdated?.({
          projectId: this.watchedProjectId,
          status,
          reason: 'config'
        })
      } catch {
        // Ignore if project was removed.
      }
    }
    return saved
  }

  watchProject(projectId: string): void {
    const project = this.projectService.findById(projectId)
    if (!project || !project.exists) {
      this.unwatch()
      return
    }
    if (this.watchedProjectId === projectId && this.watcher) {
      return
    }
    this.unwatch()
    const buildDir = path.join(project.path, 'build')
    if (!existsSync(buildDir)) {
      this.watchedProjectId = projectId
      return
    }
    const targetFile = path.basename(this.getPlaceFilePath(project)).toLowerCase()
    try {
      this.watchedProjectId = projectId
      this.watcher = watch(buildDir, (_eventType, filename) => {
        if (!filename) return
        if (String(filename).toLowerCase() !== targetFile) return
        if (this.internalWriteProjects.has(projectId)) return
        if (this.watchTimer) {
          clearTimeout(this.watchTimer)
        }
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null
          void this.handlePlaceFileChanged(projectId)
        }, WATCH_DEBOUNCE_MS)
      })
    } catch {
      this.watcher = null
    }
  }

  private async handlePlaceFileChanged(projectId: string): Promise<void> {
    if (this.internalWriteProjects.has(projectId)) return
    try {
      const status = await this.getStatus(projectId)
      if (!status.unsyncedStudioChanges) {
        return
      }
      if (status.autoSyncOnSave && status.hasSceneMapping) {
        await this.syncFromStudio(projectId, { dryRun: false })
        return
      }
      this.emitUpdated?.({ projectId, status, reason: 'studio-saved' })
    } catch (error) {
      this.logger.warn('Auto scene sync check failed', {
        projectId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  async rebuildAfterGitChange(projectId: string): Promise<void> {
    const project = this.projectService.findById(projectId)
    if (!project || !project.exists) return
    const placeFilePath = this.getPlaceFilePath(project)
    if (!isFile(placeFilePath)) return
    const rojoPath = this.toolchainService.findRojoExecutable(project.path)
    if (!rojoPath) return
    try {
      await this.buildPlace(projectId, 'git-rebuilt')
    } catch (error) {
      this.logger.warn('Post-Git place rebuild failed', {
        projectId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  unwatch(): void {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = null
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // Ignore close errors.
      }
      this.watcher = null
    }
    this.watchedProjectId = null
  }

  shutdown(): void {
    this.unwatch()
    this.lastErrors.clear()
  }
}
