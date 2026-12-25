import { existsSync, statSync } from 'node:fs'
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  SCAFFOLD_TEMPLATE_IDS,
  type Project,
  type ProjectInitFileId,
  type ProjectInitFileItem,
  type ProjectInitInspection,
  type ProjectInitRequest,
  type ProjectInitResult,
  type ToolchainOutcome
} from '@shared/contracts'
import type { ProjectEnvironmentService } from '../environment/projectEnvironmentService'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import { buildScaffoldPlan, type ScaffoldFile } from '../scaffold/template'
import { readRokitTools, type ToolchainService } from '../scaffold/toolchainService'

export interface ProjectInitServiceOptions {
  projectService: ProjectService
  toolchainService: ToolchainService
  environmentService: ProjectEnvironmentService
  appVersion: string
  logger: Logger
  now?: () => Date
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === code
  )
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

function extractRepoFromSpec(spec: string): string | null {
  const index = spec.lastIndexOf('@')
  const repo = (index > 0 ? spec.slice(0, index) : spec).trim()
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : null
}

function filesForId(
  id: ProjectInitFileId,
  planFiles: ScaffoldFile[]
): ScaffoldFile[] {
  if (id === 'starter-scripts') {
    return planFiles.filter((file) => file.relativePath.startsWith('src/'))
  }
  if (id === 'place-file') {
    return planFiles.filter((file) => file.relativePath.startsWith('place/'))
  }
  return planFiles.filter((file) => file.relativePath === id)
}

export class ProjectInitService {
  private readonly projectService: ProjectService
  private readonly toolchainService: ToolchainService
  private readonly environmentService: ProjectEnvironmentService
  private readonly appVersion: string
  private readonly logger: Logger
  private readonly now: () => Date

  constructor(options: ProjectInitServiceOptions) {
    this.projectService = options.projectService
    this.toolchainService = options.toolchainService
    this.environmentService = options.environmentService
    this.appVersion = options.appVersion
    this.logger = options.logger
    this.now = options.now ?? (() => new Date())
  }

