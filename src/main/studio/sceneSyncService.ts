import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  Project,
  SceneOpenStudioResult,
  SceneSyncStatus,
  SceneUpdatedEvent
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import { getStarterBaseplateRbxlx } from '../scaffold/baseplateTemplate'
import { sanitizePlaceFileName } from '../scaffold/template'
import type { ToolchainService } from '../scaffold/toolchainService'
import type { StudioService } from './studioService'

export { sanitizePlaceFileName }

export const LARGE_PLACE_WARNING_BYTES = 25 * 1024 * 1024
const WATCH_DEBOUNCE_MS = 800

export interface SceneSyncServiceOptions {
  projectService: ProjectService
  studioService: StudioService
  toolchainService?: ToolchainService
  logger: Logger
  openPath?: (targetPath: string) => Promise<string>
  spawnDetached?: (executable: string, args: string[]) => void
  emitUpdated?: (event: SceneUpdatedEvent) => void
  now?: () => Date
}

export interface ResolvedPlaceFile {
  fullPath: string
  relativePath: string
  exists: boolean
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === code
  )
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

function pickPlaceFileInDir(dirPath: string): string | null {
  if (!isDirectory(dirPath)) {
    return null
  }
  let entries: string[] = []
  try {
    entries = readdirSync(dirPath)
  } catch {
    return null
  }
  const files = entries
    .filter((name) => isFile(path.join(dirPath, name)))
    .sort((a, b) => a.localeCompare(b))
  const rbxlx = files.find((name) => name.toLowerCase().endsWith('.rbxlx'))
  if (rbxlx) return rbxlx
  const rbxl = files.find((name) => name.toLowerCase().endsWith('.rbxl'))
  return rbxl ?? null
}

export class SceneSyncService {
  private readonly projectService: ProjectService
  private readonly studioService: StudioService
  private readonly toolchainService?: ToolchainService
  private readonly logger: Logger
  private readonly openPath?: (targetPath: string) => Promise<string>
  private readonly spawnDetached: (executable: string, args: string[]) => void
  private readonly emitUpdated?: (event: SceneUpdatedEvent) => void

  private watcher: FSWatcher | null = null
  private watchedProjectId: string | null = null
  private watchedDirPath: string | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private internalWriteProjects = new Set<string>()
  private lastKnownHashes = new Map<string, string | null>()
  private needsReloadProjects = new Set<string>()
  private lastErrors = new Map<string, string | null>()

