import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import {
  IPC_CHANNELS,
  type AddCustomAgentInput,
  type AgentFeature,
  type AgentId,
  type AgentInstallProgressEvent,
  type AgentInstallResult,
  type AgentModelsResult,
  type GitHubAuthStatus,
  type GitHubDeviceFlowPollResult,
  type GitHubDeviceFlowStart,
  type InstallableAgentSummary,
  type McpPresetSummary,
  type NodeRuntimeStatus,
  type StudioVfsGrantsStatus,
  type AppPreferencesUpdate,
  type AppUpdateStatus,
  type ChatPermissionMode,
  type ChatMediaPayload,
  type FileSearchOptions,
  type ChatSendMessageOptions,
  type CreateChatSessionOptions,
  type RewindChatSessionRequest,
  type RewindChatSessionResult,
  type RequestChangesResult,
  type CustomAgentConfig,
  type FeatureAgentConfig,
  type AssetBinaryPayload,
  type AssetCatalogSyncResult,
  type AssetEditParams,
  type AssetExportResult,
  type AssetGenerateRequest,
  type AssetGenerationEvent,
  type AssetImportBufferInput,
  type AssetLodReport,
  type AssetMetaUpdateInput,
  type AssetRefineRequest,
  type AssetSplitResult,
  type AssetTemplateSummary,
  type AssetUploadEvent,
  type AssetUploadResult,
  type AssetUploadRouteStatus,
  type AssetVisualCritiqueRequest,
  type AssetVisualCritiqueResult,
  type McpProbeResult,
  type ProceduralParamValues,
  type ProjectAssetBudgetSummary,
  type ProjectAssetDetail,
  type ProjectAssetSummary,
  type RobloxAssetProfile,
  type RobloxOpenCloudStatus,
  type RobloxOpenCloudUpdateInput,
  type StudioAssetInsertCapabilities,
  type StudioInsertAssetRequest,
  type StudioInsertAssetResult,
  type StudioPermissionRequestResult,
  type McpServerInput,
  type McpServerView,
  type RoblueApi,
  type Project,
  type Settings,
  type AppInfo,
  type AgentDetection,
  type AcpProbeResult,
  type ChatEvent,
  type ChatExportResult,
  type FileChangedEvent,
  type FileNode,
  type FileSearchResult,
  type FileWriteOptions,
  type GameKitInstallPreview,
  type GameKitInstallRequest,
  type GameKitInstallResult,
  type GameKitSummary,
  type CreatorStoreInspectResult,
  type CreatorStoreSearchResult,
  type RoblueMcpServerStatus,
  type RoblueMcpTokenResult,
  type AuditAiPromptResult,
  type AuditScanResult,
  type MarketGameHistoryPoint,
  type MarketSnapshotView,
  type FfmpegStatus,
  type PromoCopyDraft,
  type PromoRenderProgressEvent,
  type PromoRenderResult,
  type PhoneCompanionStatus,
  type GitCloneInput,
  type GitCloneResult,
  type GitBranchesResult,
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
  type ProjectChangesEntry,
  type StudioCockpitStatus,
  type StudioConsoleResult,
  type StudioSaveScreenshotResult,
  type StudioScreenshotResult,
  type ProjectFileTree,
  type SavedFile,
  type SeleneLintResult,
  type StyLuaFormatResult,
  type TextFileContent,
  type ChangesPart,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type IpcResult,
  type PermissionAuditEntry,
  type PlaybookChapterDetail,
  type PlaybookChapterSummary,
  type ProjectEnvironmentSetupResult,
  type ProjectEnvironmentStatus,
  type ProjectEnvironmentToolId,
  type ProjectMapPreview,
  type ProjectPlaybookConfig,
  type ProjectPlaybookConfigUpdate,
  type RolePresetSummary,
  type MachineEnvironmentStatus,
  type OnboardingState,
  type ProjectInitInspection,
  type ProjectInitRequest,
  type ProjectInitResult,
  type AiCommitDraft,
  type AiCommitExecuteRequest,
  type SceneOpenStudioResult,
  type SceneSyncStatus,
  type SceneUpdatedEvent,
  type SetupInstallResult,
  type SetupInstallRokitToolsRequest,
  type SetupInstallToolRequest,
  type SetupProgressEvent,
  type SetupRokitToolId,
  type SetupStudioLaunchMode,
  type SetupStudioLaunchResult,
  type ToolchainPinsSnapshot,
  type ToolchainUpdateCheck,
  type ToolchainUpdateResult,
  type ScaffoldCreateResult,
  type ScaffoldPreflight
} from '@shared/contracts'

function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcResult<T>>
}

