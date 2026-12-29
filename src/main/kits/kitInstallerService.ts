import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  GameKitFilePreview,
  GameKitInstallPreview,
  GameKitInstallRequest,
  GameKitInstallResult,
  GameKitSummary,
  SeleneLintResult
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import type { ToolchainService } from '../scaffold/toolchainService'
import { GAME_KITS, findGameKit } from './kitCatalog'

export interface KitInstallerServiceOptions {
  projectService: ProjectService
  toolchainService?: Pick<ToolchainService, 'lintWithSelene'>
  logger: Logger
}

function assertSafeRelativePath(projectRoot: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.includes('\0') ||
    normalized.split('/').includes('..')
  ) {
    throw new Error(`Unsafe kit target path: "${relativePath}".`)
  }
  const absRoot = path.resolve(projectRoot)
  const target = path.resolve(absRoot, normalized)
  const normRoot = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const sep = process.platform === 'win32' ? '\\' : '/'
  if (normTarget !== normRoot && !normTarget.startsWith(`${normRoot}${sep}`)) {
    throw new Error(`Kit target escapes project directory: "${relativePath}".`)
  }
  return target
}

function isKitInstalledInDir(projectPath: string, kitId: string): boolean {
  const kit = findGameKit(kitId)
  if (!kit || kit.files.length === 0) return false
  return kit.files.every((file) => {
    try {
      const target = assertSafeRelativePath(projectPath, file.relativePath)
      return existsSync(target) && statSync(target).isFile()
    } catch {
      return false
    }
  })
}

export class KitInstallerService {
  private readonly projectService: ProjectService
  private readonly toolchainService?: Pick<ToolchainService, 'lintWithSelene'>
  private readonly logger: Logger

  constructor(options: KitInstallerServiceOptions) {
    this.projectService = options.projectService
    this.toolchainService = options.toolchainService
    this.logger = options.logger
  }