  constructor(options: SceneSyncServiceOptions) {
    this.projectService = options.projectService
    this.studioService = options.studioService
    this.toolchainService = options.toolchainService
    this.logger = options.logger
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

  resolvePlaceFile(project: Project): ResolvedPlaceFile {
    const placeDir = path.join(project.path, 'place')
    const inPlaceDir = pickPlaceFileInDir(placeDir)
    if (inPlaceDir) {
      return {
        fullPath: path.join(placeDir, inPlaceDir),
        relativePath: `place/${inPlaceDir}`,
        exists: true
      }
    }

    const inRootDir = pickPlaceFileInDir(project.path)
    if (inRootDir) {
      return {
        fullPath: path.join(project.path, inRootDir),
        relativePath: inRootDir,
        exists: true
      }
    }

    const fileName = `${sanitizePlaceFileName(project.name)}.rbxlx`
    return {
      fullPath: path.join(placeDir, fileName),
      relativePath: `place/${fileName}`,
      exists: false
    }
  }

  async getStatus(projectId: string): Promise<SceneSyncStatus> {
    const project = this.requireProject(projectId)
    const projectFile = findProjectFile(project.path)
    const resolved = this.resolvePlaceFile(project)
    let placeFileSizeBytes: number | null = null
    let lastSavedAt: string | null = null

    if (resolved.exists) {
      try {
        const info = statSync(resolved.fullPath)
        placeFileSizeBytes = info.size
        lastSavedAt = info.mtime.toISOString()
      } catch {
        placeFileSizeBytes = null
        lastSavedAt = null
      }
      if (!this.lastKnownHashes.has(project.id)) {
        const hash = await hashFileSha256(resolved.fullPath)
        this.lastKnownHashes.set(project.id, hash)
      }
    }

    return {
      projectId: project.id,
      projectFile,
      placeFilePath: resolved.fullPath,
      placeFileRelativePath: resolved.relativePath,
      placeFileExists: resolved.exists,
      placeFileSizeBytes,
      largeFileWarning:
        placeFileSizeBytes !== null && placeFileSizeBytes >= LARGE_PLACE_WARNING_BYTES,
      lastSavedAt,
      needsStudioReload: this.needsReloadProjects.has(project.id),
      lastError: this.lastErrors.get(project.id) ?? null
    }
  }

  async createPlaceFile(projectId: string): Promise<SceneSyncStatus> {
    const project = this.requireProject(projectId)
    const resolved = this.resolvePlaceFile(project)
    if (resolved.exists) {
      return this.getStatus(project.id)
    }

    this.internalWriteProjects.add(project.id)
    try {
      await mkdir(path.dirname(resolved.fullPath), { recursive: true })
      try {
        await writeFile(resolved.fullPath, getStarterBaseplateRbxlx(), {
          encoding: 'utf8',
          flag: 'wx'
        })
      } catch (error) {
        if (!isErrno(error, 'EEXIST')) {
          const msg = error instanceof Error ? error.message : String(error)
          this.lastErrors.set(project.id, msg)
          throw error
        }
      }
      const hash = await hashFileSha256(resolved.fullPath)
      this.lastKnownHashes.set(project.id, hash)
      this.needsReloadProjects.delete(project.id)
      this.lastErrors.set(project.id, null)
    } finally {
      this.internalWriteProjects.delete(project.id)
    }

    const status = await this.getStatus(project.id)
    this.watchProject(project.id)
    this.emitUpdated?.({ projectId: project.id, status, reason: 'created' })
    this.logger.info('Created official Baseplate place file', {
      projectId: project.id,
      placeFilePath: resolved.fullPath
    })
    return status
  }

  async openInStudio(projectId: string): Promise<SceneOpenStudioResult> {
    const project = this.requireProject(projectId)
    let resolved = this.resolvePlaceFile(project)
    if (!resolved.exists) {
      await this.createPlaceFile(project.id)
      resolved = this.resolvePlaceFile(project)
    }

    let rojoStarted = false
    if (!this.studioService.isRojoRunningForProject(project.id)) {
      try {
        await this.studioService.startRojo(project.id)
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
    }

    let pluginSyncedVersion: string | null = null
    if (this.toolchainService) {
      try {
        const sync = await this.toolchainService.ensureRojoPluginMatchesProject(project.path)
        if (sync.synced && sync.targetVersion) {
          pluginSyncedVersion = sync.targetVersion
        }
      } catch (error) {
        this.logger.warn('Could not sync Rojo Studio plugin before opening Studio', {
          projectId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }

    let studioLaunched = false
    let message = `Ready to open ${path.basename(resolved.fullPath)}.`
    const snapshot = await this.studioService.getInstallationSnapshot(false)
    if (snapshot.info.studioExecutable) {
      try {
        this.spawnDetached(snapshot.info.studioExecutable, [resolved.fullPath])
        studioLaunched = true
        const openDetail = `opened ${resolved.relativePath} in Roblox Studio${
          rojoStarted ? ' with Rojo serve running.' : '.'
        }`
        message = pluginSyncedVersion
          ? `Updated Rojo plugin to ${pluginSyncedVersion} and ${openDetail}`
          : `${openDetail[0].toUpperCase()}${openDetail.slice(1)}`
      } catch (error) {
        message = `Could not launch Roblox Studio for ${resolved.relativePath}: ${
          error instanceof Error ? error.message : String(error)
        }`
      }
    } else if (this.openPath) {
      const openErr = await this.openPath(resolved.fullPath)
      if (!openErr) {
        studioLaunched = true
        message = pluginSyncedVersion
          ? `Updated Rojo plugin to ${pluginSyncedVersion} and opened ${resolved.relativePath}.`
          : `Opened ${resolved.relativePath}.`
      } else {
        message = `Open ${resolved.relativePath} manually in Roblox Studio (${openErr}).`
      }
    } else {
      message = `Roblox Studio was not found on this machine. Open ${resolved.relativePath} manually.`
    }

    this.needsReloadProjects.delete(project.id)
    const hash = await hashFileSha256(resolved.fullPath)
    this.lastKnownHashes.set(project.id, hash)
    this.lastErrors.set(project.id, null)
    const status = await this.getStatus(project.id)
    this.watchProject(project.id)
    this.emitUpdated?.({ projectId: project.id, status, reason: 'opened' })
    return {
      status,
      rojoStarted,
      studioLaunched,
      message
    }
  }

  async notifyGitPlaceChanged(projectId: string): Promise<void> {
    const project = this.projectService.findById(projectId)
    if (!project || !project.exists) return
    const resolved = this.resolvePlaceFile(project)
    const currentHash = resolved.exists ? await hashFileSha256(resolved.fullPath) : null
    const hadPrevious = this.lastKnownHashes.has(project.id)
    const previousHash = this.lastKnownHashes.get(project.id) ?? null

    if (hadPrevious && previousHash !== currentHash) {
      if (currentHash !== null) {
        this.needsReloadProjects.add(project.id)
      } else {
        this.needsReloadProjects.delete(project.id)
      }
      this.lastKnownHashes.set(project.id, currentHash)
      const status = await this.getStatus(project.id)
      this.watchProject(project.id)
      this.emitUpdated?.({ projectId: project.id, status, reason: 'git-changed' })
      this.logger.info('Place file updated by Git operation', {
        projectId: project.id,
        placeFilePath: resolved.fullPath,
        needsStudioReload: status.needsStudioReload
      })
      return
    }

    this.lastKnownHashes.set(project.id, currentHash)
  }

  async dismissReloadNotice(projectId: string): Promise<SceneSyncStatus> {
    const project = this.requireProject(projectId)
    this.needsReloadProjects.delete(project.id)
    const status = await this.getStatus(project.id)
    this.emitUpdated?.({ projectId: project.id, status, reason: 'dismissed' })
    return status
  }

  watchProject(projectId: string): void {
    const project = this.projectService.findById(projectId)
    if (!project || !project.exists) {
      this.unwatch()
      return
    }
    const resolved = this.resolvePlaceFile(project)
    const targetDir = path.dirname(resolved.fullPath)
    if (
      this.watchedProjectId === projectId &&
      this.watchedDirPath === targetDir &&
      this.watcher
    ) {
      return
    }
    this.unwatch()
    if (!isDirectory(targetDir)) {
      this.watchedProjectId = projectId
      this.watchedDirPath = targetDir
      return
    }
    const targetFile = path.basename(resolved.fullPath).toLowerCase()
    try {
      this.watchedProjectId = projectId
      this.watchedDirPath = targetDir
      this.watcher = watch(targetDir, (_eventType, filename) => {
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
    const project = this.projectService.findById(projectId)
    if (!project || !project.exists) return
    try {
      const resolved = this.resolvePlaceFile(project)
      const currentHash = resolved.exists ? await hashFileSha256(resolved.fullPath) : null
      const previousHash = this.lastKnownHashes.get(projectId) ?? null
      if (this.lastKnownHashes.has(projectId) && previousHash === currentHash) {
        return
      }
      this.lastKnownHashes.set(projectId, currentHash)
      this.needsReloadProjects.delete(projectId)
      const status = await this.getStatus(projectId)
      this.emitUpdated?.({ projectId, status, reason: 'studio-saved' })
    } catch (error) {
      this.logger.warn('Place file change check failed', {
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
    this.watchedDirPath = null
  }

  shutdown(): void {
    this.unwatch()
    this.lastKnownHashes.clear()
    this.needsReloadProjects.clear()
    this.lastErrors.clear()
  }
}
