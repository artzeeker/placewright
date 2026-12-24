import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import {
  IPC_CHANNELS,
  isAgentId,
  type AcpProbeResult,
  type AgentId,
  type AgentDetection,
  type AppInfo,
  type GitBranchesResult,
  type GitCommitDetail,
  type GitHubPublishInput,
  type GitHubPublishResult,
  type GitHubPullRequestInput,
  type GitHubPullRequestResult,
  type GitHubStatusResult,
  type GitHistory,
  type GitOperationResult,
  type GitRemotesResult,
  type GitStatusResult,
  type ProjectFileTree,
  type SavedFile,
  type StudioCockpitStatus,
  type StudioConsoleResult,
  type StudioScreenshotResult,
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
import type { Logger } from '../logging/logger'
import { probeAcpConnection } from '../acp/probeAcp'
import type { ChatService } from '../chat/chatService'
import type { ScaffoldService } from '../scaffold/scaffoldService'
import { parseScaffoldCreateRequest } from '../scaffold/scaffoldService'
import type { FilesService } from '../files/filesService'
import type { GitService } from '../git/gitService'
import type { StudioService } from '../studio/studioService'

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
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'Unexpected error.'
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} is required.`)
  }
  return value
}

function handle<T>(
  services: IpcServices,
  channel: string,
  handler: (...args: unknown[]) => T | Promise<T>
): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<IpcResult<T>> => {
    try {
      return { ok: true, value: await handler(...args) }
    } catch (error) {
      const message = toErrorMessage(error)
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

export function registerIpcHandlers(services: IpcServices): void {
  handle<AppInfo>(services, IPC_CHANNELS.appInfo, () => services.appInfo())

  handle<Project[]>(services, IPC_CHANNELS.projectsList, () => services.projectService.list())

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
    return result.filePaths[0]
  })

  handle<Project>(services, IPC_CHANNELS.projectsRegister, async (folderPath) => {
    const project = services.projectService.register(requireString(folderPath, 'Folder path'))
    services.logger.info('Project registered', { projectId: project.id, path: project.path })
    return project
  })

  handle<Project>(services, IPC_CHANNELS.projectsOpen, async (projectId) => {
    const id = requireString(projectId, 'Project id')
    const project = services.projectService.open(id)
    services.settingsService.setActiveProjectId(project.id)
    services.logger.info('Project opened', { projectId: project.id })
    return project
  })

  handle<void>(services, IPC_CHANNELS.projectsRemove, async (projectId) => {
    const id = requireString(projectId, 'Project id')
    await services.chatService.closeProjectSessions(id)
    services.projectService.remove(id)
    if (services.settingsService.getSettings().activeProjectId === id) {
      services.settingsService.setActiveProjectId('')
    }
    services.logger.info('Project removed from workspace', { projectId: id })
  })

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
      return services.settingsService.setAgentOverridePath(id, launcherPath)
    }
  )

  handle<Settings>(services, IPC_CHANNELS.settingsSetActiveAgent, (agentId) => {
    return services.settingsService.setActiveAgentId(requireAgentId(agentId))
  })

  handle<AgentDetection[]>(services, IPC_CHANNELS.agentList, () => {
    const settings = services.settingsService.getSettings()
    return services.agentService.detectAll(settings.agentOverridePaths)
  })

  handle<AcpProbeResult>(services, IPC_CHANNELS.agentProbe, async (rawAgentId, projectId) => {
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
  })

  handle<ProjectFileTree>(services, IPC_CHANNELS.filesList, (projectId) => {
    return services.filesService.list(requireString(projectId, 'Project id'))
  })

  handle<TextFileContent>(services, IPC_CHANNELS.filesRead, (projectId, relativePath) => {
    return services.filesService.read(
      requireString(projectId, 'Project id'),
      requireString(relativePath, 'File path')
    )
  })

  handle<SavedFile>(services, IPC_CHANNELS.filesWrite, (projectId, relativePath, content) => {
    const id = requireString(projectId, 'Project id')
    const filePath = requireString(relativePath, 'File path')
    if (typeof content !== 'string') {
      throw new Error('File content must be a string.')
    }
    return services.filesService.write(id, filePath, content)
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitStatus, (projectId) => {
    return services.gitService.getStatus(requireString(projectId, 'Project id'))
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitInit, (projectId) => {
    return services.gitService.init(requireString(projectId, 'Project id'))
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitStage, (projectId, paths) => {
    return services.gitService.stagePaths(
      requireString(projectId, 'Project id'),
      paths
    )
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitUnstage, (projectId, paths) => {
    return services.gitService.unstagePaths(
      requireString(projectId, 'Project id'),
      paths
    )
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitCommit, (projectId, message) => {
    return services.gitService.commit(
      requireString(projectId, 'Project id'),
      message
    )
  })

  handle<GitHistory>(services, IPC_CHANNELS.gitHistory, (projectId, limit) => {
    return services.gitService.getHistory(
      requireString(projectId, 'Project id'),
      limit
    )
  })

  handle<GitCommitDetail>(services, IPC_CHANNELS.gitCommitDetail, (projectId, hash) => {
    return services.gitService.getCommitDetail(
      requireString(projectId, 'Project id'),
      hash
    )
  })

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
    }
  )

  handle<GitStatusResult>(services, IPC_CHANNELS.gitSwitchBranch, (projectId, name) => {
    return services.gitService.switchBranch(
      requireString(projectId, 'Project id'),
      name
    )
  })

  handle<GitStatusResult>(services, IPC_CHANNELS.gitDeleteBranch, (projectId, name) => {
    return services.gitService.deleteBranch(
      requireString(projectId, 'Project id'),
      name
    )
  })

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
    }
  )

  handle<GitRemotesResult>(services, IPC_CHANNELS.gitRemoveRemote, (projectId, name) => {
    return services.gitService.removeRemote(
      requireString(projectId, 'Project id'),
      name
    )
  })

  handle<GitOperationResult>(services, IPC_CHANNELS.gitFetch, (projectId, remote) => {
    return services.gitService.fetch(
      requireString(projectId, 'Project id'),
      remote
    )
  })

  handle<GitOperationResult>(services, IPC_CHANNELS.gitPull, (projectId) => {
    return services.gitService.pull(requireString(projectId, 'Project id'))
  })

  handle<GitOperationResult>(
    services,
    IPC_CHANNELS.gitPush,
    (projectId, remote, branch) => {
      return services.gitService.push(
        requireString(projectId, 'Project id'),
        remote,
        branch
      )
    }
  )

  handle<GitHubStatusResult>(services, IPC_CHANNELS.gitGithubStatus, (projectId) => {
    return services.gitService.getGitHubStatus(requireString(projectId, 'Project id'))
  })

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
    }
  )

  handle<GitHubPublishResult>(
    services,
    IPC_CHANNELS.gitPublishRepository,
    (projectId, input) => {
      return services.gitService.publishRepository(
        requireString(projectId, 'Project id'),
        input as GitHubPublishInput
      )
    }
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
    }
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

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioRojoStart,
    (projectId) => {
      return services.studioService.startRojo(requireString(projectId, 'Project id'))
    }
  )

  handle<StudioCockpitStatus>(
    services,
    IPC_CHANNELS.studioRojoStop,
    (projectId) => {
      return services.studioService.stopRojo(requireString(projectId, 'Project id'))
    }
  )

  handle<ChatSessionSummary[]>(services, IPC_CHANNELS.chatListSessions, (projectId) => {
    if (projectId === undefined || projectId === null) {
      return services.chatService.listSessions()
    }
    return services.chatService.listSessions(requireString(projectId, 'Project id'))
  })

  handle<ChatSessionDetail>(services, IPC_CHANNELS.chatCreateSession, (projectId) => {
    return services.chatService.createSession(requireString(projectId, 'Project id'))
  })

  handle<ChatSessionDetail>(services, IPC_CHANNELS.chatGetSession, (sessionId) => {
    return services.chatService.getSession(requireString(sessionId, 'Chat session id'))
  })

  handle<void>(services, IPC_CHANNELS.chatSendMessage, async (sessionId, text) => {
    const id = requireString(sessionId, 'Chat session id')
    if (typeof text !== 'string') {
      throw new Error('Message must be a string.')
    }
    await services.chatService.sendMessage(id, text)
  })

  handle<void>(services, IPC_CHANNELS.chatCancelTurn, async (sessionId) => {
    await services.chatService.cancelTurn(requireString(sessionId, 'Chat session id'))
  })

  handle<void>(services, IPC_CHANNELS.chatRespondPermission, (permissionId, optionId) => {
    const id = requireString(permissionId, 'Permission id')
    if (optionId !== null && typeof optionId !== 'string') {
      throw new Error('Permission option must be a string or null.')
    }
    services.chatService.respondPermission(id, optionId)
  })

  handle<void>(services, IPC_CHANNELS.chatCloseSession, async (sessionId) => {
    await services.chatService.closeSession(requireString(sessionId, 'Chat session id'))
  })

  handle<void>(services, IPC_CHANNELS.chatDeleteSession, async (sessionId) => {
    await services.chatService.deleteSession(requireString(sessionId, 'Chat session id'))
  })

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
        if (!Array.isArray(paths) || paths.some((filePath) => typeof filePath !== 'string')) {
          throw new Error('Change paths must be a list of file paths.')
        }
        normalizedPaths = paths as string[]
      }
      return services.chatService.decideChanges(id, turn, action, normalizedPaths)
    }
  )

  handle<ScaffoldPreflight>(services, IPC_CHANNELS.scaffoldPreflight, () =>
    services.scaffoldService.preflight()
  )

  handle<ScaffoldCreateResult>(services, IPC_CHANNELS.scaffoldCreate, async (request) => {
    const parsed = parseScaffoldCreateRequest(request)
    const created = await services.scaffoldService.create(parsed)
    const registered = services.projectService.register(created.targetPath)
    const project = services.projectService.open(registered.id)
    services.settingsService.setActiveProjectId(project.id)
    services.logger.info('Scaffolded project registered', {
      projectId: project.id,
      path: project.path
    })
    return { ...created, project }
  })
}
