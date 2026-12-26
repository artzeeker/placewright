import { existsSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import {
  IPC_CHANNELS,
  isAgentId,
  isProjectEnvironmentToolId,
  isProjectInitFileId,
  isSetupInstallableToolId,
  isSetupRokitToolId,
  type AcpProbeResult,
  type AgentId,
  type AgentDetection,
  type AppInfo,
  type AppUpdateStatus,
  type ChatExportResult,
  type FileNode,
  type FileSearchResult,
  type FileWriteOptions,
  type GitBranchesResult,
  type GitCloneResult,
  type GitCommitOptions,
  type GitCommitDetail,
  type GitHubPublishInput,
  type GitHubPublishResult,
  type GitHubPullRequestInput,
  type GitHubPullRequestResult,
  type GitHubStatusResult,
  type GitHistory,
  type GitOperationResult,
  type GitRemotesResult,
  type GitStashEntry,
  type GitStatusResult,
  type GitWorkingTreeDiff,
  type MachineEnvironmentStatus,
  type McpProbeResult,
  type McpServerInput,
  type McpServerView,
  type OnboardingState,
  type PermissionAuditEntry,
  type ProjectChangesEntry,
  type ProjectEnvironmentSetupResult,
  type ProjectEnvironmentStatus,
  type ProjectEnvironmentToolId,
  type ProjectFeatureId,
  type ProjectFileTree,
  type ProjectInitFileId,
  type ProjectInitInspection,
  type ProjectInitRequest,
  type ProjectInitResult,
  type AiCommitDraft,
  type AiCommitExecuteRequest,
  type SceneOpenStudioResult,
  type SceneSyncStatus,
  type SavedFile,
  type SeleneLintResult,
  type SetupInstallResult,
  type SetupInstallRokitToolsRequest,
  type SetupInstallToolRequest,
  type SetupRokitToolId,
  type SetupStudioLaunchMode,
  type SetupStudioLaunchResult,
  type ToolchainPinsSnapshot,
  type ToolchainUpdateCheck,
  type ToolchainUpdateResult,
  type StudioCockpitStatus,
  type StudioConsoleResult,
  type StudioSaveScreenshotResult,
  type StudioScreenshotResult,
  type StyLuaFormatResult,
  type TextFileContent,
  type ChangesPart,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type IpcResult,
  type Project,
  type ScaffoldCreateResult,
  type ScaffoldPreflight,
  type Settings
} from '@shared/contracts'
import type { ProjectService } from '../projects/projectService'
import type { SettingsService } from '../settings/settingsService'
import type { AgentService } from '../agents/agentService'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { redactText, type Logger } from '../logging/logger'
import { probeAcpConnection } from '../acp/probeAcp'
import type { ChatService } from '../chat/chatService'
import type { ScaffoldService } from '../scaffold/scaffoldService'
import { parseScaffoldCreateRequest } from '../scaffold/scaffoldService'
import type { FilesService } from '../files/filesService'
import type { ProjectFileWatcher } from '../files/fileWatcher'
import type { GitService } from '../git/gitService'
import type { ToolchainService } from '../scaffold/toolchainService'
import type { StudioService } from '../studio/studioService'
import type { ProjectEnvironmentService } from '../environment/projectEnvironmentService'
import type { MachineEnvironmentService } from '../setup/machineEnvironmentService'
import type { ToolInstallerService } from '../setup/toolInstallerService'
import type { ProjectInitService } from '../setup/projectInitService'
import type { ToolchainUpdateService } from '../setup/toolchainUpdateService'
import type { AiCommitService } from '../git/aiCommitService'
import type { SceneSyncService } from '../studio/sceneSyncService'
import type { AutoUpdateService } from '../updater/autoUpdateService'
import type { McpService } from '../mcp/mcpService'
import {
  detectRojoPlugin,
  getDefaultProjectsDir,
  getManagedToolsDir
} from '../setup/managedPaths'

export interface SetupServices {
  machineEnvironmentService: MachineEnvironmentService
  toolInstallerService: ToolInstallerService
  projectInitService: ProjectInitService
}

export interface IpcServices {
  appInfo: () => AppInfo
  projectService: ProjectService
  settingsService: SettingsService
  agentService: AgentService
  supervisor: ProcessSupervisor
  logger: Logger
  defaultProbeCwd: string
  chatService: ChatService
  scaffoldService: ScaffoldService
  filesService: FilesService
  gitService: GitService
  studioService: StudioService
  environmentService?: ProjectEnvironmentService
  setupServices?: SetupServices
  toolchainUpdateService?: ToolchainUpdateService
  aiCommitService?: AiCommitService
  sceneSyncService?: SceneSyncService
  autoUpdateService?: AutoUpdateService
  mcpService?: McpService
  toolchainService?: ToolchainService
  fileWatcher?: ProjectFileWatcher
  setUnsavedChanges?: (dirty: boolean) => void
  isShuttingDown?: () => boolean
}

interface HandleOptions {
  mutating?: boolean
}

const SHUTTING_DOWN_MESSAGE = 'Placewright is shutting down.'
const FOLDER_PICKER_REQUIRED_MESSAGE =
  'Folder must be selected using the native folder picker.'
const MAX_SCREENSHOT_BYTES = 25 * 1024 * 1024
const MAX_SCREENSHOT_DATA_URL_CHARS = 40_000_000
const SCREENSHOT_DATA_URL_PATTERN =
  /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i
const ENVIRONMENT_INSTALL_URLS: Record<ProjectEnvironmentToolId, string | null> = {
  rokit: 'https://github.com/rojo-rbx/rokit',
  rojo: 'https://github.com/rojo-rbx/rojo',
  'rojo-plugin': null,
  wally: 'https://github.com/UpliftGames/wally',
  selene: 'https://github.com/Kampfkarren/selene',
  stylua: 'https://github.com/JohnnyMorganz/StyLua',
  lune: 'https://github.com/lune-org/lune',
  git: 'https://git-scm.com/download/win',
  gh: 'https://cli.github.com/',
  agent: null,
  studio: 'https://create.roblox.com/'
}

const ONBOARDING_SCHEMA_VERSION = 1

function sanitizeExportFileName(rawTitle: unknown): string {
  const fallback = `placewright-chat-${Date.now()}.md`
  if (typeof rawTitle !== 'string') {
    return fallback
  }
  const leaf = rawTitle.split(/[\\/]/).pop() ?? ''
  const cleaned = leaf
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  return `${cleaned.slice(0, 80)}.md`
}

const SCREENSHOT_FORMATS: Record<
  string,
  { extension: string; extensions: string[]; name: string }
> = {
  'image/png': { extension: 'png', extensions: ['png'], name: 'PNG image' },
  'image/jpeg': {
    extension: 'jpg',
    extensions: ['jpg', 'jpeg'],
    name: 'JPEG image'
  },
  'image/webp': {
    extension: 'webp',
    extensions: ['webp'],
    name: 'WebP image'
  },
  'image/gif': { extension: 'gif', extensions: ['gif'], name: 'GIF image' }
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  if (typeof error === 'string' && error.trim() !== '') {
    return error
  }
  return 'Unexpected error.'
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} is required.`)
  }
  return value
}

function normalizeFolderPath(folderPath: string): string {
  const resolved = path.resolve(folderPath.trim())
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function parseFileWriteOptions(value: unknown): FileWriteOptions {
  if (value === undefined) {
    return {}
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('File write options must be an object.')
  }
  const record = value as Record<string, unknown>
  if (record.expectedModifiedAt === undefined) {
    return {}
  }
  if (
    typeof record.expectedModifiedAt !== 'string' ||
    record.expectedModifiedAt.trim() === ''
  ) {
    throw new Error('expectedModifiedAt must be a non-empty string.')
  }
  if (record.expectedModifiedAt.length > 128) {
    throw new Error('expectedModifiedAt is too long.')
  }
  return { expectedModifiedAt: record.expectedModifiedAt }
}

function detectScreenshotMime(buffer: Buffer): string | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return 'image/gif'
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function parseScreenshotDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  if (dataUrl.length > MAX_SCREENSHOT_DATA_URL_CHARS) {
    throw new Error('Screenshot is too large (max 25 MB).')
  }
  const match = SCREENSHOT_DATA_URL_PATTERN.exec(dataUrl)
  if (!match) {
    throw new Error('Screenshot must be a base64 PNG, JPEG, WebP, or GIF image.')
  }
  const mime = match[1].toLowerCase()
  const payload = match[2].replace(/\s+/g, '')
  if (
    payload.length === 0 ||
    payload.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  ) {
    throw new Error('Screenshot contains invalid base64 data.')
  }
  const buffer = Buffer.from(payload, 'base64')
  if (buffer.length <= 8) {
    throw new Error('Screenshot image data is too small.')
  }
  if (buffer.length > MAX_SCREENSHOT_BYTES) {
    throw new Error('Screenshot is too large (max 25 MB).')
  }
  const detected = detectScreenshotMime(buffer)
  if (!detected) {
    throw new Error('Screenshot image data is not a valid PNG, JPEG, WebP, or GIF.')
  }
  if (detected !== mime) {
    throw new Error('Screenshot image data does not match its declared type.')
  }
  return { mime, buffer }
}

function sanitizeScreenshotName(suggestedName: unknown, extension: string): string {
  const fallback = `placewright-screenshot-${Date.now()}.${extension}`
  if (typeof suggestedName !== 'string') {
    return fallback
  }
  const leaf = suggestedName.split(/[\\/]/).pop() ?? ''
  const cleaned = leaf
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  const lastDot = cleaned.lastIndexOf('.')
  const base = (lastDot > 0 ? cleaned.slice(0, lastDot) : cleaned)
    .replace(/[. ]+$/g, '')
    .trim()
  if (base === '') {
    return fallback
  }
  return `${base.slice(0, 120)}.${extension}`
}

function handle<T>(
  services: IpcServices,
  channel: string,
  handler: (...args: unknown[]) => T | Promise<T>,
  options: HandleOptions = {}
): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<IpcResult<T>> => {
    try {
      if (options.mutating && services.isShuttingDown?.()) {
        throw new Error(SHUTTING_DOWN_MESSAGE)
      }
      return { ok: true, value: await handler(...args) }
    } catch (error) {
      const message = redactText(toErrorMessage(error))
      services.logger.warn('IPC handler failed', { channel, error: message })
      return { ok: false, error: message }
    }
  })
}

function requireAgentId(value: unknown): AgentId {
  if (typeof value !== 'string' || !isAgentId(value)) {
    throw new Error('Unknown agent id.')
  }
  return value
}

async function detectAgent(
  services: IpcServices,
  agentId: AgentId
): Promise<AgentDetection> {
  const overridePath = services.settingsService.getAgentOverridePath(agentId)
  return services.agentService.detect(agentId, overridePath)
}

async function environmentGate(
  services: IpcServices,
  projectId: string,
  featureId: ProjectFeatureId
) {
  if (!services.environmentService) {
    return null
  }
  const status = await services.environmentService.status(projectId)
  return status.features.find((feature) => feature.id === featureId) ?? null
}

export function registerIpcHandlers(services: IpcServices): void {
  const approvedFolders = new Set<string>()

  const approveFolder = (folderPath: string): void => {
    approvedFolders.add(normalizeFolderPath(folderPath))
  }

  const isFolderApproved = (folderPath: string): boolean =>
    approvedFolders.has(normalizeFolderPath(folderPath))

  const isRegisteredFolder = async (folderPath: string): Promise<boolean> => {
    const target = normalizeFolderPath(folderPath)
    let projects: Project[]
    if (typeof services.projectService.listAsync === 'function') {
      projects = (await services.projectService.listAsync()) ?? []
    } else {
      projects = services.projectService.list() ?? []
    }
    return projects.some((project) => normalizeFolderPath(project.path) === target)
  }

  const requireActiveProject = (projectId: unknown): Project => {
    const id = requireString(projectId, 'Project id')
    const project = services.projectService.findById(id)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  handle<AppInfo>(services, IPC_CHANNELS.appInfo, () => services.appInfo())

  handle<void>(
    services,
    IPC_CHANNELS.appSetUnsavedChanges,
    (dirty) => {
      if (typeof dirty !== 'boolean') {
        throw new Error('dirty must be a boolean.')
      }
      services.setUnsavedChanges?.(dirty)
    },
    { mutating: true }
  )

  handle<Project[]>(services, IPC_CHANNELS.projectsList, () =>
    services.projectService.listAsync()
  )

  handle<string | null>(services, IPC_CHANNELS.projectsPickFolder, async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Add a project folder',
      buttonLabel: 'Add project',
      properties: ['openDirectory']
    }
    const parent = BrowserWindow.getFocusedWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const selected = result.filePaths[0]
    if (typeof selected !== 'string' || selected.trim() === '') {
      return null
    }
    approveFolder(selected)
    return selected
  })

  handle<Project>(
    services,
    IPC_CHANNELS.projectsRegister,
    async (folderPath) => {
      const folder = requireString(folderPath, 'Folder path')
      if (!isFolderApproved(folder) && !(await isRegisteredFolder(folder))) {
        throw new Error(FOLDER_PICKER_REQUIRED_MESSAGE)
      }
      const project = services.projectService.register(folder)
      services.logger.info('Project registered', {
        projectId: project.id,
        path: project.path
      })
      return project
    },
    { mutating: true }
  )

  handle<Project>(
    services,
    IPC_CHANNELS.projectsOpen,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const project = services.projectService.open(id)
      services.settingsService.setActiveProjectId(project.id)
      services.logger.info('Project opened', { projectId: project.id })
      return project
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.projectsRemove,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      await services.chatService.closeProjectSessions(id)
      await services.studioService.handleProjectRemoved(id)
      services.projectService.remove(id)
      services.environmentService?.invalidate(id)
      if (services.settingsService.getSettings().activeProjectId === id) {
        services.settingsService.setActiveProjectId('')
      }
      services.logger.info('Project removed from workspace', { projectId: id })
    },
    { mutating: true }
  )

  handle<void>(services, IPC_CHANNELS.projectsReveal, async (projectId) => {
    const id = requireString(projectId, 'Project id')
    const project = services.projectService.findById(id)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    const error = await shell.openPath(project.path)
    if (error) {
      throw new Error(error)
    }
  })

  handle<Project>(
    services,
    IPC_CHANNELS.projectsRelocate,
    (projectId, folderPath) => {
      const id = requireString(projectId, 'Project id')
      const folder = requireString(folderPath, 'Folder path')
      if (!isFolderApproved(folder)) {
        throw new Error(FOLDER_PICKER_REQUIRED_MESSAGE)
      }
      const project = services.projectService.relocate(id, folder)
      services.environmentService?.invalidate(project.id)
      services.logger.info('Project relocated', {
        projectId: project.id,
        path: project.path
      })
      return project
    },
    { mutating: true }
  )

  handle<Settings>(services, IPC_CHANNELS.settingsGet, () =>
    services.settingsService.getSettings()
  )

  handle<Settings>(
    services,
    IPC_CHANNELS.settingsSetAgentOverride,
    (agentId, launcherPath) => {
      const id = requireAgentId(agentId)
      if (typeof launcherPath !== 'string') {
        throw new Error('Launcher path must be a string.')
      }
      if (launcherPath.length > 4096) {
        throw new Error('Launcher path is too long.')
      }
      const updated = services.settingsService.setAgentOverridePath(
        id,
        launcherPath
      )
      services.environmentService?.invalidate()
      return updated
    },
    { mutating: true }
  )

  handle<Settings>(
    services,
    IPC_CHANNELS.settingsSetActiveAgent,
    (agentId) => {
      const updated = services.settingsService.setActiveAgentId(
        requireAgentId(agentId)
      )
      services.environmentService?.invalidate()
      return updated
    },
    { mutating: true }
  )

  handle<string | null>(
    services,
    IPC_CHANNELS.settingsPickAgentOverride,
    async (rawAgentId) => {
      requireAgentId(rawAgentId)
      const options: Electron.OpenDialogOptions = {
        title: 'Select agent executable',
        buttonLabel: 'Use executable',
        properties: ['openFile'],
        ...(process.platform === 'win32'
          ? {
              filters: [
                { name: 'Executables', extensions: ['exe', 'cmd', 'bat'] },
                { name: 'All files', extensions: ['*'] }
              ]
            }
          : {})
      }
      const parent = BrowserWindow.getFocusedWindow()
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      return result.filePaths[0] ?? null
    }
  )

  handle<Settings>(
    services,
    IPC_CHANNELS.settingsSetDesktopNotifications,
    (enabled) => {
      if (typeof enabled !== 'boolean') {
        throw new Error('Desktop notifications must be a boolean.')
      }
      return services.settingsService.setDesktopNotifications(enabled)
    },
    { mutating: true }
  )

  handle<Settings>(
    services,
    IPC_CHANNELS.settingsSetAutoCheckUpdates,
    (enabled) => {
      if (typeof enabled !== 'boolean') {
        throw new Error('Automatic update checks must be a boolean.')
      }
      const updated = services.settingsService.setAutoCheckUpdates(enabled)
      services.autoUpdateService?.setAutoCheckEnabled(updated.autoCheckUpdates)
      return updated
    },
    { mutating: true }
  )

  handle<AppUpdateStatus>(services, IPC_CHANNELS.updaterGetStatus, () => {
    if (!services.autoUpdateService) {
      throw new Error('Auto-update service is not available.')
    }
    return services.autoUpdateService.getStatus()
  })

  handle<AppUpdateStatus>(services, IPC_CHANNELS.updaterCheck, () => {
    if (!services.autoUpdateService) {
      throw new Error('Auto-update service is not available.')
    }
    return services.autoUpdateService.checkForUpdates({ manual: true })
  })

  handle<AppUpdateStatus>(
    services,
    IPC_CHANNELS.updaterDownload,
    () => {
      if (!services.autoUpdateService) {
        throw new Error('Auto-update service is not available.')
      }
      return services.autoUpdateService.downloadUpdate()
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.updaterInstall,
    async () => {
      if (!services.autoUpdateService) {
        throw new Error('Auto-update service is not available.')
      }
      await services.autoUpdateService.installUpdate()
    },
    { mutating: true }
  )

  handle<AgentDetection[]>(services, IPC_CHANNELS.agentList, () => {
    const settings = services.settingsService.getSettings()
    return services.agentService.detectAll(settings.agentOverridePaths)
  })

  handle<AcpProbeResult>(
    services,
    IPC_CHANNELS.agentProbe,
    async (rawAgentId, projectId) => {
      const agentId = requireAgentId(rawAgentId)
      let cwd = services.defaultProbeCwd

      if (projectId !== undefined && projectId !== null) {
        if (typeof projectId !== 'string') {
          throw new Error('Project id must be a string.')
        }
        if (projectId.trim()) {
          const project = services.projectService.findById(projectId.trim())
          if (!project) {
            throw new Error('Project not found.')
          }
          if (!project.exists) {
            throw new Error(`Project folder not found: ${project.path}`)
          }
          cwd = project.path
        }
      }

      const detection = await detectAgent(services, agentId)
      const provider = services.agentService.getProvider(agentId)
      if (detection.status !== 'ready' || !detection.commandPath) {
        throw new Error(detection.message ?? `${provider.name} is not available.`)
      }

      return probeAcpConnection({
        commandPath: detection.commandPath,
        args: provider.args,
        autoAuthenticateMethodId: provider.authenticateMethodId,
        cwd,
        supervisor: services.supervisor,
        logger: services.logger,
        appVersion: services.appInfo().version
      })
    }
  )

  handle<McpServerView[]>(services, IPC_CHANNELS.mcpList, (refresh) => {
    if (!services.mcpService) {
      throw new Error('MCP service is not available.')
    }
    return services.mcpService.list(refresh === true)
  })

  handle<McpServerView>(
    services,
    IPC_CHANNELS.mcpCreate,
    (input) => {
      if (!services.mcpService) {
        throw new Error('MCP service is not available.')
      }
      return services.mcpService.create(input as McpServerInput)
    },
    { mutating: true }
  )

  handle<McpServerView>(
    services,
    IPC_CHANNELS.mcpUpdate,
    (id, input) => {
      if (!services.mcpService) {
        throw new Error('MCP service is not available.')
      }
      return services.mcpService.update(
        requireString(id, 'MCP server id'),
        input as McpServerInput
      )
    },
    { mutating: true }
  )

  handle<McpServerView>(
    services,
    IPC_CHANNELS.mcpSetEnabled,
    (id, enabled) => {
      if (!services.mcpService) {
        throw new Error('MCP service is not available.')
      }
      if (typeof enabled !== 'boolean') {
        throw new Error('Enabled must be a boolean.')
      }
      return services.mcpService.setEnabled(
        requireString(id, 'MCP server id'),
        enabled
      )
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.mcpDelete,
    (id) => {
      if (!services.mcpService) {
        throw new Error('MCP service is not available.')
      }
      services.mcpService.delete(requireString(id, 'MCP server id'))
    },
    { mutating: true }
  )

  handle<McpProbeResult>(services, IPC_CHANNELS.mcpProbe, (id) => {
    if (!services.mcpService) {
      throw new Error('MCP service is not available.')
    }
    return services.mcpService.probeServer(requireString(id, 'MCP server id'))
  })

  handle<string | null>(services, IPC_CHANNELS.mcpPickCommand, async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Select MCP server executable',
      buttonLabel: 'Use executable',
      properties: ['openFile'],
      ...(process.platform === 'win32'
        ? {
            filters: [
              { name: 'Executables', extensions: ['exe', 'cmd', 'bat'] },
              { name: 'All files', extensions: ['*'] }
            ]
          }
        : {})
    }
    const parent = BrowserWindow.getFocusedWindow()
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0] ?? null
  })

  handle<ProjectFileTree>(services, IPC_CHANNELS.filesList, (projectId) => {
    return services.filesService.list(requireString(projectId, 'Project id'))
  })

  handle<TextFileContent>(
    services,
    IPC_CHANNELS.filesRead,
    (projectId, relativePath) => {
      return services.filesService.read(
        requireString(projectId, 'Project id'),
        requireString(relativePath, 'File path')
      )
    }
  )

  handle<SavedFile>(
    services,
    IPC_CHANNELS.filesWrite,
    (projectId, relativePath, content, options) => {
      const id = requireString(projectId, 'Project id')
      const filePath = requireString(relativePath, 'File path')
      if (typeof content !== 'string') {
        throw new Error('File content must be a string.')
      }
      return services.filesService.write(
        id,
        filePath,
        content,
        parseFileWriteOptions(options)
      )
    },
    { mutating: true }
  )

  handle<SavedFile>(
    services,
    IPC_CHANNELS.filesCreateFile,
    (projectId, relativePath, content) => {
      const id = requireString(projectId, 'Project id')
      const filePath = requireString(relativePath, 'File path')
      let initialContent = ''
      if (content !== undefined) {
        if (typeof content !== 'string') {
          throw new Error('File content must be a string.')
        }
        initialContent = content
      }
      return services.filesService.createFile(id, filePath, initialContent)
    },
    { mutating: true }
  )

  handle<FileNode>(
    services,
    IPC_CHANNELS.filesCreateDirectory,
    (projectId, relativePath) => {
      return services.filesService.createDirectory(
        requireString(projectId, 'Project id'),
        requireString(relativePath, 'Folder path')
      )
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.filesRename,
    async (projectId, oldRelativePath, newRelativePath) => {
      const id = requireString(projectId, 'Project id')
      const oldPath = requireString(oldRelativePath, 'Old file path')
      const newPath = requireString(newRelativePath, 'New file path')
      await services.filesService.renamePath(id, oldPath, newPath)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.filesDelete,
    async (projectId, relativePath) => {
      const id = requireString(projectId, 'Project id')
      const filePath = requireString(relativePath, 'File path')
      await services.filesService.deletePath(id, filePath)
    },
    { mutating: true }
  )

  handle<FileSearchResult>(
    services,
    IPC_CHANNELS.filesSearch,
    (projectId, query, caseSensitive) => {
      const id = requireString(projectId, 'Project id')
      if (typeof query !== 'string') {
        throw new Error('Search query must be a string.')
      }
      if (
        caseSensitive !== undefined &&
        caseSensitive !== null &&
        typeof caseSensitive !== 'boolean'
      ) {
        throw new Error('caseSensitive must be a boolean.')
      }
      return services.filesService.search(id, query, {
        caseSensitive: caseSensitive === true
      })
    }
  )

  handle<void>(
    services,
    IPC_CHANNELS.filesWatch,
    async (projectId) => {
      const project = requireActiveProject(projectId)
      if (!services.fileWatcher) {
        throw new Error('File watcher is not available.')
      }
      await services.fileWatcher.watchProject(project.id, project.path)
    }
  )

  handle<void>(services, IPC_CHANNELS.filesUnwatch, () => {
    services.fileWatcher?.unwatch()
  })

  handle<StyLuaFormatResult>(
    services,
    IPC_CHANNELS.filesFormatStylua,
    async (projectId, relativePath, content) => {
      const project = requireActiveProject(projectId)
      const filePath = requireString(relativePath, 'File path')
      if (filePath.length > 4096 || filePath.includes('\0')) {
        throw new Error('File path is invalid.')
      }
      if (typeof content !== 'string') {
        throw new Error('File content must be a string.')
      }
      const resolvedRoot = path.resolve(project.path)
      const resolvedFile = path.resolve(resolvedRoot, filePath)
      const relative = path.relative(resolvedRoot, resolvedFile)
      if (
        relative === '' ||
        relative === '..' ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        throw new Error('File path must stay inside the project folder.')
      }
      if (!services.toolchainService) {
        throw new Error('Toolchain service is not available.')
      }
      const formatGate = await environmentGate(services, project.id, 'code.format')
      if (formatGate && !formatGate.enabled) {
        throw new Error(
          formatGate.message ??
            'StyLua is not available for this project. Run project setup first.'
        )
      }
      return services.toolchainService.formatWithStyLua(
        project.path,
        filePath,
        content
      )
    }
  )

  handle<SeleneLintResult>(
    services,
    IPC_CHANNELS.filesLintSelene,
    async (projectId) => {
      const project = requireActiveProject(projectId)
      if (!services.toolchainService) {
        throw new Error('Toolchain service is not available.')
      }
      const lintGate = await environmentGate(services, project.id, 'code.lint')
      if (lintGate && !lintGate.enabled) {
        return {
          available: false,
          diagnostics: [],
          message:
            lintGate.message ??
            'Selene is not available for this project. Run project setup first.'
        }
      }
      return services.toolchainService.lintWithSelene(project.path)
    }
  )

  handle<GitStatusResult>(services, IPC_CHANNELS.gitStatus, (projectId) => {
    return services.gitService.getStatus(requireString(projectId, 'Project id'))
  })

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitInit,
    (projectId) => {
      return services.gitService.init(requireString(projectId, 'Project id'))
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitStage,
    (projectId, paths) => {
      return services.gitService.stagePaths(
        requireString(projectId, 'Project id'),
        paths
      )
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitUnstage,
    (projectId, paths) => {
      return services.gitService.unstagePaths(
        requireString(projectId, 'Project id'),
        paths
      )
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitCommit,
    (projectId, message, options) => {
      const id = requireString(projectId, 'Project id')
      if (options === undefined) {
        return services.gitService.commit(id, message)
      }
      if (
        options === null ||
        typeof options !== 'object' ||
        Array.isArray(options)
      ) {
        throw new Error('Commit options must be an object.')
      }
      const record = options as Record<string, unknown>
      if (record.amend !== undefined && typeof record.amend !== 'boolean') {
        throw new Error('amend must be a boolean.')
      }
      const parsed: GitCommitOptions = { amend: record.amend === true }
      return services.gitService.commit(id, message, parsed)
    },
    { mutating: true }
  )

  handle<GitHistory>(services, IPC_CHANNELS.gitHistory, (projectId, limit) => {
    return services.gitService.getHistory(
      requireString(projectId, 'Project id'),
      limit
    )
  })

  handle<GitCommitDetail>(
    services,
    IPC_CHANNELS.gitCommitDetail,
    (projectId, hash) => {
      return services.gitService.getCommitDetail(
        requireString(projectId, 'Project id'),
        hash
      )
    }
  )

  handle<GitBranchesResult>(services, IPC_CHANNELS.gitBranches, (projectId) => {
    return services.gitService.getBranches(requireString(projectId, 'Project id'))
  })

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitCreateBranch,
    (projectId, name, switchTo) => {
      return services.gitService.createBranch(
        requireString(projectId, 'Project id'),
        name,
        switchTo === true
      )
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitSwitchBranch,
    async (projectId, name) => {
      const id = requireString(projectId, 'Project id')
      const result = await services.gitService.switchBranch(id, name)
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitDeleteBranch,
    (projectId, name) => {
      return services.gitService.deleteBranch(
        requireString(projectId, 'Project id'),
        name
      )
    },
    { mutating: true }
  )

  handle<GitRemotesResult>(services, IPC_CHANNELS.gitRemotes, (projectId) => {
    return services.gitService.getRemotes(requireString(projectId, 'Project id'))
  })

  handle<GitRemotesResult>(
    services,
    IPC_CHANNELS.gitAddRemote,
    (projectId, name, url) => {
      return services.gitService.addRemote(
        requireString(projectId, 'Project id'),
        name,
        url
      )
    },
    { mutating: true }
  )

  handle<GitRemotesResult>(
    services,
    IPC_CHANNELS.gitRemoveRemote,
    (projectId, name) => {
      return services.gitService.removeRemote(
        requireString(projectId, 'Project id'),
        name
      )
    },
    { mutating: true }
  )

  handle<GitOperationResult>(
    services,
    IPC_CHANNELS.gitFetch,
    (projectId, remote) => {
      return services.gitService.fetch(
        requireString(projectId, 'Project id'),
        remote
      )
    },
    { mutating: true }
  )

  handle<GitOperationResult>(
    services,
    IPC_CHANNELS.gitPull,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const result = await services.gitService.pull(id)
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<GitOperationResult>(
    services,
    IPC_CHANNELS.gitPush,
    (projectId, remote, branch) => {
      return services.gitService.push(
        requireString(projectId, 'Project id'),
        remote,
        branch
      )
    },
    { mutating: true }
  )

  handle<GitHubStatusResult>(
    services,
    IPC_CHANNELS.gitGithubStatus,
    (projectId) => {
      return services.gitService.getGitHubStatus(
        requireString(projectId, 'Project id')
      )
    }
  )

  handle<void>(services, IPC_CHANNELS.gitOpenGithub, async (projectId, url) => {
    const validated = await services.gitService.resolveGitHubOpenUrl(
      requireString(projectId, 'Project id'),
      url
    )
    await shell.openExternal(validated)
  })

  handle<GitHubPullRequestResult>(
    services,
    IPC_CHANNELS.gitCreatePullRequest,
    (projectId, input) => {
      const safeInput =
        input && typeof input === 'object'
          ? (input as GitHubPullRequestInput)
          : {}
      return services.gitService.createPullRequest(
        requireString(projectId, 'Project id'),
        safeInput
      )
    },
    { mutating: true }
  )

  handle<GitHubPublishResult>(
    services,
    IPC_CHANNELS.gitPublishRepository,
    (projectId, input) => {
      return services.gitService.publishRepository(
        requireString(projectId, 'Project id'),
        input as GitHubPublishInput
      )
    },
    { mutating: true }
  )

  handle<GitWorkingTreeDiff>(
    services,
    IPC_CHANNELS.gitWorkingTreeDiff,
    (projectId, relativePath, staged) => {
      const id = requireString(projectId, 'Project id')
      const filePath = requireString(relativePath, 'File path')
      if (typeof staged !== 'boolean') {
        throw new Error('staged must be a boolean.')
      }
      return services.gitService.getWorkingTreeDiff(id, filePath, staged)
    }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitDiscard,
    async (projectId, paths) => {
      const id = requireString(projectId, 'Project id')
      if (
        !Array.isArray(paths) ||
        paths.some((entry) => typeof entry !== 'string')
      ) {
        throw new Error('Paths must be a list of file paths.')
      }
      const result = await services.gitService.discardPaths(id, paths)
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.gitSetIdentity,
    async (projectId, name, email) => {
      await services.gitService.setIdentity(
        requireString(projectId, 'Project id'),
        requireString(name, 'Git user name'),
        requireString(email, 'Git user email')
      )
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitContinueOperation,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const result = await services.gitService.continueOperation(id)
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitAbortOperation,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const result = await services.gitService.abortOperation(id)
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<GitStashEntry[]>(
    services,
    IPC_CHANNELS.gitStashList,
    (projectId) => {
      return services.gitService.listStashes(
        requireString(projectId, 'Project id')
      )
    }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitStashPush,
    (projectId, message, includeUntracked) => {
      const id = requireString(projectId, 'Project id')
      if (
        message !== undefined &&
        message !== null &&
        typeof message !== 'string'
      ) {
        throw new Error('Stash message must be a string.')
      }
      if (
        includeUntracked !== undefined &&
        includeUntracked !== null &&
        typeof includeUntracked !== 'boolean'
      ) {
        throw new Error('includeUntracked must be a boolean.')
      }
      const stashMessage =
        typeof message === 'string' ? message : undefined
      if (includeUntracked === undefined || includeUntracked === null) {
        return stashMessage === undefined
          ? services.gitService.stashPush(id)
          : services.gitService.stashPush(id, stashMessage)
      }
      return services.gitService.stashPush(
        id,
        stashMessage,
        includeUntracked
      )
    },
    { mutating: true }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitStashPop,
    async (projectId, ref) => {
      const id = requireString(projectId, 'Project id')
      let result: GitStatusResult
      if (ref === undefined || ref === null) {
        result = await services.gitService.stashPop(id)
      } else if (typeof ref !== 'string') {
        throw new Error('Stash reference must be a string.')
      } else {
        result = await services.gitService.stashPop(id, ref)
      }
      void services.sceneSyncService?.notifyGitPlaceChanged(id).catch(() => undefined)
      return result
    },
    { mutating: true }
  )

  handle<GitStashEntry[]>(
    services,
    IPC_CHANNELS.gitStashDrop,
    (projectId, ref) => {
      const id = requireString(projectId, 'Project id')
      const stashRef = requireString(ref, 'Stash reference')
      return services.gitService.stashDrop(id, stashRef)
    },
    { mutating: true }
  )

  handle<GitCloneResult>(
    services,
    IPC_CHANNELS.gitClone,
    async (input) => {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Clone input must be an object.')
      }
      const record = input as Record<string, unknown>
      const url = requireString(record.url, 'Repository URL')
      const parentDir = requireString(record.parentDir, 'Parent folder')
      if (!isFolderApproved(parentDir)) {
        throw new Error(FOLDER_PICKER_REQUIRED_MESSAGE)
      }
      let folderName: string | undefined
      const rawFolderName = record.folderName ?? record.name
      if (rawFolderName !== undefined && rawFolderName !== null) {
        if (typeof rawFolderName !== 'string') {
          throw new Error('Folder name must be a string.')
        }
        folderName = rawFolderName
      }
      const cloned =
        folderName === undefined
          ? await services.gitService.cloneRepository(url, parentDir)
          : await services.gitService.cloneRepository(
              url,
              parentDir,
              folderName
            )
      approveFolder(cloned.targetPath)
      const registered = services.projectService.register(cloned.targetPath)
      const project = services.projectService.open(registered.id)
      services.settingsService.setActiveProjectId(project.id)
      services.logger.info('Cloned project registered', {
        projectId: project.id,
        path: project.path
      })
      return { project, output: cloned.output }
    },
    { mutating: true }
  )

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioStatus,
    (projectId, refresh) => {
      return services.studioService.getCockpitStatus(
        requireString(projectId, 'Project id'),
        refresh === true
      )
    }
  )

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioSetPlay,
    (projectId, studioId, isStart) => {
      if (typeof isStart !== 'boolean') {
        throw new Error('isStart must be a boolean.')
      }
      return services.studioService.setPlay(
        requireString(projectId, 'Project id'),
        requireString(studioId, 'Studio id'),
        isStart
      )
    },
    { mutating: true }
  )

  handle<StudioConsoleResult>(
    services,
    IPC_CHANNELS.studioConsole,
    (projectId, studioId) => {
      return services.studioService.getConsole(
        requireString(projectId, 'Project id'),
        requireString(studioId, 'Studio id')
      )
    }
  )

  handle<StudioScreenshotResult>(
    services,
    IPC_CHANNELS.studioScreenshot,
    (projectId, studioId) => {
      return services.studioService.getScreenshot(
        requireString(projectId, 'Project id'),
        requireString(studioId, 'Studio id')
      )
    }
  )

  handle<StudioSaveScreenshotResult>(
    services,
    IPC_CHANNELS.studioSaveScreenshot,
    async (projectId, dataUrl, suggestedName) => {
      const id = requireString(projectId, 'Project id')
      const project = services.projectService.findById(id)
      if (!project) {
        throw new Error('Project not found.')
      }
      const rawDataUrl = requireString(dataUrl, 'Screenshot data')
      const { mime, buffer } = parseScreenshotDataUrl(rawDataUrl)
      const format = SCREENSHOT_FORMATS[mime]
      if (!format) {
        throw new Error('Unsupported screenshot image type.')
      }
      const defaultFileName = sanitizeScreenshotName(
        suggestedName,
        format.extension
      )
      const options: Electron.SaveDialogOptions = {
        title: 'Save screenshot',
        defaultPath: defaultFileName,
        filters: [{ name: format.name, extensions: format.extensions }]
      }
      const parent = BrowserWindow.getFocusedWindow()
      const result = parent
        ? await dialog.showSaveDialog(parent, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { saved: false, path: null }
      }
      await writeFile(result.filePath, buffer)
      services.logger.info('Studio screenshot saved', {
        projectId: id,
        path: result.filePath
      })
      return { saved: true, path: result.filePath }
    },
    { mutating: true }
  )

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioRojoStart,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const rojoGate = await environmentGate(services, id, 'studio.rojo')
      if (rojoGate && !rojoGate.enabled) {
        throw new Error(
          rojoGate.message ??
            'Rojo is not available for this project. Run project setup first.'
        )
      }
      return services.studioService.startRojo(id)
    },
    { mutating: true }
  )

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioRojoStop,
    (projectId) => {
      return services.studioService.stopRojo(
        requireString(projectId, 'Project id')
      )
    },
    { mutating: true }
  )

  handle<ChatSessionSummary[]>(
    services,
    IPC_CHANNELS.chatListSessions,
    (projectId) => {
      if (projectId === undefined || projectId === null) {
        return services.chatService.listSessions()
      }
      return services.chatService.listSessions(
        requireString(projectId, 'Project id')
      )
    }
  )

  handle<ChatSessionDetail>(
    services,
    IPC_CHANNELS.chatCreateSession,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      const chatGate = await environmentGate(services, id, 'chat')
      if (chatGate && !chatGate.enabled) {
        throw new Error(
          chatGate.message ??
            'No AI agent is ready. Configure an agent in Agent & Settings first.'
        )
      }
      return services.chatService.createSession(id)
    },
    { mutating: true }
  )

  handle<ChatSessionDetail>(
    services,
    IPC_CHANNELS.chatGetSession,
    (sessionId) => {
      return services.chatService.getSession(
        requireString(sessionId, 'Chat session id')
      )
    }
  )

  handle<void>(
    services,
    IPC_CHANNELS.chatSendMessage,
    async (sessionId, text) => {
      const id = requireString(sessionId, 'Chat session id')
      if (typeof text !== 'string') {
        throw new Error('Message must be a string.')
      }
      await services.chatService.sendMessage(id, text)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.chatCancelTurn,
    async (sessionId) => {
      await services.chatService.cancelTurn(
        requireString(sessionId, 'Chat session id')
      )
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.chatRespondPermission,
    (permissionId, optionId) => {
      const id = requireString(permissionId, 'Permission id')
      if (optionId !== null && typeof optionId !== 'string') {
        throw new Error('Permission option must be a string or null.')
      }
      services.chatService.respondPermission(id, optionId)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.chatCloseSession,
    async (sessionId) => {
      await services.chatService.closeSession(
        requireString(sessionId, 'Chat session id')
      )
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.chatDeleteSession,
    async (sessionId) => {
      await services.chatService.deleteSession(
        requireString(sessionId, 'Chat session id')
      )
    },
    { mutating: true }
  )

  handle<ChangesPart>(
    services,
    IPC_CHANNELS.chatDecideChanges,
    async (sessionId, turnId, action, paths) => {
      const id = requireString(sessionId, 'Chat session id')
      const turn = requireString(turnId, 'Turn id')
      if (action !== 'accept' && action !== 'revert') {
        throw new Error('Invalid change action.')
      }
      let normalizedPaths: string[] | null = null
      if (paths !== undefined && paths !== null) {
        if (
          !Array.isArray(paths) ||
          paths.some((filePath) => typeof filePath !== 'string')
        ) {
          throw new Error('Change paths must be a list of file paths.')
        }
        normalizedPaths = paths as string[]
      }
      return services.chatService.decideChanges(
        id,
        turn,
        action,
        normalizedPaths
      )
    },
    { mutating: true }
  )

  handle<ProjectChangesEntry[]>(
    services,
    IPC_CHANNELS.chatListChanges,
    (projectId) => {
      return services.chatService.listChangesByProject(
        requireString(projectId, 'Project id')
      )
    }
  )

  handle<ChatSessionDetail>(
    services,
    IPC_CHANNELS.chatRestartSession,
    (sessionId) => {
      return services.chatService.restartSession(
        requireString(sessionId, 'Chat session id')
      )
    },
    { mutating: true }
  )

  handle<string | null>(
    services,
    IPC_CHANNELS.chatGetGuidance,
    (projectId) => {
      return services.chatService.readProjectGuidance(
        requireString(projectId, 'Project id')
      )
    }
  )

  handle<ChatSessionSummary>(
    services,
    IPC_CHANNELS.chatRenameSession,
    (sessionId, title) => {
      const id = requireString(sessionId, 'Chat session id')
      if (typeof title !== 'string') {
        throw new Error('Chat title must be a string.')
      }
      return services.chatService.renameSession(id, title)
    },
    { mutating: true }
  )

  handle<ChatSessionSummary>(
    services,
    IPC_CHANNELS.chatSetSessionPinned,
    (sessionId, pinned) => {
      const id = requireString(sessionId, 'Chat session id')
      if (typeof pinned !== 'boolean') {
        throw new Error('pinned must be a boolean.')
      }
      return services.chatService.setSessionPinned(id, pinned)
    },
    { mutating: true }
  )

  handle<ChatExportResult>(
    services,
    IPC_CHANNELS.chatExportSession,
    async (sessionId) => {
      const id = requireString(sessionId, 'Chat session id')
      const markdown = services.chatService.exportSessionMarkdown(id)
      let title = 'placewright-chat'
      try {
        const detail = services.chatService.getSession(id)
        if (detail && typeof detail.title === 'string' && detail.title.trim()) {
          title = detail.title
        }
      } catch {
        // Fall back to the generic default file name.
      }
      const options: Electron.SaveDialogOptions = {
        title: 'Export chat',
        defaultPath: sanitizeExportFileName(title),
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      }
      const parent = BrowserWindow.getFocusedWindow()
      const result = parent
        ? await dialog.showSaveDialog(parent, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) {
        return { saved: false, path: null }
      }
      await writeFile(result.filePath, markdown, 'utf8')
      services.logger.info('Chat exported', {
        sessionId: id,
        path: result.filePath
      })
      return { saved: true, path: result.filePath }
    },
    { mutating: true }
  )

  handle<PermissionAuditEntry[]>(
    services,
    IPC_CHANNELS.chatListPermissionAudit,
    (projectId, limit) => {
      const id = requireString(projectId, 'Project id')
      if (
        limit !== undefined &&
        limit !== null &&
        (typeof limit !== 'number' || !Number.isFinite(limit))
      ) {
        throw new Error('Audit limit must be a number.')
      }
      if (limit === undefined || limit === null) {
        return services.chatService.listPermissionAudit(id)
      }
      return services.chatService.listPermissionAudit(id, limit)
    }
  )

  handle<ChatSessionDetail>(
    services,
    IPC_CHANNELS.chatSetConfigOption,
    (sessionId, configId, value) => {
      const id = requireString(sessionId, 'Chat session id')
      const optionId = requireString(configId, 'Config option id')
      const optionValue = requireString(value, 'Config option value')
      return services.chatService.setConfigOption(id, optionId, optionValue)
    },
    { mutating: true }
  )

  handle<ScaffoldPreflight>(services, IPC_CHANNELS.scaffoldPreflight, () =>
    services.scaffoldService.preflight()
  )

  handle<ScaffoldCreateResult>(
    services,
    IPC_CHANNELS.scaffoldCreate,
    async (request) => {
      const parsed = parseScaffoldCreateRequest(request)
      if (!isFolderApproved(parsed.parentDir)) {
        throw new Error(FOLDER_PICKER_REQUIRED_MESSAGE)
      }
      const created = await services.scaffoldService.create(parsed)
      approveFolder(created.targetPath)
      const registered = services.projectService.register(created.targetPath)
      const project = services.projectService.open(registered.id)
      services.settingsService.setActiveProjectId(project.id)
      services.logger.info('Scaffolded project registered', {
        projectId: project.id,
        path: project.path
      })
      return { ...created, project }
    },
    { mutating: true }
  )

  handle<ProjectEnvironmentStatus>(
    services,
    IPC_CHANNELS.environmentStatus,
    (projectId, refresh) => {
      const id = requireString(projectId, 'Project id')
      if (refresh !== undefined && refresh !== null && typeof refresh !== 'boolean') {
        throw new Error('refresh must be a boolean.')
      }
      if (!services.environmentService) {
        throw new Error('Environment service is not available.')
      }
      return services.environmentService.status(id, refresh === true)
    }
  )

  handle<ProjectEnvironmentSetupResult>(
    services,
    IPC_CHANNELS.environmentSetup,
    (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.environmentService) {
        throw new Error('Environment service is not available.')
      }
      return services.environmentService.setup(id)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.environmentOpenInstall,
    async (toolId) => {
      if (!isProjectEnvironmentToolId(toolId)) {
        throw new Error('Unknown environment tool.')
      }
      const url = ENVIRONMENT_INSTALL_URLS[toolId]
      if (!url) {
        throw new Error('No install page is available for this tool.')
      }
      await shell.openExternal(url)
    }
  )

  const buildOnboardingState = (): OnboardingState => {
    const completedVersion =
      typeof services.settingsService.getOnboardingCompletedVersion === 'function'
        ? services.settingsService.getOnboardingCompletedVersion()
        : ONBOARDING_SCHEMA_VERSION
    const skippedByEnv = process.env.PLACEWRIGHT_SKIP_ONBOARDING === '1'
    const completed = completedVersion >= ONBOARDING_SCHEMA_VERSION
    const savedDefault =
      typeof services.settingsService.getDefaultProjectsDir === 'function'
        ? services.settingsService.getDefaultProjectsDir()
        : ''
    return {
      completedVersion,
      completed,
      skippedByEnv,
      shouldShowOnStartup: !skippedByEnv && !completed,
      defaultProjectsDir: savedDefault || getDefaultProjectsDir(process.env),
      managedToolsDir: getManagedToolsDir(process.env, process.platform)
    }
  }

  handle<OnboardingState>(services, IPC_CHANNELS.setupGetState, () =>
    buildOnboardingState()
  )

  handle<MachineEnvironmentStatus>(
    services,
    IPC_CHANNELS.setupScan,
    (refresh) => {
      if (refresh !== undefined && refresh !== null && typeof refresh !== 'boolean') {
        throw new Error('refresh must be a boolean.')
      }
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      return services.setupServices.machineEnvironmentService.scan(refresh === true)
    }
  )

  handle<string>(
    services,
    IPC_CHANNELS.setupGetDefaultProjectsDir,
    () => {
      const saved =
        typeof services.settingsService.getDefaultProjectsDir === 'function'
          ? services.settingsService.getDefaultProjectsDir()
          : ''
      const resolved = path.resolve(saved || getDefaultProjectsDir(process.env))
      mkdirSync(resolved, { recursive: true })
      // Only the main-process-computed default projects directory is auto-approved.
      approveFolder(resolved)
      return resolved
    }
  )

  handle<SetupInstallResult>(
    services,
    IPC_CHANNELS.setupInstallTool,
    (rawRequest) => {
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('Install request must be an object.')
      }
      const record = rawRequest as Record<string, unknown>
      if (!isSetupInstallableToolId(record.toolId)) {
        throw new Error('Unsupported setup tool id.')
      }
      let method: SetupInstallToolRequest['method']
      if (record.method !== undefined && record.method !== null) {
        if (
          record.method !== 'managed-mingit' &&
          record.method !== 'managed-zip' &&
          record.method !== 'winget'
        ) {
          throw new Error('Unsupported installation method.')
        }
        method = record.method
      }
      let rokitHome: string | undefined
      if (record.rokitHome !== undefined && record.rokitHome !== null) {
        if (typeof record.rokitHome !== 'string') {
          throw new Error('rokitHome must be a string.')
        }
        const trimmed = record.rokitHome.trim()
        if (trimmed) {
          if (trimmed.includes('\0') || /^(\\\\|\/\/)/.test(trimmed)) {
            throw new Error('rokitHome path is invalid.')
          }
          if (!path.isAbsolute(trimmed) && !path.win32.isAbsolute(trimmed)) {
            throw new Error('rokitHome must be an absolute path.')
          }
          rokitHome = trimmed
        }
      }
      const request: SetupInstallToolRequest = {
        toolId: record.toolId,
        method,
        rokitHome
      }
      return services.setupServices.toolInstallerService.installTool(request)
    },
    { mutating: true }
  )

  handle<SetupInstallResult>(
    services,
    IPC_CHANNELS.setupInstallRokitTools,
    (rawRequest) => {
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('Rokit tools request must be an object.')
      }
      const record = rawRequest as Record<string, unknown>
      if (typeof record.trustApproved !== 'boolean') {
        throw new Error('trustApproved must be a boolean.')
      }
      if (
        !Array.isArray(record.tools) ||
        !record.tools.every((tool) => isSetupRokitToolId(tool))
      ) {
        throw new Error('tools must be a list of supported Rokit tool ids.')
      }
      const request: SetupInstallRokitToolsRequest = {
        tools: record.tools,
        trustApproved: record.trustApproved
      }
      return services.setupServices.toolInstallerService.installRokitTools(request)
    },
    { mutating: true }
  )

  handle<SetupInstallResult>(
    services,
    IPC_CHANNELS.setupInstallRojoPlugin,
    (rawProjectId) => {
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      const projectDir =
        typeof rawProjectId === 'string' && rawProjectId.trim()
          ? services.projectService.findById(rawProjectId.trim())?.path
          : undefined
      return services.setupServices.toolInstallerService.installRojoPlugin(projectDir)
    },
    { mutating: true }
  )

  handle<SetupStudioLaunchResult>(
    services,
    IPC_CHANNELS.setupLaunchStudioInstaller,
    (rawMode) => {
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      if (rawMode !== 'download-and-run' && rawMode !== 'open-browser') {
        throw new Error('Studio installer mode must be "download-and-run" or "open-browser".')
      }
      const mode: SetupStudioLaunchMode = rawMode
      return services.setupServices.toolInstallerService.launchStudioInstaller(mode)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.setupOpenPluginsFolder,
    async () => {
      const status = detectRojoPlugin(process.env, process.platform)
      if (!status.pluginsDir) {
        throw new Error('Could not locate the Roblox Studio Plugins folder.')
      }
      const robloxDir = path.dirname(status.pluginsDir)
      mkdirSync(robloxDir, { recursive: true })
      mkdirSync(status.pluginsDir, { recursive: true })
      const openError = await shell.openPath(status.pluginsDir)
      if (openError) {
        throw new Error(`Could not open Plugins folder: ${openError}`)
      }
    }
  )

  handle<void>(
    services,
    IPC_CHANNELS.setupCancelInstall,
    (operationId) => {
      if (operationId !== undefined && operationId !== null && typeof operationId !== 'string') {
        throw new Error('operationId must be a string.')
      }
      if (!services.setupServices) {
        return
      }
      return services.setupServices.toolInstallerService.cancel(
        typeof operationId === 'string' ? operationId : undefined
      )
    }
  )

  handle<ProjectInitInspection>(
    services,
    IPC_CHANNELS.setupInspectProject,
    (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      return services.setupServices.projectInitService.inspect(id)
    }
  )

  handle<ProjectInitResult>(
    services,
    IPC_CHANNELS.setupInitializeProject,
    (rawRequest) => {
      if (!services.setupServices) {
        throw new Error('Setup services are not available.')
      }
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('Project init request must be an object.')
      }
      const record = rawRequest as Record<string, unknown>
      const projectId = requireString(record.projectId, 'Project id')
      if (
        !Array.isArray(record.files) ||
        !record.files.every((item) => isProjectInitFileId(item))
      ) {
        throw new Error('files must be a list of supported project init file ids.')
      }
      let tools: ProjectInitRequest['tools']
      if (record.tools !== undefined && record.tools !== null) {
        if (typeof record.tools !== 'object' || Array.isArray(record.tools)) {
          throw new Error('tools must be an object.')
        }
        const t = record.tools as Record<string, unknown>
        if (
          typeof t.selene !== 'boolean' ||
          typeof t.stylua !== 'boolean' ||
          typeof t.lune !== 'boolean'
        ) {
          throw new Error('tools selections must be booleans.')
        }
        tools = { selene: t.selene, stylua: t.stylua, lune: t.lune }
      }
      if (record.gitInit !== undefined && typeof record.gitInit !== 'boolean') {
        throw new Error('gitInit must be a boolean.')
      }
      if (
        record.runRokitInstall !== undefined &&
        typeof record.runRokitInstall !== 'boolean'
      ) {
        throw new Error('runRokitInstall must be a boolean.')
      }
      if (
        record.trustPinnedRepos !== undefined &&
        typeof record.trustPinnedRepos !== 'boolean'
      ) {
        throw new Error('trustPinnedRepos must be a boolean.')
      }
      const request: ProjectInitRequest = {
        projectId,
        files: record.files as ProjectInitFileId[],
        tools,
        gitInit: record.gitInit as boolean | undefined,
        runRokitInstall: record.runRokitInstall as boolean | undefined,
        trustPinnedRepos: record.trustPinnedRepos as boolean | undefined
      }
      return services.setupServices.projectInitService.initialize(request)
    },
    { mutating: true }
  )

  handle<OnboardingState>(
    services,
    IPC_CHANNELS.setupCompleteOnboarding,
    () => {
      if (typeof services.settingsService.setOnboardingCompletedVersion === 'function') {
        services.settingsService.setOnboardingCompletedVersion(ONBOARDING_SCHEMA_VERSION)
      }
      return buildOnboardingState()
    },
    { mutating: true }
  )

  handle<OnboardingState>(
    services,
    IPC_CHANNELS.setupResetOnboarding,
    () => {
      if (typeof services.settingsService.resetOnboarding === 'function') {
        services.settingsService.resetOnboarding()
      }
      return buildOnboardingState()
    },
    { mutating: true }
  )

  handle<string | null>(
    services,
    IPC_CHANNELS.setupPickDefaultProjectsDir,
    async () => {
      const parent = BrowserWindow.getFocusedWindow()
      const options: Electron.OpenDialogOptions = {
        title: 'Choose default projects folder',
        properties: ['openDirectory', 'createDirectory']
      }
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      const selected = path.resolve(result.filePaths[0])
      if (typeof services.settingsService.setDefaultProjectsDir === 'function') {
        services.settingsService.setDefaultProjectsDir(selected)
      }
      approveFolder(selected)
      return selected
    },
    { mutating: true }
  )

  handle<string>(
    services,
    IPC_CHANNELS.setupSuggestProjectName,
    (rawParentDir) => {
      const saved =
        typeof services.settingsService.getDefaultProjectsDir === 'function'
          ? services.settingsService.getDefaultProjectsDir()
          : ''
      const baseDir =
        typeof rawParentDir === 'string' && rawParentDir.trim()
          ? path.resolve(rawParentDir.trim())
          : path.resolve(saved || getDefaultProjectsDir(process.env))
      const baseName = 'My Roblox Game'
      if (!existsSync(path.join(baseDir, baseName))) {
        return baseName
      }
      for (let i = 2; i < 1000; i += 1) {
        const candidate = `${baseName} ${i}`
        if (!existsSync(path.join(baseDir, candidate))) {
          return candidate
        }
      }
      return `${baseName} ${Date.now()}`
    }
  )

  handle<ToolchainPinsSnapshot>(
    services,
    IPC_CHANNELS.setupGetLatestToolchainPins,
    (refresh) => {
      if (!services.toolchainUpdateService) {
        throw new Error('Toolchain update service is not available.')
      }
      return services.toolchainUpdateService.resolveLatestPins(refresh === true)
    }
  )

  handle<ToolchainUpdateCheck>(
    services,
    IPC_CHANNELS.setupCheckProjectToolUpdates,
    (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.toolchainUpdateService) {
        throw new Error('Toolchain update service is not available.')
      }
      return services.toolchainUpdateService.checkProjectUpdates(id)
    }
  )

  handle<ToolchainUpdateResult>(
    services,
    IPC_CHANNELS.setupUpdateProjectTools,
    (projectId, tools) => {
      const id = requireString(projectId, 'Project id')
      if (!services.toolchainUpdateService) {
        throw new Error('Toolchain update service is not available.')
      }
      let normalized: SetupRokitToolId[] | undefined
      if (tools !== undefined && tools !== null) {
        if (!Array.isArray(tools) || !tools.every((item) => isSetupRokitToolId(item))) {
          throw new Error('tools must be a list of supported Rokit tool ids.')
        }
        normalized = tools
      }
      return services.toolchainUpdateService.updateProjectTools(id, normalized)
    },
    { mutating: true }
  )

  handle<AiCommitDraft>(
    services,
    IPC_CHANNELS.gitAiDraftCommit,
    async (projectId, rawOptions) => {
      const id = requireString(projectId, 'Project id')
      if (!services.aiCommitService) {
        throw new Error('AI commit service is not available.')
      }
      const gitGate = await environmentGate(services, id, 'git')
      if (gitGate && !gitGate.enabled) {
        throw new Error(gitGate.message ?? 'Git is not available.')
      }
      const chatGate = await environmentGate(services, id, 'chat')
      if (chatGate && !chatGate.enabled) {
        throw new Error(chatGate.message ?? 'No AI agent is ready.')
      }
      const stageAllIfUnstaged =
        rawOptions &&
        typeof rawOptions === 'object' &&
        'stageAllIfUnstaged' in rawOptions &&
        typeof (rawOptions as { stageAllIfUnstaged?: unknown }).stageAllIfUnstaged ===
          'boolean'
          ? (rawOptions as { stageAllIfUnstaged: boolean }).stageAllIfUnstaged
          : undefined
      return services.aiCommitService.draftCommitMessage(id, { stageAllIfUnstaged })
    }
  )

  handle<GitStatusResult>(
    services,
    IPC_CHANNELS.gitAiCommit,
    async (projectId, rawRequest) => {
      const id = requireString(projectId, 'Project id')
      if (!services.aiCommitService) {
        throw new Error('AI commit service is not available.')
      }
      const gitGate = await environmentGate(services, id, 'git')
      if (gitGate && !gitGate.enabled) {
        throw new Error(gitGate.message ?? 'Git is not available.')
      }
      if (!rawRequest || typeof rawRequest !== 'object' || Array.isArray(rawRequest)) {
        throw new Error('AI commit request must be an object.')
      }
      const rec = rawRequest as Record<string, unknown>
      const message = requireString(rec.message, 'Commit message')
      if (typeof rec.stageAll !== 'boolean') {
        throw new Error('stageAll must be a boolean.')
      }
      if (rec.amend !== undefined && typeof rec.amend !== 'boolean') {
        throw new Error('amend must be a boolean.')
      }
      const request: AiCommitExecuteRequest = {
        message,
        stageAll: rec.stageAll,
        amend: rec.amend as boolean | undefined
      }
      return services.aiCommitService.executeAiCommit(id, request)
    },
    { mutating: true }
  )

  handle<SceneSyncStatus>(
    services,
    IPC_CHANNELS.sceneStatus,
    (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.sceneSyncService) {
        throw new Error('Scene sync service is not available.')
      }
      return services.sceneSyncService.getStatus(id)
    }
  )

  handle<SceneSyncStatus>(
    services,
    IPC_CHANNELS.sceneCreatePlace,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.sceneSyncService) {
        throw new Error('Scene sync service is not available.')
      }
      return services.sceneSyncService.createPlaceFile(id)
    },
    { mutating: true }
  )

  handle<SceneOpenStudioResult>(
    services,
    IPC_CHANNELS.sceneOpenInStudio,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.sceneSyncService) {
        throw new Error('Scene sync service is not available.')
      }
      const gate = await environmentGate(services, id, 'studio.rojo')
      if (gate && !gate.enabled) {
        throw new Error(gate.message ?? 'Rojo and the Rojo Studio plugin are required.')
      }
      return services.sceneSyncService.openInStudio(id)
    },
    { mutating: true }
  )

  handle<SceneSyncStatus>(
    services,
    IPC_CHANNELS.sceneDismissReload,
    async (projectId) => {
      const id = requireString(projectId, 'Project id')
      if (!services.sceneSyncService) {
        throw new Error('Scene sync service is not available.')
      }
      return services.sceneSyncService.dismissReloadNotice(id)
    },
    { mutating: true }
  )

  handle<void>(
    services,
    IPC_CHANNELS.sceneWatch,
    (projectId) => {
      const id = requireString(projectId, 'Project id')
      services.sceneSyncService?.watchProject(id)
    }
  )

  handle<void>(services, IPC_CHANNELS.sceneUnwatch, () => {
    services.sceneSyncService?.unwatch()
  })
}
