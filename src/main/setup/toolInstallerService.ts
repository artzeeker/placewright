import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type {
  MachineEnvironmentStatus,
  NodeRuntimeStatus,
  SetupInstallResult,
  SetupInstallRokitToolsRequest,
  SetupInstallToolRequest,
  SetupProgressEvent,
  SetupStudioLaunchMode,
  SetupStudioLaunchResult
} from '@shared/contracts'
import { SETUP_ROKIT_TOOL_IDS } from '@shared/contracts'
import type { ProjectEnvironmentService } from '../environment/projectEnvironmentService'
import type { Logger } from '../logging/logger'
import { buildCommandInvocation, captureCommand } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import {
  findOnPath,
  getEnv,
  stripAnsi,
  type ToolchainService
} from '../scaffold/toolchainService'
import type { SettingsService } from '../settings/settingsService'
import { detectRojoPlugin, getManagedToolsDir } from './managedPaths'
import type { MachineEnvironmentService } from './machineEnvironmentService'
import {
  ALLOWED_DOWNLOAD_HOSTS,
  ROBLOX_CREATOR_HUB_URL,
  loadToolCatalog,
  type ToolCatalog,
  type ToolCatalogEntry
} from './toolCatalog'

const SETUP_PROCESS_ID = 'setup-installer'
const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024
const MAX_REDIRECTS = 5
const PROGRESS_THROTTLE_MS = 100

export type ZipExtractor = (
  zipPath: string,
  destinationDir: string,
  signal: AbortSignal
) => Promise<void>

