import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC_CHANNELS,
  type PlacewrightApi,
  type Project,
  type Settings,
  type AppInfo,
  type AgentDetection,
  type AcpProbeResult,
  type ChatEvent,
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
  type StudioCockpitStatus,
  type StudioConsoleResult,
  type StudioScreenshotResult,
  type ProjectFileTree,
  type SavedFile,
  type TextFileContent,
  type ChangesPart,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type IpcResult,
  type ScaffoldCreateResult,
  type ScaffoldPreflight
} from '@shared/contracts'

function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcResult<T>>
}

const api: PlacewrightApi = {
  app: {
    info: () => invoke<AppInfo>(IPC_CHANNELS.appInfo)
  },
  projects: {
    list: () => invoke<Project[]>(IPC_CHANNELS.projectsList),
    pickFolder: () => invoke<string | null>(IPC_CHANNELS.projectsPickFolder),
    register: (folderPath) => invoke<Project>(IPC_CHANNELS.projectsRegister, folderPath),
    open: (projectId) => invoke<Project>(IPC_CHANNELS.projectsOpen, projectId),
    remove: (projectId) => invoke<void>(IPC_CHANNELS.projectsRemove, projectId),
    reveal: (projectId) => invoke<void>(IPC_CHANNELS.projectsReveal, projectId)
  },
  settings: {
    get: () => invoke<Settings>(IPC_CHANNELS.settingsGet),
    setAgentOverride: (agentId, launcherPath) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetAgentOverride, agentId, launcherPath),
    setActiveAgent: (agentId) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetActiveAgent, agentId)
  },
  agent: {
    list: () => invoke<AgentDetection[]>(IPC_CHANNELS.agentList),
    probe: (agentId, projectId) =>
      invoke<AcpProbeResult>(IPC_CHANNELS.agentProbe, agentId, projectId)
  },
  files: {
    list: (projectId) => invoke<ProjectFileTree>(IPC_CHANNELS.filesList, projectId),
    read: (projectId, relativePath) =>
      invoke<TextFileContent>(IPC_CHANNELS.filesRead, projectId, relativePath),
    write: (projectId, relativePath, content) =>
      invoke<SavedFile>(IPC_CHANNELS.filesWrite, projectId, relativePath, content)
  },
  git: {
    status: (projectId) => invoke<GitStatusResult>(IPC_CHANNELS.gitStatus, projectId),
    init: (projectId) => invoke<GitStatusResult>(IPC_CHANNELS.gitInit, projectId),
    stage: (projectId, paths) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitStage, projectId, paths),
    unstage: (projectId, paths) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitUnstage, projectId, paths),
    commit: (projectId, message) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitCommit, projectId, message),
    history: (projectId, limit) =>
      invoke<GitHistory>(IPC_CHANNELS.gitHistory, projectId, limit),
    commitDetail: (projectId, hash) =>
      invoke<GitCommitDetail>(IPC_CHANNELS.gitCommitDetail, projectId, hash),
    branches: (projectId) =>
      invoke<GitBranchesResult>(IPC_CHANNELS.gitBranches, projectId),
    createBranch: (projectId, name, switchTo) =>
      invoke<GitStatusResult>(
        IPC_CHANNELS.gitCreateBranch,
        projectId,
        name,
        switchTo
      ),
    switchBranch: (projectId, name) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitSwitchBranch, projectId, name),
    deleteBranch: (projectId, name) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitDeleteBranch, projectId, name),
    remotes: (projectId) =>
      invoke<GitRemotesResult>(IPC_CHANNELS.gitRemotes, projectId),
    addRemote: (projectId, name, url) =>
      invoke<GitRemotesResult>(IPC_CHANNELS.gitAddRemote, projectId, name, url),
    removeRemote: (projectId, name) =>
      invoke<GitRemotesResult>(IPC_CHANNELS.gitRemoveRemote, projectId, name),
    fetch: (projectId, remote) =>
      invoke<GitOperationResult>(IPC_CHANNELS.gitFetch, projectId, remote),
    pull: (projectId) =>
      invoke<GitOperationResult>(IPC_CHANNELS.gitPull, projectId),
    push: (projectId, remote, branch) =>
      invoke<GitOperationResult>(
        IPC_CHANNELS.gitPush,
        projectId,
        remote,
        branch
      ),
    githubStatus: (projectId) =>
      invoke<GitHubStatusResult>(IPC_CHANNELS.gitGithubStatus, projectId),
    openGitHub: (projectId, url) =>
      invoke<void>(IPC_CHANNELS.gitOpenGithub, projectId, url),
    createPullRequest: (projectId, input?: GitHubPullRequestInput) =>
      invoke<GitHubPullRequestResult>(
        IPC_CHANNELS.gitCreatePullRequest,
        projectId,
        input
      ),
    publishRepository: (projectId, input: GitHubPublishInput) =>
      invoke<GitHubPublishResult>(
        IPC_CHANNELS.gitPublishRepository,
        projectId,
        input
      )
  },
  studio: {
    status: (projectId, refresh) =>
      invoke<StudioCockpitStatus>(
        IPC_CHANNELS.studioStatus,
        projectId,
        refresh
      ),
    setPlay: (projectId, studioId, isStart) =>
      invoke<StudioCockpitStatus>(
        IPC_CHANNELS.studioSetPlay,
        projectId,
        studioId,
        isStart
      ),
    console: (projectId, studioId) =>
      invoke<StudioConsoleResult>(
        IPC_CHANNELS.studioConsole,
        projectId,
        studioId
      ),
    screenshot: (projectId, studioId) =>
      invoke<StudioScreenshotResult>(
        IPC_CHANNELS.studioScreenshot,
        projectId,
        studioId
      ),
    rojoStart: (projectId) =>
      invoke<StudioCockpitStatus>(
        IPC_CHANNELS.studioRojoStart,
        projectId
      ),
    rojoStop: (projectId) =>
      invoke<StudioCockpitStatus>(
        IPC_CHANNELS.studioRojoStop,
        projectId
      )
  },
  chat: {
    listSessions: (projectId) =>
      invoke<ChatSessionSummary[]>(IPC_CHANNELS.chatListSessions, projectId),
    createSession: (projectId) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatCreateSession, projectId),
    getSession: (sessionId) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatGetSession, sessionId),
    sendMessage: (sessionId, text) =>
      invoke<void>(IPC_CHANNELS.chatSendMessage, sessionId, text),
    cancelTurn: (sessionId) => invoke<void>(IPC_CHANNELS.chatCancelTurn, sessionId),
    respondPermission: (permissionId, optionId) =>
      invoke<void>(IPC_CHANNELS.chatRespondPermission, permissionId, optionId),
    closeSession: (sessionId) => invoke<void>(IPC_CHANNELS.chatCloseSession, sessionId),
    deleteSession: (sessionId) => invoke<void>(IPC_CHANNELS.chatDeleteSession, sessionId),
    decideChanges: (sessionId, turnId, action, paths = null) =>
      invoke<ChangesPart>(
        IPC_CHANNELS.chatDecideChanges,
        sessionId,
        turnId,
        action,
        paths
      ),
    onEvent: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: ChatEvent): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.chatEvent, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.chatEvent, wrapped)
      }
    }
  },
  scaffold: {
    preflight: () => invoke<ScaffoldPreflight>(IPC_CHANNELS.scaffoldPreflight),
    create: (request) =>
      invoke<ScaffoldCreateResult>(IPC_CHANNELS.scaffoldCreate, request)
  }
}

if (!process.contextIsolated) {
  throw new Error('Placewright requires context isolation to be enabled.')
}

contextBridge.exposeInMainWorld('placewright', api)
