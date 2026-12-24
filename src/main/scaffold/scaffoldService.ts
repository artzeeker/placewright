import { lstat, mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  ScaffoldCreateRequest,
  ScaffoldCreated,
  ScaffoldPreflight,
  ScaffoldTemplateId,
  ToolchainOutcome
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import { buildScaffoldPlan, type ScaffoldFile } from './template'
import { isScaffoldTemplateId } from './toolchainPins'
import type { ScaffoldToolchain } from './toolchainService'

export interface ScaffoldServiceDeps {
  toolchain: ScaffoldToolchain
  logger: Logger
  now?: () => Date
  appVersion?: string
}

const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean.`)
  }
  return value
}

export function parseScaffoldCreateRequest(value: unknown): ScaffoldCreateRequest {
  if (!isRecord(value)) {
    throw new Error('Scaffold options are required.')
  }
  if (typeof value.projectName !== 'string') {
    throw new Error('Project name must be a string.')
  }
  if (typeof value.parentDir !== 'string') {
    throw new Error('Parent folder must be a string.')
  }
  if (typeof value.templateId !== 'string' || !isScaffoldTemplateId(value.templateId)) {
    throw new Error('Unsupported scaffold template.')
  }
  if (!isRecord(value.tools)) {
    throw new Error('Tool selections are required.')
  }

  return {
    projectName: value.projectName,
    parentDir: value.parentDir,
    templateId: value.templateId as ScaffoldTemplateId,
    tools: {
      selene: requireBoolean(value.tools.selene, 'tools.selene'),
      stylua: requireBoolean(value.tools.stylua, 'tools.stylua'),
      lune: requireBoolean(value.tools.lune, 'tools.lune')
    },
    gitInit: requireBoolean(value.gitInit, 'gitInit'),
    installToolchain: requireBoolean(value.installToolchain, 'installToolchain')
  }
}

export function validateProjectName(rawName: string): string {
  const name = rawName.trim()
  if (!name) {
    throw new Error('Project name is required.')
  }
  if (name.length > 80) {
    throw new Error('Project name must be 80 characters or fewer.')
  }
  if (name === '.' || name === '..' || /^\.+$/.test(name)) {
    throw new Error('Project name cannot be only periods.')
  }
  if (INVALID_NAME_CHARS.test(name)) {
    throw new Error('Project name cannot contain < > : " / \\ | ? * or control characters.')
  }
  if (/[. ]$/.test(name)) {
    throw new Error('Project name cannot end with a period or space.')
  }
  if (RESERVED_WINDOWS_NAMES.test(name)) {
    throw new Error(`"${name}" is a reserved Windows folder name. Choose another project name.`)
  }
  return name
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === code
  )
}

function skippedToolchainOutcome(targetPath: string): ToolchainOutcome {
  return {
    attempted: false,
    toolsInstalled: false,
    buildVerified: null,
    error: null,
    guidance: [
      `Toolchain installation was skipped. Open a terminal in "${targetPath}", run "rokit install", then "rojo build default.project.json -o build/game.rbxlx".`
    ]
  }
}

export class ScaffoldService {
  constructor(private readonly deps: ScaffoldServiceDeps) {}

  async preflight(): Promise<ScaffoldPreflight> {
    return this.deps.toolchain.preflight()
  }

  async create(options: ScaffoldCreateRequest): Promise<ScaffoldCreated> {
    const request = parseScaffoldCreateRequest(options)
    const projectName = validateProjectName(request.projectName)
    const templateId = request.templateId

    const rawParentDir = request.parentDir.trim()
    if (!rawParentDir) {
      throw new Error('Parent folder is required.')
    }
    const parentDir = path.resolve(rawParentDir)
    let parentInfo
    try {
      parentInfo = await lstat(parentDir)
    } catch {
      throw new Error(`Parent folder was not found: ${parentDir}`)
    }
    if (parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) {
      throw new Error(`Parent path is not a folder: ${parentDir}`)
    }

    const targetPath = path.resolve(parentDir, projectName)
    if (path.dirname(targetPath) !== parentDir) {
      throw new Error('Project name must create a folder directly inside the parent folder.')
    }

    let targetExists = false
    try {
      const targetInfo = await lstat(targetPath)
      if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) {
        throw new Error(`A file or link already exists at the target path: ${targetPath}`)
      }
      targetExists = true
      const entries = await readdir(targetPath)
      if (entries.length > 0) {
        throw new Error(
          `Target folder already exists and is not empty: ${targetPath}. Choose a different project name or parent folder; existing files are never overwritten.`
        )
      }
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) {
        throw error
      }
      targetExists = false
    }

    if (request.gitInit || request.installToolchain) {
      const preflight = await this.deps.toolchain.preflight()
      if (request.gitInit && !preflight.git.available) {
        throw new Error(
          preflight.git.message ??
            'Git is not available. Install Git or uncheck the Git initialization option.'
        )
      }
      if (request.installToolchain && !preflight.rokit.available) {
        throw new Error(
          preflight.rokit.message ??
            'Rokit is not available. Install Rokit or uncheck the toolchain installation option.'
        )
      }
    }

    const createdAt = (this.deps.now ?? (() => new Date()))().toISOString()
    const plan = buildScaffoldPlan({
      projectName,
      templateId,
      tools: request.tools,
      gitInit: request.gitInit,
      createdAt,
      appVersion: this.deps.appVersion ?? '0.0.0'
    })

    const createdDir = !targetExists
    const createdFiles: string[] = []

    const rollback = async (): Promise<void> => {
      try {
        if (createdDir) {
          await rm(targetPath, { recursive: true, force: true })
          return
        }
        await rm(path.join(targetPath, '.git'), { recursive: true, force: true }).catch(
          () => undefined
        )
        for (const file of createdFiles) {
          await rm(file, { force: true }).catch(() => undefined)
        }
        const parentDirSet = new Set<string>()
        for (const file of createdFiles) {
          let directory = path.dirname(file)
          while (directory !== targetPath) {
            const relative = path.relative(targetPath, directory)
            if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
              break
            }
            parentDirSet.add(directory)
            const next = path.dirname(directory)
            if (next === directory) break
            directory = next
          }
        }
        const parentDirs = [...parentDirSet].sort(
          (left, right) => right.length - left.length
        )
        for (const directory of parentDirs) {
          await rmdir(directory).catch(() => undefined)
        }
      } catch (error) {
        this.deps.logger.warn('Failed to roll back scaffold folder', {
          targetPath,
          error: errorMessage(error)
        })
      }
    }

    try {
      await mkdir(targetPath, { recursive: true })
      await this.writeFiles(targetPath, plan.files, createdFiles)
    } catch (error) {
      await rollback()
      throw new Error(`Could not create scaffold files: ${errorMessage(error)}`)
    }

    let gitInitialized = false
    if (request.gitInit) {
      try {
        await this.deps.toolchain.initGit(targetPath)
        gitInitialized = true
      } catch (error) {
        await rollback()
        throw error
      }
    }

    let toolchain: ToolchainOutcome = skippedToolchainOutcome(targetPath)
    if (request.installToolchain) {
      try {
        toolchain = await this.deps.toolchain.install(targetPath, plan.manifest)
      } catch (error) {
        this.deps.logger.warn('Toolchain installation threw unexpectedly', {
          targetPath,
          error: errorMessage(error)
        })
        toolchain = {
          attempted: true,
          toolsInstalled: false,
          buildVerified: false,
          error: `Toolchain installation failed: ${errorMessage(error)}`,
          guidance: [
            `Open a terminal in "${targetPath}", run "rokit install", then "rojo build default.project.json -o build/game.rbxlx".`
          ]
        }
      }
    }

    this.deps.logger.info('Scaffold created', {
      targetPath,
      template: plan.manifest.template.id,
      gitInitialized,
      toolchainAttempted: toolchain.attempted,
      toolchainInstalled: toolchain.toolsInstalled,
      buildVerified: toolchain.buildVerified
    })

    return {
      targetPath,
      manifest: plan.manifest,
      gitInitialized,
      toolchain
    }
  }

  private async writeFiles(
    targetPath: string,
    files: ScaffoldFile[],
    createdFiles: string[]
  ): Promise<void> {
    for (const file of files) {
      const fullPath = path.resolve(targetPath, ...file.relativePath.split('/'))
      const relative = path.relative(targetPath, fullPath)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`Refusing to write outside the project folder: ${file.relativePath}`)
      }
      await mkdir(path.dirname(fullPath), { recursive: true })
      await writeFile(fullPath, file.content, { encoding: 'utf8', flag: 'wx' })
      createdFiles.push(fullPath)
    }
  }
}