export interface ToolInstallerServiceOptions {
  machineService: MachineEnvironmentService
  toolchainService: ToolchainService
  projectEnvironmentService?: ProjectEnvironmentService
  settingsService?: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  catalog?: ToolCatalog
  fetchFn?: typeof fetch
  extractZipFn?: ZipExtractor
  openExternal?: (url: string) => Promise<void>
  openPath?: (targetPath: string) => Promise<string>
  emitProgress?: (event: SetupProgressEvent) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

export function validateDownloadUrl(
  rawUrl: string,
  allowLocalhostHttp: boolean
): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid download URL: ${rawUrl}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Download URLs with embedded credentials are not allowed.')
  }
  const hostname = parsed.hostname.toLowerCase()
  if (allowLocalhostHttp && parsed.protocol === 'http:' && isLoopbackHost(hostname)) {
    return parsed
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS download URL: ${parsed.origin}`)
  }
  const allowed = ALLOWED_DOWNLOAD_HOSTS.some(
    (entry) => hostname === entry.toLowerCase()
  )
  if (!allowed) {
    throw new Error(`Download host is not allowlisted: ${hostname}`)
  }
  return parsed
}

export function validateZipEntries(entries: string[]): void {
  for (const rawEntry of entries) {
    const entry = rawEntry.replace(/\r$/, '')
    if (!entry) {
      continue
    }
    if (entry.includes('\0')) {
      throw new Error(`Unsafe archive entry (NUL byte): ${entry}`)
    }
    const normalized = entry.replace(/\\/g, '/')
    if (
      normalized.startsWith('/') ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.startsWith('//')
    ) {
      throw new Error(`Unsafe archive entry (absolute path): ${entry}`)
    }
    const segments = normalized.split('/').filter((segment) => segment.length > 0)
    if (segments.some((segment) => segment === '..')) {
      throw new Error(`Unsafe archive entry (path traversal): ${entry}`)
    }
  }
}

function resolveTarExecutable(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const systemRoot = getEnv(env, 'SystemRoot') ?? getEnv(env, 'WINDIR') ?? 'C:\\Windows'
    const candidate = path.join(systemRoot, 'System32', 'tar.exe')
    if (isFile(candidate)) {
      return candidate
    }
  }
  return findOnPath(env, 'tar', platform) ?? 'tar'
}

export async function extractZipWithTar(
  zipPath: string,
  destinationDir: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (signal.aborted) {
    throw new Error('Installation cancelled.')
  }
  const tarExe = resolveTarExecutable(env, platform)
  const listResult = await captureCommand(tarExe, ['-tf', zipPath], {
    timeoutMs: 60_000,
    maxOutputChars: 4_000_000
  })
  if (listResult.error || listResult.code !== 0) {
    throw new Error(
      `Could not inspect archive "${path.basename(zipPath)}": ${
        listResult.stderr.trim() || listResult.error?.message || `exit code ${listResult.code}`
      }`
    )
  }
  const entries = listResult.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
  if (entries.length === 0) {
    throw new Error(`Archive "${path.basename(zipPath)}" is empty.`)
  }
  validateZipEntries(entries)

  if (signal.aborted) {
    throw new Error('Installation cancelled.')
  }
  await mkdir(destinationDir, { recursive: true })
  const extractResult = await captureCommand(
    tarExe,
    ['-xf', zipPath, '-C', destinationDir],
    {
      timeoutMs: 180_000,
      maxOutputChars: 1_000_000
    }
  )
  if (extractResult.error || extractResult.code !== 0) {
    throw new Error(
      `Could not extract archive "${path.basename(zipPath)}": ${
        extractResult.stderr.trim() ||
        extractResult.error?.message ||
        `exit code ${extractResult.code}`
      }`
    )
  }
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  if (error instanceof Error && (error.name === 'AbortError' || /cancelled/i.test(error.message))) {
    return true
  }
  return false
}

export class ToolInstallerService {
  private readonly machineService: MachineEnvironmentService
  private readonly toolchainService: ToolchainService
  private readonly projectEnvironmentService?: ProjectEnvironmentService
  private readonly settingsService?: SettingsService
  private readonly supervisor: ProcessSupervisor
  private readonly logger: Logger
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly catalogOverride?: ToolCatalog
  private readonly fetchFn: typeof fetch
  private readonly extractZipFn: ZipExtractor
  private readonly openExternal?: (url: string) => Promise<void>
  private readonly openPath?: (targetPath: string) => Promise<string>
  private readonly emitProgress?: (event: SetupProgressEvent) => void

  private activeOperation: {
    id: string
    toolId: string
    controller: AbortController
    tempPaths: string[]
  } | null = null

  constructor(options: ToolInstallerServiceOptions) {
    this.machineService = options.machineService
    this.toolchainService = options.toolchainService
    this.projectEnvironmentService = options.projectEnvironmentService
    this.settingsService = options.settingsService
    this.supervisor = options.supervisor
    this.logger = options.logger
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.catalogOverride = options.catalog
    this.fetchFn = options.fetchFn ?? fetch
    this.extractZipFn =
      options.extractZipFn ??
      ((zipPath, destinationDir, signal) =>
        extractZipWithTar(zipPath, destinationDir, signal, this.env, this.platform))
    this.openExternal = options.openExternal
    this.openPath = options.openPath
    this.emitProgress = options.emitProgress
  }

  private getCatalog(): ToolCatalog {
    return this.catalogOverride ?? loadToolCatalog(this.env)
  }

  async cancel(operationId?: string): Promise<void> {
    const active = this.activeOperation
    if (!active) {
      return
    }
    if (operationId && active.id !== operationId) {
      return
    }
    active.controller.abort()
    await this.supervisor.terminate(SETUP_PROCESS_ID).catch(() => undefined)
    for (const tempPath of active.tempPaths) {
      await rm(tempPath, { recursive: true, force: true }).catch(() => undefined)
    }
    this.emit({
      operationId: active.id,
      toolId: active.toolId,
      phase: 'cancelled',
      message: 'Installation cancelled.',
      percent: null,
      bytesDownloaded: null,
      bytesTotal: null,
      logLine: 'Cancelled by user.'
    })
  }

  private emit(event: SetupProgressEvent): void {
    try {
      this.emitProgress?.(event)
    } catch {
      // Progress delivery is best-effort.
    }
  }

  private async runExclusive<T>(
    toolId: string,
    fn: (op: {
      id: string
      signal: AbortSignal
      trackTemp: (targetPath: string) => void
      progress: (partial: Omit<SetupProgressEvent, 'operationId' | 'toolId'>) => void
    }) => Promise<T>
  ): Promise<T> {
    if (this.activeOperation) {
      throw new Error(
        `Another setup operation is already running (${this.activeOperation.toolId}). Wait for it to finish or cancel it first.`
      )
    }
    const id = randomUUID()
    const controller = new AbortController()
    const tempPaths: string[] = []
    this.activeOperation = { id, toolId, controller, tempPaths }
    try {
      return await fn({
        id,
        signal: controller.signal,
        trackTemp: (targetPath) => tempPaths.push(targetPath),
        progress: (partial) =>
          this.emit({ operationId: id, toolId, ...partial })
      })
    } finally {
      for (const tempPath of tempPaths) {
        await rm(tempPath, { recursive: true, force: true }).catch(() => undefined)
      }
      if (this.activeOperation?.id === id) {
        this.activeOperation = null
      }
    }
  }

  private async finalizeResult(
    toolId: string,
    ok: boolean,
    message: string | null,
    guidance: string[] = [],
    cancelled = false
  ): Promise<SetupInstallResult> {
    this.projectEnvironmentService?.invalidate()
    const machine: MachineEnvironmentStatus = await this.machineService.scan(true)
    const entry = machine.tools.find((tool) => tool.id === toolId)
    return {
      ok,
      cancelled: cancelled || undefined,
      toolId,
      version: entry?.version ?? null,
      path: entry?.path ?? null,
      message,
      guidance,
      machine
    }
  }

  async installTool(request: SetupInstallToolRequest): Promise<SetupInstallResult> {
    const toolId = request.toolId
    return this.runExclusive(toolId, async (op) => {
      try {
        if (toolId === 'rojo-plugin') {
          op.progress({
            phase: 'installing',
            message: 'Installing Rojo Studio plugin…',
            percent: null,
            bytesDownloaded: null,
            bytesTotal: null,
            logLine: 'Running rojo plugin install…'
          })
          const outcome = await this.toolchainService.installRojoPlugin(request.projectDir, {
            onOutput: (line) =>
              op.progress({
                phase: 'installing',
                message: 'Installing Rojo Studio plugin…',
                percent: null,
                bytesDownloaded: null,
                bytesTotal: null,
                logLine: line
              })
          })
          if (!outcome.ok) {
            op.progress({
              phase: 'failed',
              message: outcome.error ?? 'Could not install Rojo Studio plugin.',
              percent: null,
              bytesDownloaded: null,
              bytesTotal: null,
              logLine: outcome.error
            })
            return this.finalizeResult(
              toolId,
              false,
              outcome.error,
              outcome.guidance
            )
          }
          op.progress({
            phase: 'completed',
            message: 'Rojo Studio plugin installed.',
            percent: 100,
            bytesDownloaded: null,
            bytesTotal: null,
            logLine: outcome.plugin.path ? `Installed at ${outcome.plugin.path}` : null
          })
          const rojoVersion = (await this.machineService.scan(true)).tools.find(
            (t) => t.id === 'rojo'
          )?.version
          if (rojoVersion) {
            this.settingsService?.setRojoPluginSyncedVersion(rojoVersion)
          }
          return this.finalizeResult(toolId, true, 'Rojo Studio plugin installed.')
        }

        if (toolId === 'studio') {
          const wingetAvailable = Boolean(
            findOnPath(this.env, 'winget', this.platform)
          )
          const useWinget =
            request.method === 'winget' ||
            (request.method === undefined && wingetAvailable)
          if (useWinget) {
            const result = await this.installWithWinget('Roblox.RobloxStudio', op)
            if (!result.ok) {
              return this.finalizeResult(
                'studio',
                false,
                result.error,
                [
                  'Try "Download & Run Installer" instead, or run "winget install --id Roblox.RobloxStudio" in a terminal.'
                ],
                result.cancelled
              )
            }
            const verified = await this.finalizeResult(
              'studio',
              true,
              'Roblox Studio installed via winget.'
            )
            op.progress({
              phase: 'completed',
              message: 'Roblox Studio installed via winget.',
              percent: 100,
              bytesDownloaded: null,
              bytesTotal: null,
              logLine: 'Roblox Studio installation completed.'
            })
            return verified
          }
          const launchResult = await this.downloadAndLaunchStudioInstaller(op)
          return this.finalizeResult('studio', launchResult.launched, launchResult.message)
        }

        if (request.method === 'winget' && (toolId === 'git' || toolId === 'gh' || toolId === 'rokit')) {
          const packageId =
            toolId === 'git'
              ? 'Git.Git'
              : toolId === 'gh'
                ? 'GitHub.cli'
                : 'Rojo.Rokit'
          const label =
            toolId === 'git' ? 'Git' : toolId === 'gh' ? 'GitHub CLI' : 'Rokit'
          const result = await this.installWithWinget(packageId, op)
          if (!result.ok) {
            return this.finalizeResult(
              toolId,
              false,
              result.error,
              [
                `Retry with portable ${label} or run "winget install --id ${packageId}" in a terminal.`
              ],
              result.cancelled
            )
          }
          return this.finalizeResult(
            toolId,
            true,
            `${label} installed via winget.`
          )
        }

        const catalog = this.getCatalog()
        const entry = catalog.tools[toolId]
        const tempZip = path.join(os.tmpdir(), `placewright-${toolId}-${randomUUID()}.zip`)
        op.trackTemp(tempZip)

        await this.downloadFile(
          entry.url,
          tempZip,
          catalog.allowLocalhostHttp,
          op,
          entry.sha256
        )

        const stagingDir = path.join(
          toolId === 'rokit'
            ? os.tmpdir()
            : getManagedToolsDir(this.env, this.platform),
          toolId === 'rokit'
            ? `placewright-rokit-stage-${randomUUID()}`
            : `.staging-${toolId}-${randomUUID()}`
        )
        op.trackTemp(stagingDir)
        await mkdir(path.dirname(stagingDir), { recursive: true })

        op.progress({
          phase: 'extracting',
          message: `Extracting ${toolId} archive…`,
          percent: null,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: `Extracting ${path.basename(tempZip)}…`
        })
        await this.extractZipFn(tempZip, stagingDir, op.signal)

        if (op.signal.aborted) {
          throw new Error('Installation cancelled.')
        }

        this.assertExpectedFiles(stagingDir, entry)

        if (toolId === 'rokit') {
          const rokitExe = path.join(stagingDir, ...entry.verifyRelativePaths[0].split('/'))
          op.progress({
            phase: 'installing',
            message: 'Running Rokit self-install…',
            percent: null,
            bytesDownloaded: null,
            bytesTotal: null,
            logLine: 'Running rokit self-install…'
          })
          const installResult = await this.toolchainService.selfInstallRokit(rokitExe, {
            rokitHome: request.rokitHome,
            onOutput: (line) =>
              op.progress({
                phase: 'installing',
                message: 'Running Rokit self-install…',
                percent: null,
                bytesDownloaded: null,
                bytesTotal: null,
                logLine: line
              })
          })
          if (!installResult.ok) {
            throw new Error(
              `Rokit self-install failed: ${
                installResult.stderr.trim() ||
                installResult.stdout.trim() ||
                installResult.error ||
                `exit code ${installResult.code}`
              }`
            )
          }
        } else {
          const targetDir = path.join(getManagedToolsDir(this.env, this.platform), toolId)
          await this.atomicSwapDirectory(stagingDir, targetDir)
        }

        op.progress({
          phase: 'verifying-install',
          message: `Verifying ${toolId}…`,
          percent: 95,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: `Verifying ${toolId} installation…`
        })
        const finalResult = await this.finalizeResult(
          toolId,
          true,
          `${toolId === 'git' ? 'Portable MinGit' : toolId === 'gh' ? 'GitHub CLI' : 'Rokit'} installed successfully.`
        )
        const installedTool = finalResult.machine.tools.find((item) => item.id === toolId)
        if (installedTool?.status !== 'ready') {
          const msg =
            installedTool?.message ?? `${toolId} was extracted, but verification failed.`
          op.progress({
            phase: 'failed',
            message: msg,
            percent: null,
            bytesDownloaded: null,
            bytesTotal: null,
            logLine: msg
          })
          return {
            ...finalResult,
            ok: false,
            message: msg,
            guidance: installedTool?.guidance ?? []
          }
        }
        op.progress({
          phase: 'completed',
          message: `${installedTool.name} is ready.`,
          percent: 100,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: installedTool.path ? `Ready at ${installedTool.path}` : null
        })
        this.logger.info('Setup tool installed', {
          toolId,
          version: installedTool.version,
          path: installedTool.path
        })
        return finalResult
      } catch (error) {
        const cancelled = isAbortError(error, op.signal)
        const message = cancelled ? 'Installation cancelled.' : errorMessage(error)
        op.progress({
          phase: cancelled ? 'cancelled' : 'failed',
          message,
          percent: null,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: message
        })
        this.logger.warn('Setup tool install failed', { toolId, cancelled, error: message })
        return this.finalizeResult(toolId, false, message, [], cancelled)
      }
    })
  }

  async installRokitTools(
    request: SetupInstallRokitToolsRequest
  ): Promise<SetupInstallResult> {
    if (!request.trustApproved) {
      const machine = await this.machineService.scan(false)
      return {
        ok: false,
        toolId: 'rokit-tools',
        version: null,
        path: null,
        message: 'Explicit trust approval is required before installing Rokit tools.',
        guidance: ['Review the official tool repositories and confirm trust first.'],
        machine
      }
    }
    const validTools = [...new Set(request.tools)].filter((tool) =>
      (SETUP_ROKIT_TOOL_IDS as readonly string[]).includes(tool)
    )
    if (validTools.length === 0) {
      const machine = await this.machineService.scan(false)
      return {
        ok: true,
        toolId: 'rokit-tools',
        version: null,
        path: null,
        message: 'No Rokit tools selected.',
        guidance: [],
        machine
      }
    }

    return this.runExclusive('rokit-tools', async (op) => {
      try {
        const result = await this.toolchainService.installGlobalTools(validTools, {
          trustApproved: true,
          onToolStart: (tool, index, total) => {
            op.progress({
              phase: 'installing',
              message: `Installing ${tool} (${index + 1}/${total})…`,
              percent: Math.round((index / total) * 100),
              bytesDownloaded: null,
              bytesTotal: null,
              logLine: `Preparing ${tool}…`
            })
          },
          onOutput: (line) =>
            op.progress({
              phase: 'installing',
              message: 'Installing Roblox toolchain via Rokit…',
              percent: null,
              bytesDownloaded: null,
              bytesTotal: null,
              logLine: line
            })
        })
        if (op.signal.aborted) {
          throw new Error('Installation cancelled.')
        }
        if (!result.ok) {
          op.progress({
            phase: 'failed',
            message: result.error ?? 'Failed to install Rokit tools.',
            percent: null,
            bytesDownloaded: null,
            bytesTotal: null,
            logLine: result.error
          })
          return this.finalizeResult('rokit-tools', false, result.error, result.guidance)
        }
        op.progress({
          phase: 'completed',
          message: `Installed ${result.installed.join(', ')}.`,
          percent: 100,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: `Ready: ${result.installed.join(', ')}`
        })
        if (result.installed.includes('rojo')) {
          await this.syncRojoPluginIfNeeded().catch((syncErr: unknown) => {
            this.logger.warn('Auto-sync Rojo plugin failed after Rokit install', {
              error: errorMessage(syncErr)
            })
          })
        }
        return this.finalizeResult(
          'rokit-tools',
          true,
          `Installed ${result.installed.join(', ')}.`
        )
      } catch (error) {
        const cancelled = isAbortError(error, op.signal)
        const message = cancelled ? 'Installation cancelled.' : errorMessage(error)
        op.progress({
          phase: cancelled ? 'cancelled' : 'failed',
          message,
          percent: null,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: message
        })
        return this.finalizeResult('rokit-tools', false, message, [], cancelled)
      }
    })
  }

  async installRojoPlugin(projectDir?: string): Promise<SetupInstallResult> {
    return this.installTool({ toolId: 'rojo-plugin', projectDir })
  }

  async syncRojoPluginIfNeeded(projectDir?: string): Promise<{
    synced: boolean
    version: string | null
    message: string
  }> {
    const machine = await this.machineService.scan(false)
    const studioReady = machine.studio.installed
    const rojoTool = machine.tools.find((t) => t.id === 'rojo')
    if (!studioReady || rojoTool?.status !== 'ready') {
      return {
        synced: false,
        version: rojoTool?.version ?? null,
        message: 'Studio or Rojo CLI is not ready yet; skipped plugin sync.'
      }
    }
    const pluginStatus = detectRojoPlugin(this.env, this.platform)
    const currentRojoVersion = rojoTool.version ?? ''
    const lastSyncedVersion = this.settingsService?.getRojoPluginSyncedVersion() ?? ''
    const needsSync =
      !pluginStatus.installed ||
      (Boolean(currentRojoVersion) && currentRojoVersion !== lastSyncedVersion)
    if (!needsSync) {
      return {
        synced: false,
        version: currentRojoVersion || null,
        message: `Rojo Studio plugin is already synced (v${currentRojoVersion || 'installed'}).`
      }
    }
    const outcome = await this.toolchainService.installRojoPlugin(projectDir)
    if (!outcome.ok) {
      return {
        synced: false,
        version: currentRojoVersion || null,
        message: outcome.error ?? 'Could not auto-sync Rojo Studio plugin.'
      }
    }
    if (currentRojoVersion) {
      this.settingsService?.setRojoPluginSyncedVersion(currentRojoVersion)
    }
    return {
      synced: true,
      version: currentRojoVersion || null,
      message: `Synced Rojo Studio plugin cleanly for Rojo v${currentRojoVersion || 'latest'}.`
    }
  }

  async getNodeRuntimeStatus(): Promise<NodeRuntimeStatus> {
    const wingetAvailable = Boolean(findOnPath(this.env, 'winget', this.platform))
    const fallbackDirs =
      this.platform === 'win32'
        ? [
            path.join(
              getEnv(this.env, 'ProgramFiles') ?? 'C:\\Program Files',
              'nodejs'
            )
          ]
        : ['/usr/local/bin', '/opt/homebrew/bin']
    let nodePath = findOnPath(this.env, 'node', this.platform)
    if (!nodePath) {
      for (const dir of fallbackDirs) {
        const candidate = path.join(dir, this.platform === 'win32' ? 'node.exe' : 'node')
        if (isFile(candidate)) {
          nodePath = candidate
          break
        }
      }
    }
    let npmPath = findOnPath(this.env, 'npm', this.platform)
    if (!npmPath && nodePath) {
      const sibling = path.join(
        path.dirname(nodePath),
        this.platform === 'win32' ? 'npm.cmd' : 'npm'
      )
      if (isFile(sibling)) {
        npmPath = sibling
      }
    }
    if (!nodePath) {
      return {
        installed: false,
        nodePath: null,
        npmPath: null,
        version: null,
        wingetAvailable
      }
    }
    const ver = await captureCommand(nodePath, ['--version'], {
      timeoutMs: 8000
    }).catch(() => null)
    const raw = ver ? stripAnsi(`${ver.stdout}\n${ver.stderr}`).trim() : ''
    const match = /v?(\d+\.\d+\.\d+)/.exec(raw)
    return {
      installed: Boolean(nodePath && npmPath),
      nodePath,
      npmPath,
      version: match?.[1] ?? (raw || null),
      wingetAvailable
    }
  }

  async installNodeJs(): Promise<SetupInstallResult> {
    return this.runExclusive('node', async (op) => {
      try {
        const result = await this.installWithWinget('OpenJS.NodeJS.LTS', op)
        if (!result.ok) {
          return this.finalizeResult(
            'node',
            false,
            result.error,
            ['Install Node.js LTS from https://nodejs.org/ or run "winget install --id OpenJS.NodeJS.LTS".'],
            result.cancelled
          )
        }
        op.progress({
          phase: 'completed',
          message: 'Node.js LTS installed via winget.',
          percent: 100,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: 'Node.js LTS installation completed.'
        })
        return this.finalizeResult('node', true, 'Node.js LTS installed via winget.')
      } catch (error) {
        const cancelled = isAbortError(error, op.signal)
        return this.finalizeResult(
          'node',
          false,
          cancelled ? 'Installation cancelled.' : errorMessage(error),
          [],
          cancelled
        )
      }
    })
  }

  async launchStudioInstaller(
    mode: SetupStudioLaunchMode
  ): Promise<SetupStudioLaunchResult> {
    if (mode === 'open-browser') {
      if (!this.openExternal) {
        throw new Error('External browser launcher is not available.')
      }
      await this.openExternal(ROBLOX_CREATOR_HUB_URL)
      return {
        launched: true,
        message: 'Opened Roblox Creator Hub in your browser.'
      }
    }

    if (mode === 'winget') {
      const result = await this.installTool({ toolId: 'studio', method: 'winget' })
      return {
        launched: result.ok,
        message:
          result.message ??
          (result.ok
            ? 'Roblox Studio installed via winget.'
            : 'Could not install Roblox Studio via winget.')
      }
    }

    return this.runExclusive('studio', async (op) =>
      this.downloadAndLaunchStudioInstaller(op)
    )
  }

  private async downloadAndLaunchStudioInstaller(op: {
    signal: AbortSignal
    progress: (partial: Omit<SetupProgressEvent, 'operationId' | 'toolId'>) => void
  }): Promise<SetupStudioLaunchResult> {
    const catalog = this.getCatalog()
    const installerPath = path.join(
      os.tmpdir(),
      `Placewright-RobloxStudioInstaller-${randomUUID()}.exe`
    )
    await this.downloadFile(
      catalog.studioInstallerUrl,
      installerPath,
      catalog.allowLocalhostHttp,
      op,
      null
    )
    const header = readFileSync(installerPath).subarray(0, 2)
    if (header.length < 2 || header[0] !== 0x4d || header[1] !== 0x5a) {
      await rm(installerPath, { force: true }).catch(() => undefined)
      throw new Error('Downloaded Roblox Studio installer is not a valid Windows executable.')
    }
    if (!this.openPath) {
      throw new Error('Installer launcher is not available.')
    }
    const openError = await this.openPath(installerPath)
    if (openError) {
      throw new Error(`Could not launch Roblox Studio installer: ${openError}`)
    }
    op.progress({
      phase: 'completed',
      message: 'Roblox Studio installer launched.',
      percent: 100,
      bytesDownloaded: null,
      bytesTotal: null,
      logLine: 'Complete the Roblox Studio installer window; Placewright will detect it automatically.'
    })
    return {
      launched: true,
      message:
        'Roblox Studio installer launched. Finish installing and open Studio once so Placewright detects StudioMCP.exe.'
    }
  }

  private assertExpectedFiles(stagingDir: string, entry: ToolCatalogEntry): void {
    for (const rel of entry.verifyRelativePaths) {
      const fullPath = path.join(stagingDir, ...rel.split('/'))
      if (!isFile(fullPath)) {
        throw new Error(
          `Archive for ${entry.id} is missing expected file: ${rel}`
        )
      }
    }
  }

  private async atomicSwapDirectory(
    stagingDir: string,
    targetDir: string
  ): Promise<void> {
    const parent = path.dirname(targetDir)
    await mkdir(parent, { recursive: true })
    const backupDir = path.join(parent, `.backup-${path.basename(targetDir)}-${randomUUID()}`)
    const hadTarget = existsSync(targetDir)
    if (hadTarget) {
      await rename(targetDir, backupDir)
    }
    try {
      await rename(stagingDir, targetDir)
    } catch (error) {
      if (hadTarget && existsSync(backupDir)) {
        await rename(backupDir, targetDir).catch(() => undefined)
      }
      throw error
    }
    if (hadTarget) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async installWithWinget(
    packageId: string,
    op: {
      signal: AbortSignal
      progress: (partial: Omit<SetupProgressEvent, 'operationId' | 'toolId'>) => void
    }
  ): Promise<{ ok: boolean; cancelled: boolean; error: string | null }> {
    const wingetPath = findOnPath(this.env, 'winget', this.platform)
    if (!wingetPath) {
      return {
        ok: false,
        cancelled: false,
        error: 'winget was not found on this machine.'
      }
    }
    op.progress({
      phase: 'installing',
      message: `Installing ${packageId} via winget…`,
      percent: null,
      bytesDownloaded: null,
      bytesTotal: null,
      logLine: `winget install --id ${packageId}`
    })
    const args = [
      'install',
      '--id',
      packageId,
      '-e',
      '--source',
      'winget',
      '--accept-package-agreements',
      '--accept-source-agreements'
    ]
    const invocation = buildCommandInvocation(wingetPath, args)
    const child = this.supervisor.spawn(
      SETUP_PROCESS_ID,
      invocation,
      {
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        ...(invocation.windowsVerbatimArguments
          ? { windowsVerbatimArguments: true }
          : {})
      }
    )
    let tail = ''
    const onChunk = (chunk: Buffer | string): void => {
      const text = stripAnsi(String(chunk))
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        tail = line
        op.progress({
          phase: 'installing',
          message: `Installing ${packageId} via winget…`,
          percent: null,
          bytesDownloaded: null,
          bytesTotal: null,
          logLine: line
        })
      }
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null))
      child.once('close', (code) => resolve(code))
    })

    if (op.signal.aborted) {
      return { ok: false, cancelled: true, error: 'Installation cancelled.' }
    }
    if (exitCode !== 0) {
      return {
        ok: false,
        cancelled: false,
        error: `winget exited with code ${exitCode ?? 'unknown'}${tail ? `: ${tail}` : '.'}`
      }
    }
    return { ok: true, cancelled: false, error: null }
  }

  private async downloadFile(
    rawUrl: string,
    destinationPath: string,
    allowLocalhostHttp: boolean,
    op: {
      signal: AbortSignal
      progress: (partial: Omit<SetupProgressEvent, 'operationId' | 'toolId'>) => void
    },
    expectedSha256: string | null
  ): Promise<void> {
    let currentUrl = validateDownloadUrl(rawUrl, allowLocalhostHttp)
    let response: Response | null = null

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (op.signal.aborted) {
        throw new Error('Installation cancelled.')
      }
      op.progress({
        phase: 'downloading',
        message: `Connecting to ${currentUrl.hostname}…`,
        percent: 0,
        bytesDownloaded: 0,
        bytesTotal: null,
        logLine: `Downloading ${currentUrl.pathname.split('/').pop() ?? currentUrl.hostname}…`
      })
      const candidate = await this.fetchFn(currentUrl.toString(), {
        redirect: 'manual',
        signal: op.signal
      })
      if (
        candidate.status >= 300 &&
        candidate.status < 400 &&
        candidate.headers.get('location')
      ) {
        const location = candidate.headers.get('location')!
        const nextUrl = new URL(location, currentUrl).toString()
        currentUrl = validateDownloadUrl(nextUrl, allowLocalhostHttp)
        continue
      }
      response = candidate
      break
    }

    if (!response) {
      throw new Error('Too many redirects while downloading.')
    }
    if (!response.ok) {
      throw new Error(`Download failed with HTTP ${response.status} ${response.statusText}.`)
    }
    if (!response.body) {
      throw new Error('Download response did not include a body.')
    }

    const contentLengthHeader = response.headers.get('content-length')
    const totalBytes =
      contentLengthHeader && Number.isFinite(Number(contentLengthHeader))
        ? Math.max(0, Math.trunc(Number(contentLengthHeader)))
        : null
    if (totalBytes !== null && totalBytes > MAX_DOWNLOAD_BYTES) {
      throw new Error(`Download exceeds the maximum allowed size (${MAX_DOWNLOAD_BYTES} bytes).`)
    }

    await mkdir(path.dirname(destinationPath), { recursive: true })
    const hash = createHash('sha256')
    const writer = createWriteStream(destinationPath)
    const readable = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>)

    let bytesDownloaded = 0
    let lastEmit = 0

    try {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          readable.destroy(new Error('Installation cancelled.'))
          writer.destroy(new Error('Installation cancelled.'))
        }
        op.signal.addEventListener('abort', onAbort, { once: true })

        const cleanup = (): void => {
          op.signal.removeEventListener('abort', onAbort)
        }

        readable.on('data', (chunk: Buffer | Uint8Array) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          bytesDownloaded += buf.length
          if (bytesDownloaded > MAX_DOWNLOAD_BYTES) {
            readable.destroy(new Error('Download exceeds the maximum allowed size.'))
            return
          }
          hash.update(buf)
          const now = Date.now()
          if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
            lastEmit = now
            const percent =
              totalBytes && totalBytes > 0
                ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100))
                : null
            op.progress({
              phase: 'downloading',
              message:
                percent !== null
                  ? `Downloading… ${percent}%`
                  : `Downloading… ${(bytesDownloaded / (1024 * 1024)).toFixed(1)} MB`,
              percent,
              bytesDownloaded,
              bytesTotal: totalBytes,
              logLine: null
            })
          }
        })

        readable.once('error', (error) => {
          cleanup()
          writer.destroy()
          reject(error)
        })
        writer.once('error', (error) => {
          cleanup()
          readable.destroy()
          reject(error)
        })
        writer.once('finish', () => {
          cleanup()
          resolve()
        })
        readable.pipe(writer)
      })
    } catch (error) {
      await rm(destinationPath, { force: true }).catch(() => undefined)
      throw error
    }

    if (expectedSha256) {
      op.progress({
        phase: 'verifying',
        message: 'Verifying SHA-256 checksum…',
        percent: 100,
        bytesDownloaded,
        bytesTotal: totalBytes ?? bytesDownloaded,
        logLine: 'Verifying download checksum…'
      })
      const actual = hash.digest('hex').toLowerCase()
      const expected = expectedSha256.trim().toLowerCase()
      if (actual !== expected) {
        await rm(destinationPath, { force: true }).catch(() => undefined)
        throw new Error(
          `Checksum mismatch for download (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`
        )
      }
      op.progress({
        phase: 'verifying',
        message: 'Checksum verified.',
        percent: 100,
        bytesDownloaded,
        bytesTotal: totalBytes ?? bytesDownloaded,
        logLine: `SHA-256 verified (${actual.slice(0, 12)}…).`
      })
    }
  }
}