const api: RoblueApi = {
  app: {
    info: () => invoke<AppInfo>(IPC_CHANNELS.appInfo),
    setUnsavedChanges: (dirty) =>
      invoke<void>(IPC_CHANNELS.appSetUnsavedChanges, dirty)
  },
  projects: {
    list: () => invoke<Project[]>(IPC_CHANNELS.projectsList),
    pickFolder: () => invoke<string | null>(IPC_CHANNELS.projectsPickFolder),
    register: (folderPath) => invoke<Project>(IPC_CHANNELS.projectsRegister, folderPath),
    open: (projectId) => invoke<Project>(IPC_CHANNELS.projectsOpen, projectId),
    remove: (projectId) => invoke<void>(IPC_CHANNELS.projectsRemove, projectId),
    reveal: (projectId) => invoke<void>(IPC_CHANNELS.projectsReveal, projectId),
    relocate: (projectId, folderPath) =>
      invoke<Project>(IPC_CHANNELS.projectsRelocate, projectId, folderPath)
  },
  settings: {
    get: () => invoke<Settings>(IPC_CHANNELS.settingsGet),
    setAgentOverride: (agentId, launcherPath) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetAgentOverride, agentId, launcherPath),
    setActiveAgent: (agentId) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetActiveAgent, agentId),
    pickAgentOverride: (agentId) =>
      invoke<string | null>(IPC_CHANNELS.settingsPickAgentOverride, agentId),
    setDesktopNotifications: (enabled) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetDesktopNotifications, enabled),
    setAutoCheckUpdates: (enabled) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetAutoCheckUpdates, enabled),
    setAppPreferences: (input: AppPreferencesUpdate) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetAppPreferences, input),
    setDefaultAgentModel: (agentId, modelId) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetDefaultAgentModel, agentId, modelId),
    setDefaultAgentEffort: (agentId, effort) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetDefaultAgentEffort, agentId, effort),
    setDefaultAgentPermission: (agentId, mode) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetDefaultAgentPermission, agentId, mode),
    setFeatureAgent: (feature: AgentFeature, config: FeatureAgentConfig) =>
      invoke<Settings>(IPC_CHANNELS.settingsSetFeatureAgent, feature, config),
    getRobloxOpenCloud: () =>
      invoke<RobloxOpenCloudStatus>(IPC_CHANNELS.settingsGetRobloxOpenCloud),
    setRobloxOpenCloud: (input: RobloxOpenCloudUpdateInput) =>
      invoke<RobloxOpenCloudStatus>(IPC_CHANNELS.settingsSetRobloxOpenCloud, input)
  },
  github: {
    authStatus: (refresh) =>
      invoke<GitHubAuthStatus>(IPC_CHANNELS.githubAuthStatus, refresh),
    startDeviceFlow: (clientId) =>
      invoke<GitHubDeviceFlowStart>(IPC_CHANNELS.githubAuthStartDeviceFlow, clientId),
    pollDeviceFlow: (deviceCode, clientId) =>
      invoke<GitHubDeviceFlowPollResult>(
        IPC_CHANNELS.githubAuthPollDeviceFlow,
        deviceCode,
        clientId
      ),
    setToken: (token) =>
      invoke<GitHubAuthStatus>(IPC_CHANNELS.githubAuthSetToken, token),
    setOAuthClientId: (clientId) =>
      invoke<GitHubAuthStatus>(IPC_CHANNELS.githubAuthSetOAuthClientId, clientId),
    signOut: () => invoke<GitHubAuthStatus>(IPC_CHANNELS.githubAuthSignOut)
  },
  updater: {
    getStatus: () => invoke<AppUpdateStatus>(IPC_CHANNELS.updaterGetStatus),
    check: () => invoke<AppUpdateStatus>(IPC_CHANNELS.updaterCheck),
    download: () => invoke<AppUpdateStatus>(IPC_CHANNELS.updaterDownload),
    install: () => invoke<void>(IPC_CHANNELS.updaterInstall),
    onStatusChanged: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: AppUpdateStatus): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.updaterStatusChanged, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.updaterStatusChanged, wrapped)
      }
    }
  },
  agent: {
    list: () => invoke<AgentDetection[]>(IPC_CHANNELS.agentList),
    probe: (agentId, projectId) =>
      invoke<AcpProbeResult>(IPC_CHANNELS.agentProbe, agentId, projectId),
    listModels: (agentId, projectId, refresh) =>
      invoke<AgentModelsResult>(
        IPC_CHANNELS.agentListModels,
        agentId,
        projectId,
        refresh
      ),
    addCustom: (input: AddCustomAgentInput) =>
      invoke<CustomAgentConfig>(IPC_CHANNELS.agentAddCustom, input),
    removeCustom: (agentId) =>
      invoke<void>(IPC_CHANNELS.agentRemoveCustom, agentId),
    listInstallable: () =>
      invoke<InstallableAgentSummary[]>(IPC_CHANNELS.agentListInstallable),
    install: (agentId) =>
      invoke<AgentInstallResult>(IPC_CHANNELS.agentInstall, agentId),
    cancelInstall: () => invoke<void>(IPC_CHANNELS.agentCancelInstall),
    onInstallProgress: (listener) => {
      const wrapped = (
        _event: IpcRendererEvent,
        payload: AgentInstallProgressEvent
      ): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.agentInstallProgress, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.agentInstallProgress, wrapped)
      }
    }
  },
  mcp: {
    list: (refresh) => invoke<McpServerView[]>(IPC_CHANNELS.mcpList, refresh),
    create: (input: McpServerInput) =>
      invoke<McpServerView>(IPC_CHANNELS.mcpCreate, input),
    update: (id, input: McpServerInput) =>
      invoke<McpServerView>(IPC_CHANNELS.mcpUpdate, id, input),
    setEnabled: (id, enabled) =>
      invoke<McpServerView>(IPC_CHANNELS.mcpSetEnabled, id, enabled),
    delete: (id) => invoke<void>(IPC_CHANNELS.mcpDelete, id),
    probe: (id) => invoke<McpProbeResult>(IPC_CHANNELS.mcpProbe, id),
    pickCommand: () => invoke<string | null>(IPC_CHANNELS.mcpPickCommand),
    listPresets: () => invoke<McpPresetSummary[]>(IPC_CHANNELS.mcpListPresets),
    enablePreset: (presetId) =>
      invoke<McpServerView>(IPC_CHANNELS.mcpEnablePreset, presetId)
  },
  files: {
    list: (projectId) => invoke<ProjectFileTree>(IPC_CHANNELS.filesList, projectId),
    read: (projectId, relativePath) =>
      invoke<TextFileContent>(IPC_CHANNELS.filesRead, projectId, relativePath),
    write: (projectId, relativePath, content, options?: FileWriteOptions) =>
      invoke<SavedFile>(
        IPC_CHANNELS.filesWrite,
        projectId,
        relativePath,
        content,
        options
      ),
    createFile: (projectId, relativePath, content) =>
      invoke<SavedFile>(
        IPC_CHANNELS.filesCreateFile,
        projectId,
        relativePath,
        content
      ),
    createDirectory: (projectId, relativePath) =>
      invoke<FileNode>(
        IPC_CHANNELS.filesCreateDirectory,
        projectId,
        relativePath
      ),
    rename: (projectId, oldRelativePath, newRelativePath) =>
      invoke<void>(
        IPC_CHANNELS.filesRename,
        projectId,
        oldRelativePath,
        newRelativePath
      ),
    delete: (projectId, relativePath) =>
      invoke<void>(IPC_CHANNELS.filesDelete, projectId, relativePath),
    search: (projectId, query, options?: boolean | FileSearchOptions) =>
      invoke<FileSearchResult>(
        IPC_CHANNELS.filesSearch,
        projectId,
        query,
        options
      ),
    watch: (projectId) =>
      invoke<void>(IPC_CHANNELS.filesWatch, projectId),
    unwatch: () => invoke<void>(IPC_CHANNELS.filesUnwatch),
    getPathForFile: (file: File) => {
      try {
        return webUtils.getPathForFile(file) || null
      } catch {
        return null
      }
    },
    onChanged: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: FileChangedEvent): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.filesChanged, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.filesChanged, wrapped)
      }
    },
    formatStylua: (projectId, relativePath, content) =>
      invoke<StyLuaFormatResult>(
        IPC_CHANNELS.filesFormatStylua,
        projectId,
        relativePath,
        content
      ),
    lintSelene: (projectId) =>
      invoke<SeleneLintResult>(IPC_CHANNELS.filesLintSelene, projectId)
  },
  git: {
    status: (projectId) => invoke<GitStatusResult>(IPC_CHANNELS.gitStatus, projectId),
    init: (projectId) => invoke<GitStatusResult>(IPC_CHANNELS.gitInit, projectId),
    stage: (projectId, paths) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitStage, projectId, paths),
    unstage: (projectId, paths) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitUnstage, projectId, paths),
    commit: (projectId, message, options?: GitCommitOptions) =>
      invoke<GitStatusResult>(
        IPC_CHANNELS.gitCommit,
        projectId,
        message,
        options
      ),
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
      ),
    workingTreeDiff: (projectId, relativePath, staged) =>
      invoke<GitWorkingTreeDiff>(
        IPC_CHANNELS.gitWorkingTreeDiff,
        projectId,
        relativePath,
        staged
      ),
    discard: (projectId, paths) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitDiscard, projectId, paths),
    setIdentity: (projectId, name, email) =>
      invoke<void>(IPC_CHANNELS.gitSetIdentity, projectId, name, email),
    continueOperation: (projectId) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitContinueOperation, projectId),
    abortOperation: (projectId) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitAbortOperation, projectId),
    stashList: (projectId) =>
      invoke<GitStashEntry[]>(IPC_CHANNELS.gitStashList, projectId),
    stashPush: (projectId, message, includeUntracked) =>
      invoke<GitStatusResult>(
        IPC_CHANNELS.gitStashPush,
        projectId,
        message,
        includeUntracked
      ),
    stashPop: (projectId, ref) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitStashPop, projectId, ref),
    stashDrop: (projectId, ref) =>
      invoke<GitStashEntry[]>(IPC_CHANNELS.gitStashDrop, projectId, ref),
    clone: (input: GitCloneInput) =>
      invoke<GitCloneResult>(IPC_CHANNELS.gitClone, input),
    aiDraftCommit: (
      projectId: string,
      options?: {
        stageAllIfUnstaged?: boolean
        agentId?: AgentId
        modelId?: string | null
        effort?: string | null
      }
    ) =>
      invoke<AiCommitDraft>(IPC_CHANNELS.gitAiDraftCommit, projectId, options),
    aiCommit: (projectId: string, request: AiCommitExecuteRequest) =>
      invoke<GitStatusResult>(IPC_CHANNELS.gitAiCommit, projectId, request)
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
    saveScreenshot: (projectId, dataUrl, suggestedName) =>
      invoke<StudioSaveScreenshotResult>(
        IPC_CHANNELS.studioSaveScreenshot,
        projectId,
        dataUrl,
        suggestedName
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
      ),
    vfsGrants: () =>
      invoke<StudioVfsGrantsStatus>(IPC_CHANNELS.studioVfsGrants)
  },
  chat: {
    listSessions: (projectId) =>
      invoke<ChatSessionSummary[]>(IPC_CHANNELS.chatListSessions, projectId),
    createSession: (projectId, options?: CreateChatSessionOptions) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatCreateSession, projectId, options),
    getSession: (sessionId) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatGetSession, sessionId),
    sendMessage: (sessionId, text, options?: ChatSendMessageOptions) =>
      options !== undefined
        ? invoke<void>(IPC_CHANNELS.chatSendMessage, sessionId, text, options)
        : invoke<void>(IPC_CHANNELS.chatSendMessage, sessionId, text),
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
    listChanges: (projectId) =>
      invoke<ProjectChangesEntry[]>(IPC_CHANNELS.chatListChanges, projectId),
    runQaPlaytest: (request) =>
      invoke<ChangesPart>(IPC_CHANNELS.chatRunQaPlaytest, request),
    cancelQaPlaytest: (sessionId, turnId) =>
      invoke<void>(IPC_CHANNELS.chatCancelQaPlaytest, sessionId, turnId),
    attachQaSnapshot: (request) =>
      invoke<ChangesPart>(IPC_CHANNELS.chatAttachQaSnapshot, request),
    readQaImage: (imagePath) =>
      invoke<string>(IPC_CHANNELS.chatReadQaImage, imagePath),
    readMedia: (projectId, rawPath) =>
      invoke<ChatMediaPayload>(IPC_CHANNELS.chatReadMedia, projectId, rawPath),
    revealMedia: (projectId, rawPath) =>
      invoke<void>(IPC_CHANNELS.chatRevealMedia, projectId, rawPath),
    requestChanges: (input) =>
      invoke<RequestChangesResult>(IPC_CHANNELS.chatRequestChanges, input),
    restartSession: (sessionId) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatRestartSession, sessionId),
    rewindSession: (request: RewindChatSessionRequest) =>
      invoke<RewindChatSessionResult>(IPC_CHANNELS.chatRewindSession, request),
    getGuidance: (projectId) =>
      invoke<string | null>(IPC_CHANNELS.chatGetGuidance, projectId),
    renameSession: (sessionId, title) =>
      invoke<ChatSessionSummary>(
        IPC_CHANNELS.chatRenameSession,
        sessionId,
        title
      ),
    setSessionPinned: (sessionId, pinned) =>
      invoke<ChatSessionSummary>(
        IPC_CHANNELS.chatSetSessionPinned,
        sessionId,
        pinned
      ),
    setPermissionMode: (sessionId, mode: ChatPermissionMode) =>
      invoke<ChatSessionSummary>(
        IPC_CHANNELS.chatSetPermissionMode,
        sessionId,
        mode
      ),
    exportSession: (sessionId) =>
      invoke<ChatExportResult>(IPC_CHANNELS.chatExportSession, sessionId),
    listPermissionAudit: (projectId, limit) =>
      invoke<PermissionAuditEntry[]>(
        IPC_CHANNELS.chatListPermissionAudit,
        projectId,
        limit
      ),
    setConfigOption: (sessionId, configId, value) =>
      invoke<ChatSessionDetail>(
        IPC_CHANNELS.chatSetConfigOption,
        sessionId,
        configId,
        value
      ),
    switchAgent: (sessionId, config) =>
      invoke<ChatSessionDetail>(IPC_CHANNELS.chatSwitchAgent, sessionId, config),
    killBackgroundCommand: (sessionId, commandId) =>
      invoke<void>(IPC_CHANNELS.chatKillBackgroundCommand, sessionId, commandId),
    dismissBackgroundCommand: (sessionId, commandId) =>
      invoke<void>(IPC_CHANNELS.chatDismissBackgroundCommand, sessionId, commandId),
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
  playbook: {
    list: () =>
      invoke<{ chapters: PlaybookChapterSummary[]; roles: RolePresetSummary[] }>(
        IPC_CHANNELS.playbookList
      ),
    getChapter: (chapterId) =>
      invoke<PlaybookChapterDetail>(IPC_CHANNELS.playbookGetChapter, chapterId),
    getProjectConfig: (projectId) =>
      invoke<ProjectPlaybookConfig>(IPC_CHANNELS.playbookGetProjectConfig, projectId),
    setProjectConfig: (projectId, update: ProjectPlaybookConfigUpdate) =>
      invoke<ProjectPlaybookConfig>(
        IPC_CHANNELS.playbookSetProjectConfig,
        projectId,
        update
      ),
    mapProject: (projectId) =>
      invoke<ProjectMapPreview>(IPC_CHANNELS.playbookMapProject, projectId),
    applyProjectMap: (projectId, mergedAgentsMd) =>
      invoke<{ saved: boolean; path: string }>(
        IPC_CHANNELS.playbookApplyProjectMap,
        projectId,
        mergedAgentsMd
      )
  },
  kits: {
    list: (projectId) => invoke<GameKitSummary[]>(IPC_CHANNELS.kitsList, projectId),
    preview: (projectId, kitIds) =>
      invoke<GameKitInstallPreview>(IPC_CHANNELS.kitsPreview, projectId, kitIds),
    install: (request: GameKitInstallRequest) =>
      invoke<GameKitInstallResult>(IPC_CHANNELS.kitsInstall, request)
  },
  creatorStore: {
    search: (request) =>
      invoke<CreatorStoreSearchResult>(IPC_CHANNELS.creatorStoreSearch, request),
    inspect: (assetId, knownItem) =>
      invoke<CreatorStoreInspectResult>(
        IPC_CHANNELS.creatorStoreInspect,
        assetId,
        knownItem
      ),
    insert: (request) =>
      invoke<StudioInsertAssetResult>(IPC_CHANNELS.creatorStoreInsert, request)
  },
  roblueMcp: {
    getStatus: () => invoke<RoblueMcpServerStatus>(IPC_CHANNELS.roblueMcpStatus),
    setEnabled: (enabled) =>
      invoke<RoblueMcpServerStatus>(IPC_CHANNELS.roblueMcpSetEnabled, enabled),
    rotateToken: () =>
      invoke<RoblueMcpTokenResult>(IPC_CHANNELS.roblueMcpRotateToken),
    revokeToken: () =>
      invoke<RoblueMcpServerStatus>(IPC_CHANNELS.roblueMcpRevokeToken),
    revealToken: () =>
      invoke<string | null>(IPC_CHANNELS.roblueMcpRevealToken),
    dismissPlan: (planId) =>
      invoke<RoblueMcpServerStatus>(IPC_CHANNELS.roblueMcpDismissPlan, planId)
  },
  audit: {
    scan: (request) => invoke<AuditScanResult>(IPC_CHANNELS.auditScan, request),
    buildAiPrompt: (request) =>
      invoke<AuditAiPromptResult>(IPC_CHANNELS.auditBuildAiPrompt, request)
  },
  market: {
    getSnapshot: () => invoke<MarketSnapshotView>(IPC_CHANNELS.marketGetSnapshot),
    refresh: () => invoke<MarketSnapshotView>(IPC_CHANNELS.marketRefresh),
    gameHistory: (universeId, limit) =>
      invoke<MarketGameHistoryPoint[]>(
        IPC_CHANNELS.marketGameHistory,
        universeId,
        limit
      )
  },
  media: {
    ffmpegStatus: () => invoke<FfmpegStatus>(IPC_CHANNELS.mediaFfmpegStatus),
    installFfmpeg: () => invoke<FfmpegStatus>(IPC_CHANNELS.mediaInstallFfmpeg),
    pickClip: () => invoke<string | null>(IPC_CHANNELS.mediaPickClip),
    draftCopy: (request) =>
      invoke<PromoCopyDraft>(IPC_CHANNELS.mediaDraftCopy, request),
    renderPromo: (request) =>
      invoke<PromoRenderResult>(IPC_CHANNELS.mediaRenderPromo, request),
    cancelRender: () => invoke<void>(IPC_CHANNELS.mediaCancelRender),
    onRenderProgress: (listener) => {
      const wrapped = (
        _event: IpcRendererEvent,
        payload: PromoRenderProgressEvent
      ): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.mediaRenderProgress, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.mediaRenderProgress, wrapped)
      }
    }
  },
  companion: {
    getStatus: () => invoke<PhoneCompanionStatus>(IPC_CHANNELS.companionStatus),
    enable: (bindAddress) =>
      invoke<PhoneCompanionStatus>(IPC_CHANNELS.companionEnable, bindAddress),
    disable: () => invoke<PhoneCompanionStatus>(IPC_CHANNELS.companionDisable),
    rotateToken: () =>
      invoke<PhoneCompanionStatus>(IPC_CHANNELS.companionRotateToken)
  },
  scaffold: {
    preflight: () => invoke<ScaffoldPreflight>(IPC_CHANNELS.scaffoldPreflight),
    create: (request) =>
      invoke<ScaffoldCreateResult>(IPC_CHANNELS.scaffoldCreate, request)
  },
  environment: {
    status: (projectId, refresh) =>
      invoke<ProjectEnvironmentStatus>(
        IPC_CHANNELS.environmentStatus,
        projectId,
        refresh
      ),
    setup: (projectId) =>
      invoke<ProjectEnvironmentSetupResult>(
        IPC_CHANNELS.environmentSetup,
        projectId
      ),
    openInstall: (toolId: ProjectEnvironmentToolId) =>
      invoke<void>(IPC_CHANNELS.environmentOpenInstall, toolId)
  },
  setup: {
    getState: () => invoke<OnboardingState>(IPC_CHANNELS.setupGetState),
    scan: (refresh) =>
      invoke<MachineEnvironmentStatus>(IPC_CHANNELS.setupScan, refresh),
    getDefaultProjectsDir: () =>
      invoke<string>(IPC_CHANNELS.setupGetDefaultProjectsDir),
    pickDefaultProjectsDir: () =>
      invoke<string | null>(IPC_CHANNELS.setupPickDefaultProjectsDir),
    suggestProjectName: (parentDir?: string) =>
      invoke<string>(IPC_CHANNELS.setupSuggestProjectName, parentDir),
    getLatestToolchainPins: (refresh?: boolean) =>
      invoke<ToolchainPinsSnapshot>(
        IPC_CHANNELS.setupGetLatestToolchainPins,
        refresh
      ),
    checkProjectToolUpdates: (projectId: string) =>
      invoke<ToolchainUpdateCheck>(
        IPC_CHANNELS.setupCheckProjectToolUpdates,
        projectId
      ),
    updateProjectTools: (projectId: string, tools?: SetupRokitToolId[]) =>
      invoke<ToolchainUpdateResult>(
        IPC_CHANNELS.setupUpdateProjectTools,
        projectId,
        tools
      ),
    installTool: (request: SetupInstallToolRequest) =>
      invoke<SetupInstallResult>(IPC_CHANNELS.setupInstallTool, request),
    installRokitTools: (request: SetupInstallRokitToolsRequest) =>
      invoke<SetupInstallResult>(IPC_CHANNELS.setupInstallRokitTools, request),
    installRojoPlugin: (projectId?: string) =>
      invoke<SetupInstallResult>(IPC_CHANNELS.setupInstallRojoPlugin, projectId),
    launchStudioInstaller: (mode: SetupStudioLaunchMode) =>
      invoke<SetupStudioLaunchResult>(
        IPC_CHANNELS.setupLaunchStudioInstaller,
        mode
      ),
    openPluginsFolder: () =>
      invoke<void>(IPC_CHANNELS.setupOpenPluginsFolder),
    cancelInstall: (operationId?: string) =>
      invoke<void>(IPC_CHANNELS.setupCancelInstall, operationId),
    inspectProject: (projectId: string) =>
      invoke<ProjectInitInspection>(IPC_CHANNELS.setupInspectProject, projectId),
    initializeProject: (request: ProjectInitRequest) =>
      invoke<ProjectInitResult>(IPC_CHANNELS.setupInitializeProject, request),
    completeOnboarding: () =>
      invoke<OnboardingState>(IPC_CHANNELS.setupCompleteOnboarding),
    resetOnboarding: () =>
      invoke<OnboardingState>(IPC_CHANNELS.setupResetOnboarding),
    nodeStatus: () =>
      invoke<NodeRuntimeStatus>(IPC_CHANNELS.setupNodeStatus),
    installNode: () =>
      invoke<SetupInstallResult>(IPC_CHANNELS.setupInstallNode),
    onProgress: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: SetupProgressEvent): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.setupProgress, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.setupProgress, wrapped)
      }
    }
  },
  scene: {
    status: (projectId: string) =>
      invoke<SceneSyncStatus>(IPC_CHANNELS.sceneStatus, projectId),
    createPlace: (projectId: string) =>
      invoke<SceneSyncStatus>(IPC_CHANNELS.sceneCreatePlace, projectId),
    openInStudio: (projectId: string) =>
      invoke<SceneOpenStudioResult>(IPC_CHANNELS.sceneOpenInStudio, projectId),
    dismissReload: (projectId: string) =>
      invoke<SceneSyncStatus>(IPC_CHANNELS.sceneDismissReload, projectId),
    watch: (projectId: string) =>
      invoke<void>(IPC_CHANNELS.sceneWatch, projectId),
    unwatch: () => invoke<void>(IPC_CHANNELS.sceneUnwatch),
    onUpdated: (listener) => {
      const wrapped = (_event: IpcRendererEvent, payload: SceneUpdatedEvent): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.sceneUpdated, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.sceneUpdated, wrapped)
      }
    }
  },
  assets: {
    list: (projectId: string) =>
      invoke<ProjectAssetSummary[]>(IPC_CHANNELS.assetsList, projectId),
    get: (projectId: string, assetId: string) =>
      invoke<ProjectAssetDetail>(IPC_CHANNELS.assetsGet, projectId, assetId),
    readBinary: (
      projectId: string,
      assetId: string,
      variant?: 'model' | 'source' | 'lod1' | 'lod2'
    ) =>
      invoke<AssetBinaryPayload>(
        IPC_CHANNELS.assetsReadBinary,
        projectId,
        assetId,
        variant
      ),
    pickImportFile: () =>
      invoke<string | null>(IPC_CHANNELS.assetsPickImportFile),
    importFile: (
      projectId: string,
      filePath: string,
      profile?: RobloxAssetProfile
    ) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsImportFile,
        projectId,
        filePath,
        profile
      ),
    importBuffer: (input: AssetImportBufferInput) =>
      invoke<ProjectAssetDetail>(IPC_CHANNELS.assetsImportBuffer, input),
    templates: () => invoke<AssetTemplateSummary[]>(IPC_CHANNELS.assetsTemplates),
    createFromTemplate: (
      projectId: string,
      templateId: string,
      name?: string
    ) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsCreateFromTemplate,
        projectId,
        templateId,
        name
      ),
    generate: (request: AssetGenerateRequest) =>
      invoke<ProjectAssetDetail>(IPC_CHANNELS.assetsGenerate, request),
    cancelGenerate: (jobId?: string) =>
      invoke<void>(IPC_CHANNELS.assetsCancelGenerate, jobId),
    refine: (request: AssetRefineRequest) =>
      invoke<ProjectAssetDetail>(IPC_CHANNELS.assetsRefine, request),
    restoreRevision: (projectId, assetId, revisionId) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsRestoreRevision,
        projectId,
        assetId,
        revisionId
      ),
    updateParams: (
      projectId: string,
      assetId: string,
      paramValues: ProceduralParamValues
    ) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsUpdateParams,
        projectId,
        assetId,
        paramValues
      ),
    updateCode: (projectId: string, assetId: string, code: string) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsUpdateCode,
        projectId,
        assetId,
        code
      ),
    applyEdits: (
      projectId: string,
      assetId: string,
      editParams: AssetEditParams
    ) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsApplyEdits,
        projectId,
        assetId,
        editParams
      ),
    autoFix: (projectId: string, assetId: string) =>
      invoke<ProjectAssetDetail>(IPC_CHANNELS.assetsAutoFix, projectId, assetId),
    resetEdits: (projectId: string, assetId: string) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsResetEdits,
        projectId,
        assetId
      ),
    updateMeta: (
      projectId: string,
      assetId: string,
      patch: AssetMetaUpdateInput
    ) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsUpdateMeta,
        projectId,
        assetId,
        patch
      ),
    saveThumbnail: (projectId: string, assetId: string, dataUrl: string) =>
      invoke<ProjectAssetDetail>(
        IPC_CHANNELS.assetsSaveThumbnail,
        projectId,
        assetId,
        dataUrl
      ),
    delete: (projectId: string, assetId: string) =>
      invoke<void>(IPC_CHANNELS.assetsDelete, projectId, assetId),
    exportGlb: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(IPC_CHANNELS.assetsExportGlb, projectId, assetId),
    exportObj: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(IPC_CHANNELS.assetsExportObj, projectId, assetId),
    exportPbrPack: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(
        IPC_CHANNELS.assetsExportPbrPack,
        projectId,
        assetId
      ),
    exportRbxmx: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(
        IPC_CHANNELS.assetsExportRbxmx,
        projectId,
        assetId
      ),
    visualCritique: (request: AssetVisualCritiqueRequest) =>
      invoke<AssetVisualCritiqueResult>(
        IPC_CHANNELS.assetsVisualCritique,
        request
      ),
    reveal: (projectId: string, assetId: string) =>
      invoke<void>(IPC_CHANNELS.assetsReveal, projectId, assetId),
    syncCatalog: (projectId: string) =>
      invoke<AssetCatalogSyncResult>(IPC_CHANNELS.assetsSyncCatalog, projectId),
    uploadRoblox: (projectId: string, assetId: string) =>
      invoke<AssetUploadResult>(
        IPC_CHANNELS.assetsUploadRoblox,
        projectId,
        assetId
      ),
    uploadRouteStatus: (projectId: string, assetId?: string) =>
      invoke<AssetUploadRouteStatus>(
        IPC_CHANNELS.assetsUploadRouteStatus,
        projectId,
        assetId
      ),
    requestStudioUploadPerms: (projectId: string, studioId: string) =>
      invoke<StudioPermissionRequestResult>(
        IPC_CHANNELS.assetsRequestStudioUploadPerms,
        projectId,
        studioId
      ),
    cancelUpload: (jobId?: string) =>
      invoke<void>(IPC_CHANNELS.assetsCancelUpload, jobId),
    onUploadEvent: (listener) => {
      const wrapped = (
        _event: IpcRendererEvent,
        payload: AssetUploadEvent
      ): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.assetsUploadEvent, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.assetsUploadEvent, wrapped)
      }
    },
    studioInsertCapabilities: (projectId: string) =>
      invoke<StudioAssetInsertCapabilities>(
        IPC_CHANNELS.assetsStudioInsertCapabilities,
        projectId
      ),
    insertIntoStudio: (request: StudioInsertAssetRequest) =>
      invoke<StudioInsertAssetResult>(IPC_CHANNELS.assetsInsertIntoStudio, request),
    generateLods: (projectId: string, assetId: string) =>
      invoke<AssetLodReport>(IPC_CHANNELS.assetsGenerateLods, projectId, assetId),
    exportLodPack: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(IPC_CHANNELS.assetsExportLodPack, projectId, assetId),
    splitPart: (projectId: string, assetId: string, partName: string) =>
      invoke<AssetSplitResult>(
        IPC_CHANNELS.assetsSplitPart,
        projectId,
        assetId,
        partName
      ),
    splitAllParts: (projectId: string, assetId: string) =>
      invoke<AssetSplitResult>(
        IPC_CHANNELS.assetsSplitAllParts,
        projectId,
        assetId
      ),
    exportSplitParts: (projectId: string, assetId: string) =>
      invoke<AssetExportResult>(
        IPC_CHANNELS.assetsExportSplitParts,
        projectId,
        assetId
      ),
    projectBudget: (projectId: string) =>
      invoke<ProjectAssetBudgetSummary>(
        IPC_CHANNELS.assetsProjectBudget,
        projectId
      ),
    onGenerationEvent: (listener) => {
      const wrapped = (
        _event: IpcRendererEvent,
        payload: AssetGenerationEvent
      ): void => {
        listener(payload)
      }
      ipcRenderer.on(IPC_CHANNELS.assetsGenerationEvent, wrapped)
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.assetsGenerationEvent, wrapped)
      }
    }
  }
}

if (!process.contextIsolated) {
  throw new Error('Roblue requires context isolation to be enabled.')
}

contextBridge.exposeInMainWorld('roblue', api)