  private requireProject(projectId: string): Project {
    if (typeof projectId !== 'string' || !projectId.trim()) {
      throw new Error('Project id is required.')
    }
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  async inspect(projectId: string): Promise<ProjectInitInspection> {
    const project = this.requireProject(projectId)
    let entries: string[] = []
    try {
      entries = await readdir(project.path)
    } catch {
      entries = []
    }
    const lowerSet = new Set(entries.map((entry) => entry.toLowerCase()))
    const hasFile = (name: string): boolean => lowerSet.has(name.toLowerCase())
    const hasAnyRojoProjectFile = entries.some(
      (entry) =>
        entry.toLowerCase().endsWith('.project.json') &&
        isFile(path.join(project.path, entry))
    )
    const hasSrcDir = isDirectory(path.join(project.path, 'src'))
    const hasRokitToml = hasFile('rokit.toml')
    const hasAgentsMd = hasFile('AGENTS.md')
    let placeDirEntries: string[] = []
    const placeDir = path.join(project.path, 'place')
    if (isDirectory(placeDir)) {
      try {
        placeDirEntries = await readdir(placeDir)
      } catch {
        placeDirEntries = []
      }
    }
    const isPlaceFileName = (name: string): boolean => {
      const lower = name.toLowerCase()
      return lower.endsWith('.rbxlx') || lower.endsWith('.rbxl')
    }
    const hasPlaceFile =
      placeDirEntries.some(
        (entry) => isPlaceFileName(entry) && isFile(path.join(placeDir, entry))
      ) ||
      entries.some(
        (entry) => isPlaceFileName(entry) && isFile(path.join(project.path, entry))
      )

    const files: ProjectInitFileItem[] = [
      {
        id: 'rokit.toml',
        relativePath: 'rokit.toml',
        label: 'Rokit toolchain config',
        description: 'Pins Rojo, Wally, Selene, StyLua, and optional Lune versions.',
        exists: hasRokitToml,
        recommended: true
      },
      {
        id: 'default.project.json',
        relativePath: 'default.project.json',
        label: 'Rojo project file',
        description: 'Maps src/ into Roblox Studio services for Rojo sync and build.',
        exists: hasAnyRojoProjectFile,
        recommended: true
      },
      {
        id: 'wally.toml',
        relativePath: 'wally.toml',
        label: 'Wally package manifest',
        description: 'Manages Luau package dependencies.',
        exists: hasFile('wally.toml'),
        recommended: true
      },
      {
        id: 'selene.toml',
        relativePath: 'selene.toml',
        label: 'Selene linter config',
        description: 'Enables Roblox Luau static analysis.',
        exists: hasFile('selene.toml'),
        recommended: true
      },
      {
        id: 'stylua.toml',
        relativePath: 'stylua.toml',
        label: 'StyLua formatter config',
        description: 'Consistent Luau code formatting rules.',
        exists: hasFile('stylua.toml') || hasFile('.stylua.toml'),
        recommended: true
      },
      {
        id: 'AGENTS.md',
        relativePath: 'AGENTS.md',
        label: 'AI agent project guide',
        description: 'Explains project conventions and Studio MCP rules to AI agents.',
        exists: hasAgentsMd,
        recommended: true
      },
      {
        id: '.gitignore',
        relativePath: '.gitignore',
        label: 'Git ignore rules',
        description: 'Ignores build artifacts, packages, and lock files.',
        exists: hasFile('.gitignore'),
        recommended: true
      },
      {
        id: '.rbxsetup.json',
        relativePath: '.rbxsetup.json',
        label: 'Placewright manifest',
        description: 'Tracks scaffold template and pinned toolchain metadata.',
        exists: hasFile('.rbxsetup.json'),
        recommended: true
      },
      {
        id: 'starter-scripts',
        relativePath: 'src/',
        label: 'Starter Luau scripts',
        description: 'Adds server, client, and shared starter entry scripts.',
        exists: hasSrcDir,
        recommended: !hasSrcDir && !hasAnyRojoProjectFile
      },
      {
        id: 'place-file',
        relativePath: 'place/',
        label: 'Roblox Studio Baseplate (.rbxlx)',
        description:
          "Adds Roblox Studio's official Baseplate place file in place/ tracked in Git alongside src/.",
        exists: hasPlaceFile,
        recommended: !hasPlaceFile
      }
    ]

    const missingRecommended = files
      .filter((item) => item.recommended && !item.exists)
      .map((item) => item.id)

    const needsInit = !hasRokitToml || !hasAnyRojoProjectFile || !hasAgentsMd
    return {
      projectId: project.id,
      projectPath: project.path,
      projectName: project.name,
      isGitRepo: project.isGitRepo,
      hasAnyRojoProjectFile,
      needsInit,
      files,
      missingRecommended
    }
  }

  async initialize(request: ProjectInitRequest): Promise<ProjectInitResult> {
    const project = this.requireProject(request.projectId)
    const inspection = await this.inspect(project.id)

    const requestedIds = [...new Set(request.files)]
    const toolsSelection = request.tools ?? {
      selene: true,
      stylua: true,
      lune: false
    }

    const plan = buildScaffoldPlan({
      projectName: project.name,
      templateId: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
      tools: {
        selene: toolsSelection.selene || requestedIds.includes('selene.toml'),
        stylua: toolsSelection.stylua || requestedIds.includes('stylua.toml'),
        lune: toolsSelection.lune
      },
      gitInit: Boolean(request.gitInit || project.isGitRepo),
      createdAt: this.now().toISOString(),
      appVersion: this.appVersion
    })

    const createdFiles: string[] = []
    const skippedExisting: string[] = []

    for (const id of requestedIds) {
      if (id === 'default.project.json' && inspection.hasAnyRojoProjectFile) {
        skippedExisting.push('default.project.json')
        continue
      }
      if (id === 'stylua.toml') {
        const styluaItem = inspection.files.find((item) => item.id === 'stylua.toml')
        if (styluaItem?.exists) {
          skippedExisting.push('stylua.toml')
          continue
        }
      }
      const targets = filesForId(id, plan.files)
      for (const file of targets) {
        const fullPath = path.resolve(
          project.path,
          ...file.relativePath.split('/')
        )
        const relative = path.relative(project.path, fullPath)
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
          throw new Error(`Refusing to write outside project folder: ${file.relativePath}`)
        }
        await this.ensureParentDirs(project.path, path.dirname(fullPath))
        try {
          await writeFile(fullPath, file.content, { encoding: 'utf8', flag: 'wx' })
          createdFiles.push(file.relativePath)
        } catch (error) {
          if (isErrno(error, 'EEXIST')) {
            skippedExisting.push(file.relativePath)
            continue
          }
          throw error
        }
      }
    }

    let gitInitialized = false
    if (request.gitInit && !project.isGitRepo) {
      await this.toolchainService.initGit(project.path)
      gitInitialized = true
    }

    let toolchain: ToolchainOutcome | null = null
    if (request.runRokitInstall) {
      if (request.trustPinnedRepos) {
        try {
          const pins = await readRokitTools(project.path)
          const repos = Object.values(pins)
            .filter((spec): spec is string => typeof spec === 'string')
            .map(extractRepoFromSpec)
            .filter((repo): repo is string => Boolean(repo))
          if (repos.length > 0) {
            await this.toolchainService.trustProjectRepos(project.path, repos)
          }
        } catch {
          // Proceed to installFromRokit, which will surface missing rokit.toml cleanly.
        }
      }
      try {
        toolchain = await this.toolchainService.installFromRokit(project.path)
      } catch (error) {
        toolchain = {
          attempted: true,
          toolsInstalled: false,
          buildVerified: false,
          error: error instanceof Error ? error.message : String(error),
          guidance: [`Run "rokit install" in "${project.path}".`]
        }
      }
    }

    this.environmentService.invalidate(project.id)
    const environment = await this.environmentService.status(project.id, true)
    this.logger.info('Project auto-initialized', {
      projectId: project.id,
      createdCount: createdFiles.length,
      skippedCount: skippedExisting.length,
      gitInitialized,
      toolchainAttempted: toolchain?.attempted ?? false
    })

    return {
      projectId: project.id,
      createdFiles,
      skippedExisting,
      gitInitialized,
      toolchain,
      environment
    }
  }

  private async ensureParentDirs(projectRoot: string, targetDir: string): Promise<void> {
    const relative = path.relative(projectRoot, targetDir)
    if (!relative) {
      return
    }
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Refusing to create directory outside project folder: ${targetDir}`)
    }
    let current = projectRoot
    for (const segment of relative.split(path.sep)) {
      if (!segment) continue
      current = path.join(current, segment)
      try {
        const info = await lstat(current)
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new Error(`Path is not a directory: ${current}`)
        }
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) {
          throw error
        }
        await mkdir(current)
      }
    }
  }
}