  private requireProject(projectId: string) {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  resolveKitIds(requestedKitIds: string[]): string[] {
    if (!Array.isArray(requestedKitIds) || requestedKitIds.length === 0) {
      throw new Error('Select at least one game kit.')
    }
    const resolved: string[] = []
    const visiting = new Set<string>()
    const visited = new Set<string>()

    const visit = (id: string): void => {
      if (visited.has(id)) return
      if (visiting.has(id)) {
        throw new Error(`Circular kit dependency detected involving "${id}".`)
      }
      const kit = findGameKit(id)
      if (!kit) {
        throw new Error(`Unknown game kit: "${id}".`)
      }
      visiting.add(id)
      for (const dep of kit.dependencies) {
        visit(dep)
      }
      visiting.delete(id)
      visited.add(id)
      resolved.push(id)
    }

    for (const id of requestedKitIds) {
      if (typeof id !== 'string' || !id.trim()) {
        throw new Error('Each kit ID must be a non-empty string.')
      }
      visit(id.trim())
    }
    return resolved
  }

  listKits(projectId?: string): GameKitSummary[] {
    const project = projectId ? this.projectService.findById(projectId) : null
    const validPath = project && project.exists ? project.path : null

    return GAME_KITS.map((kit) => ({
      id: kit.id,
      name: kit.name,
      category: kit.category,
      description: kit.description,
      dependencies: [...kit.dependencies],
      files: kit.files.map((file) => file.relativePath),
      setupNotes: [...kit.setupNotes],
      installed: validPath ? isKitInstalledInDir(validPath, kit.id) : false
    }))
  }

  previewInstall(projectId: string, requestedKitIds: string[]): GameKitInstallPreview {
    const project = this.requireProject(projectId)
    const resolvedKitIds = this.resolveKitIds(requestedKitIds)
    const files: GameKitFilePreview[] = []
    const seenPaths = new Set<string>()
    let conflictCount = 0

    for (const kitId of resolvedKitIds) {
      const kit = findGameKit(kitId)!
      for (const file of kit.files) {
        if (seenPaths.has(file.relativePath)) continue
        seenPaths.add(file.relativePath)
        const target = assertSafeRelativePath(project.path, file.relativePath)
        let status: GameKitFilePreview['status'] = 'new'
        if (existsSync(target)) {
          const info = lstatSync(target)
          if (info.isSymbolicLink() || !info.isFile()) {
            status = 'conflict'
          } else {
            const existing = readFileSync(target, 'utf8').replace(/\r\n/g, '\n')
            const incoming = file.content.replace(/\r\n/g, '\n')
            status = existing === incoming ? 'identical' : 'conflict'
          }
        }
        if (status === 'conflict') conflictCount += 1
        files.push({ relativePath: file.relativePath, status })
      }
    }

    return {
      projectId: project.id,
      requestedKitIds: [...requestedKitIds],
      resolvedKitIds,
      files,
      conflictCount
    }
  }

  async installKits(request: GameKitInstallRequest): Promise<GameKitInstallResult> {
    const project = this.requireProject(request.projectId)
    const resolvedKitIds = this.resolveKitIds(request.kitIds)
    const overwriteConflicts = Boolean(request.overwriteConflicts)

    const writtenFiles: string[] = []
    const skippedFiles: string[] = []
    const createdAbsPaths: string[] = []
    const backups = new Map<string, string>()
    const setupNotes: string[] = []
    const seenPaths = new Set<string>()

    try {
      for (const kitId of resolvedKitIds) {
        const kit = findGameKit(kitId)!
        setupNotes.push(...kit.setupNotes)
        for (const file of kit.files) {
          if (seenPaths.has(file.relativePath)) continue
          seenPaths.add(file.relativePath)
          const target = assertSafeRelativePath(project.path, file.relativePath)

          if (existsSync(target)) {
            const info = lstatSync(target)
            if (info.isSymbolicLink() || !info.isFile()) {
              skippedFiles.push(file.relativePath)
              continue
            }
            const existing = readFileSync(target, 'utf8')
            if (existing.replace(/\r\n/g, '\n') === file.content.replace(/\r\n/g, '\n')) {
              skippedFiles.push(file.relativePath)
              continue
            }
            if (!overwriteConflicts) {
              skippedFiles.push(file.relativePath)
              continue
            }
            backups.set(target, existing)
          } else {
            createdAbsPaths.push(target)
          }

          const parentDir = path.dirname(target)
          await mkdir(parentDir, { recursive: true })
          const tempPath = path.join(
            parentDir,
            `.roblue-kit-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
          )
          try {
            await writeFile(tempPath, file.content, 'utf8')
            await rename(tempPath, target)
          } catch (writeErr) {
            await rm(tempPath, { force: true }).catch(() => undefined)
            throw writeErr
          }
          writtenFiles.push(file.relativePath)
        }
      }
    } catch (error) {
      // Roll back every file created or overwritten in this batch.
      for (const created of createdAbsPaths) {
        await rm(created, { force: true }).catch(() => undefined)
      }
      for (const [target, priorContent] of backups.entries()) {
        await writeFile(target, priorContent, 'utf8').catch(() => undefined)
      }
      this.logger.warn('Game kit install failed and rolled back', {
        projectId: project.id,
        error: error instanceof Error ? error.message : String(error)
      })
      throw error
    }

    let seleneResult: SeleneLintResult | null = null
    if (request.runChecks && this.toolchainService) {
      try {
        seleneResult = await this.toolchainService.lintWithSelene(project.path)
      } catch (error) {
        this.logger.warn('Selene check skipped after kit install', {
          projectId: project.id,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }

    this.logger.info('Installed Luau game kits', {
      projectId: project.id,
      kits: resolvedKitIds,
      writtenCount: writtenFiles.length,
      skippedCount: skippedFiles.length
    })

    return {
      projectId: project.id,
      installedKitIds: resolvedKitIds,
      writtenFiles,
      skippedFiles,
      setupNotes,
      seleneResult,
      rojoBuildOk: null,
      rojoBuildMessage: null
    }
  }
}
