export const AGENT_IDS = {
  deepseekHarness: 'deepseek-harness',
  omp: 'omp'
} as const

export type AgentId = (typeof AGENT_IDS)[keyof typeof AGENT_IDS]

export const AGENT_PROVIDER_INFO: Record<
  AgentId,
  { name: string; description: string }
> = {
  [AGENT_IDS.deepseekHarness]: {
    name: 'DeepSeek Harness',
    description: 'ACP agent installed separately on your PC'
  },
  [AGENT_IDS.omp]: {
    name: 'omp',
    description: 'Oh My Pi coding agent · ACP server over stdio'
  }
}

export function isAgentId(value: unknown): value is AgentId {
  return value === AGENT_IDS.deepseekHarness || value === AGENT_IDS.omp
}

export function agentDisplayName(agentId: string): string {
  return (AGENT_PROVIDER_INFO as Record<string, { name: string }>)[agentId]?.name ?? agentId
}

export type IpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string }

export interface Project {
  id: string
  name: string
  path: string
  createdAt: string
  lastOpenedAt: string | null
  exists: boolean
  isGitRepo: boolean
}

export interface Settings {
  activeAgentId: AgentId
  agentOverridePaths: Record<AgentId, string>
  activeProjectId: string
}

export interface AppInfo {
  name: string
  version: string
  platform: string
  arch: string
  userDataPath: string
  databasePath: string
  logPath: string
  electronVersion: string
  nodeVersion: string
}

export type AgentStatus = 'ready' | 'not-found' | 'invalid' | 'error'

export type AgentSource = 'path' | 'default' | 'override' | 'none'

export interface AgentDetection {
  id: AgentId
  name: string
  status: AgentStatus
  source: AgentSource
  commandPath: string | null
  version: string | null
  message: string | null
  checkedAt: string
}

export interface AcpProbeResult {
  ok: boolean
  protocolVersion: number | null
  agentName: string | null
  agentVersion: string | null
  capabilities: string[]
  authMethodCount: number
  sessionCreated: boolean
  sessionId: string | null
  configOptionNames: string[]
  error: string | null
  durationMs: number
}

export interface FileNode {
  name: string
  path: string
  kind: 'file' | 'directory'
  children?: FileNode[]
}

export interface ProjectFileTree {
  projectId: string
  projectName: string
  nodes: FileNode[]
  truncated: boolean
}

export interface TextFileContent {
  path: string
  content: string
  size: number
  modifiedAt: string
}

export interface SavedFile {
  path: string
  size: number
  modifiedAt: string
}

export interface FileWriteOptions {
  expectedModifiedAt?: string
}

export type GitFileKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'
  | 'untracked'
  | 'conflicted'

export interface GitFileEntry {
  path: string
  originalPath: string | null
  status: GitFileKind
  indexStatus: string | null
  workTreeStatus: string | null
  staged: boolean
  unstaged: boolean
  conflicted: boolean
}

export type GitOperationState =
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'bisect'
  | null

export interface GitStatus {
  isRepo: boolean
  nestedRepo: boolean
  repoRoot: string | null
  message: string | null
  branch: string | null
  detached: boolean
  headHash: string | null
  hasCommits: boolean
  upstream: string | null
  ahead: number
  behind: number
  operation: GitOperationState
  files: GitFileEntry[]
  clean: boolean
  stagedCount: number
  unstagedCount: number
  conflictedCount: number
}

export interface GitBinaryStatus {
  available: boolean
  version: string | null
  path: string | null
  message: string | null
}

export interface GitStatusResult {
  git: GitBinaryStatus
  status: GitStatus
}

export interface GitWorkingTreeDiff {
  path: string
  staged: boolean
  diff: string
  truncated: boolean
  binary: boolean
}

export interface GitHubCliStatus {
  available: boolean
  version: string | null
  authenticated: boolean
  account: string | null
  host: string | null
  message: string | null
}

export interface GitHubRepoInfo {
  remoteName: string
  owner: string
  name: string
  slug: string
  webUrl: string
  fetchUrl: string
  pushUrl: string
}

export interface GitHubStatusResult {
  gh: GitHubCliStatus
  repo: GitHubRepoInfo | null
  message: string | null
}

export interface GitCommitRef {
  name: string
  kind: 'branch' | 'remote' | 'tag'
  current: boolean
}

export interface GitCommitSummary {
  hash: string
  shortHash: string
  parents: string[]
  authorName: string
  authorEmail: string
  authoredAt: string
  committedAt: string
  subject: string
  refs: GitCommitRef[]
}

export interface GitHistory {
  commits: GitCommitSummary[]
  hasMore: boolean
  limit: number
}

export interface GitCommitDetail {
  commit: GitCommitSummary
  body: string
  patch: string
  truncated: boolean
}

export interface GitBranchInfo {
  name: string
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  lastCommitHash: string | null
  lastCommitSubject: string | null
  lastCommitDate: string | null
}

export interface GitBranchesResult {
  branches: GitBranchInfo[]
}

export interface GitRemoteInfo {
  name: string
  fetchUrl: string
  pushUrl: string
}

export interface GitRemotesResult {
  remotes: GitRemoteInfo[]
}

export interface GitOperationResult {
  status: GitStatusResult
  output: string
}

export interface GitHubPullRequestInput {
  base?: string
  title?: string
  body?: string
  draft?: boolean
}

export interface GitHubPullRequestResult {
  created: boolean
  url: string
  number: number | null
  title: string | null
  branch: string
  base: string
  status: GitStatusResult
}

export interface GitHubPublishInput {
  name: string
  visibility: 'private' | 'public'
  description?: string
}

export interface GitHubPublishResult {
  url: string
  repository: string
  status: GitStatusResult
}

export interface StudioInstallationInfo {
  installed: boolean
  versionDir: string | null
  studioExecutable: string | null
  mcpExecutable: string | null
  batchPath: string | null
  override: boolean
}

export type StudioMcpState =
  | 'unavailable'
  | 'connecting'
  | 'connected'
  | 'unsupported'
  | 'error'

export interface StudioMcpInfo {
  state: StudioMcpState
  protocolVersion: string | null
  serverName: string | null
  serverVersion: string | null
  toolCount: number
  supported: boolean
  missingTools: string[]
  pid: number | null
  message: string | null
}

export interface StudioInstanceSummary {
  id: string
  name: string
  mode: string | null
  state: string | null
  isPlaying: boolean
  persistedToCloud: boolean | null
  placeId: string | null
  universeId: string | null
  file: string | null
}

export type RojoServerState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'error'
  | 'unavailable'

export interface RojoServerStatus {
  state: RojoServerState
  launcher: string | null
  version: string | null
  projectFile: string | null
  port: number | null
  url: string | null
  pid: number | null
  projectId: string | null
  startedAt: string | null
  message: string | null
  output: string[]
}

export interface StudioCockpitStatus {
  projectId: string
  studioProcessRunning: boolean | null
  installation: StudioInstallationInfo
  mcp: StudioMcpInfo
  studios: StudioInstanceSummary[]
  message: string | null
  rojo: RojoServerStatus
}

export interface StudioConsoleResult {
  text: string
  capturedAt: string
}

export interface StudioScreenshotResult {
  dataUrl: string
  mimeType: string
  width: number | null
  height: number | null
  capturedAt: string
  note: string | null
}

export interface StudioSaveScreenshotResult {
  saved: boolean
  path: string | null
}

export type ChatSessionState =
  | 'ready'
  | 'starting'
  | 'running'
  | 'cancelling'
  | 'detached'
  | 'error'

export interface ChatSessionSummary {
  id: string
  projectId: string
  title: string
  agentId: string
  createdAt: string
  updatedAt: string
  state: ChatSessionState
  error: string | null
}

export type TimelinePartKind =
  | 'user_message'
  | 'agent_message'
  | 'thinking'
  | 'tool_call'
  | 'permission'
  | 'error'
  | 'changes'

interface TimelinePartBase {
  id: string
  sessionId: string
  seq: number
  kind: TimelinePartKind
  createdAt: string
  updatedAt: string
}

export interface UserMessagePart extends TimelinePartBase {
  kind: 'user_message'
  text: string
}

export interface AgentMessagePart extends TimelinePartBase {
  kind: 'agent_message'
  text: string
}

export interface ThinkingPart extends TimelinePartBase {
  kind: 'thinking'
  text: string
}

export interface ToolCallPart extends TimelinePartBase {
  kind: 'tool_call'
  toolCallId: string
  title: string
  toolName: string | null
  toolKind: string | null
  status: string
  rawInputPreview: string | null
  rawOutputPreview: string | null
  contentText: string | null
  locations: string[]
}

export interface PermissionOptionView {
  optionId: string
  name: string
  kind: string
}

export interface PermissionPart extends TimelinePartBase {
  kind: 'permission'
  permissionId: string
  toolCallId: string
  title: string
  options: PermissionOptionView[]
  status: 'pending' | 'resolved' | 'cancelled'
  decision: 'allow' | 'reject' | 'cancelled' | null
  selectedOptionId: string | null
  selectedOptionName: string | null
  rawInputPreview: string | null
  resolvedAt: string | null
}

export interface ErrorPart extends TimelinePartBase {
  kind: 'error'
  message: string
  hint: string | null
}

export type ChangeFileStatus = 'added' | 'modified' | 'deleted'

export type ChangeDecision = 'pending' | 'accepted' | 'reverted'

export interface ChangeFileEntry {
  path: string
  status: ChangeFileStatus
  decision: ChangeDecision
  diff: string
  additions: number
  deletions: number
  binary: boolean
  beforeHash: string | null
  afterHash: string | null
}

export interface ChangesPart extends TimelinePartBase {
  kind: 'changes'
  turnId: string
  snapshotDir: string | null
  files: ChangeFileEntry[]
}

export interface ProjectChangesEntry {
  sessionId: string
  sessionTitle: string
  sessionState: ChatSessionState
  part: ChangesPart
}

export type TimelinePart =
  | UserMessagePart
  | AgentMessagePart
  | ThinkingPart
  | ToolCallPart
  | PermissionPart
  | ErrorPart
  | ChangesPart

export interface ChatSessionDetail extends ChatSessionSummary {
  parts: TimelinePart[]
}

export type ChatEvent =
  | { type: 'part_created'; sessionId: string; part: TimelinePart }
  | { type: 'part_delta'; sessionId: string; partId: string; delta: string }
  | { type: 'part_updated'; sessionId: string; part: TimelinePart }
  | { type: 'session_updated'; session: ChatSessionSummary }
  | { type: 'session_removed'; sessionId: string }

export const SCAFFOLD_TEMPLATE_IDS = {
  luauRojoBasic: 'luau-rojo-basic'
} as const

export type ScaffoldTemplateId =
  (typeof SCAFFOLD_TEMPLATE_IDS)[keyof typeof SCAFFOLD_TEMPLATE_IDS]

export interface ScaffoldToolsSelection {
  selene: boolean
  stylua: boolean
  lune: boolean
}

export interface ScaffoldCreateRequest {
  projectName: string
  parentDir: string
  templateId: ScaffoldTemplateId
  tools: ScaffoldToolsSelection
  gitInit: boolean
  installToolchain: boolean
}

export interface RbxSetupToolchain {
  manager: 'rokit'
  manifest: 'rokit.toml'
  tools: {
    rojo: string
    wally: string
    selene: string | null
    stylua: string | null
    lune: string | null
  }
}

export interface RbxSetupManifest {
  schemaVersion: 1
  template: {
    id: ScaffoldTemplateId
    name: string
    version: number
  }
  project: {
    name: string
  }
  createdAt: string
  generator: {
    name: 'Placewright'
    version: string
  }
  toolchain: RbxSetupToolchain
  options: {
    gitInit: boolean
  }
}

export interface ToolAvailability {
  available: boolean
  version: string | null
  path: string | null
  message: string | null
}

export interface ScaffoldPreflight {
  rokit: ToolAvailability
  git: ToolAvailability
}

export interface ToolchainOutcome {
  attempted: boolean
  toolsInstalled: boolean
  buildVerified: boolean | null
  error: string | null
  guidance: string[]
}

export interface ScaffoldCreated {
  targetPath: string
  manifest: RbxSetupManifest
  gitInitialized: boolean
  toolchain: ToolchainOutcome
}

export interface ScaffoldCreateResult extends ScaffoldCreated {
  project: Project
}

export interface PlacewrightApi {
  app: {
    info: () => Promise<IpcResult<AppInfo>>
    setUnsavedChanges: (dirty: boolean) => Promise<IpcResult<void>>
  }
  projects: {
    list: () => Promise<IpcResult<Project[]>>
    pickFolder: () => Promise<IpcResult<string | null>>
    register: (folderPath: string) => Promise<IpcResult<Project>>
    open: (projectId: string) => Promise<IpcResult<Project>>
    remove: (projectId: string) => Promise<IpcResult<void>>
    reveal: (projectId: string) => Promise<IpcResult<void>>
    relocate: (projectId: string, folderPath: string) => Promise<IpcResult<Project>>
  }
  settings: {
    get: () => Promise<IpcResult<Settings>>
    setAgentOverride: (agentId: AgentId, launcherPath: string) => Promise<IpcResult<Settings>>
    setActiveAgent: (agentId: AgentId) => Promise<IpcResult<Settings>>
    pickAgentOverride: (agentId: AgentId) => Promise<IpcResult<string | null>>
  }
  agent: {
    list: () => Promise<IpcResult<AgentDetection[]>>
    probe: (agentId: AgentId, projectId?: string) => Promise<IpcResult<AcpProbeResult>>
  }
  files: {
    list: (projectId: string) => Promise<IpcResult<ProjectFileTree>>
    read: (projectId: string, relativePath: string) => Promise<IpcResult<TextFileContent>>
    write: (
      projectId: string,
      relativePath: string,
      content: string,
      options?: FileWriteOptions
    ) => Promise<IpcResult<SavedFile>>
    createFile: (
      projectId: string,
      relativePath: string,
      content?: string
    ) => Promise<IpcResult<SavedFile>>
    createDirectory: (
      projectId: string,
      relativePath: string
    ) => Promise<IpcResult<FileNode>>
    rename: (
      projectId: string,
      oldRelativePath: string,
      newRelativePath: string
    ) => Promise<IpcResult<void>>
    delete: (projectId: string, relativePath: string) => Promise<IpcResult<void>>
  }
  git: {
    status: (projectId: string) => Promise<IpcResult<GitStatusResult>>
    init: (projectId: string) => Promise<IpcResult<GitStatusResult>>
    stage: (projectId: string, paths: string[]) => Promise<IpcResult<GitStatusResult>>
    unstage: (projectId: string, paths: string[]) => Promise<IpcResult<GitStatusResult>>
    commit: (projectId: string, message: string) => Promise<IpcResult<GitStatusResult>>
    history: (projectId: string, limit?: number) => Promise<IpcResult<GitHistory>>
    commitDetail: (projectId: string, hash: string) => Promise<IpcResult<GitCommitDetail>>
    branches: (projectId: string) => Promise<IpcResult<GitBranchesResult>>
    createBranch: (
      projectId: string,
      name: string,
      switchTo: boolean
    ) => Promise<IpcResult<GitStatusResult>>
    switchBranch: (projectId: string, name: string) => Promise<IpcResult<GitStatusResult>>
    deleteBranch: (projectId: string, name: string) => Promise<IpcResult<GitStatusResult>>
    remotes: (projectId: string) => Promise<IpcResult<GitRemotesResult>>
    addRemote: (
      projectId: string,
      name: string,
      url: string
    ) => Promise<IpcResult<GitRemotesResult>>
    removeRemote: (projectId: string, name: string) => Promise<IpcResult<GitRemotesResult>>
    fetch: (projectId: string, remote: string) => Promise<IpcResult<GitOperationResult>>
    pull: (projectId: string) => Promise<IpcResult<GitOperationResult>>
    push: (
      projectId: string,
      remote: string,
      branch: string
    ) => Promise<IpcResult<GitOperationResult>>
    githubStatus: (projectId: string) => Promise<IpcResult<GitHubStatusResult>>
    openGitHub: (projectId: string, url: string) => Promise<IpcResult<void>>
    createPullRequest: (
      projectId: string,
      input?: GitHubPullRequestInput
    ) => Promise<IpcResult<GitHubPullRequestResult>>
    publishRepository: (
      projectId: string,
      input: GitHubPublishInput
    ) => Promise<IpcResult<GitHubPublishResult>>
    workingTreeDiff: (
      projectId: string,
      relativePath: string,
      staged: boolean
    ) => Promise<IpcResult<GitWorkingTreeDiff>>
    discard: (
      projectId: string,
      paths: string[]
    ) => Promise<IpcResult<GitStatusResult>>
    setIdentity: (
      projectId: string,
      name: string,
      email: string
    ) => Promise<IpcResult<void>>
    continueOperation: (projectId: string) => Promise<IpcResult<GitStatusResult>>
    abortOperation: (projectId: string) => Promise<IpcResult<GitStatusResult>>
  }
  studio: {
    status: (
      projectId: string,
      refresh?: boolean
    ) => Promise<IpcResult<StudioCockpitStatus>>
    setPlay: (
      projectId: string,
      studioId: string,
      isStart: boolean
    ) => Promise<IpcResult<StudioCockpitStatus>>
    console: (
      projectId: string,
      studioId: string
    ) => Promise<IpcResult<StudioConsoleResult>>
    screenshot: (
      projectId: string,
      studioId: string
    ) => Promise<IpcResult<StudioScreenshotResult>>
    saveScreenshot: (
      projectId: string,
      dataUrl: string,
      suggestedName?: string
    ) => Promise<IpcResult<StudioSaveScreenshotResult>>
    rojoStart: (projectId: string) => Promise<IpcResult<StudioCockpitStatus>>
    rojoStop: (projectId: string) => Promise<IpcResult<StudioCockpitStatus>>
  }
  chat: {
    listSessions: (projectId?: string) => Promise<IpcResult<ChatSessionSummary[]>>
    createSession: (projectId: string) => Promise<IpcResult<ChatSessionDetail>>
    getSession: (sessionId: string) => Promise<IpcResult<ChatSessionDetail>>
    sendMessage: (sessionId: string, text: string) => Promise<IpcResult<void>>
    cancelTurn: (sessionId: string) => Promise<IpcResult<void>>
    respondPermission: (
      permissionId: string,
      optionId: string | null
    ) => Promise<IpcResult<void>>
    closeSession: (sessionId: string) => Promise<IpcResult<void>>
    deleteSession: (sessionId: string) => Promise<IpcResult<void>>
    decideChanges: (
      sessionId: string,
      turnId: string,
      action: 'accept' | 'revert',
      paths?: string[] | null
    ) => Promise<IpcResult<ChangesPart>>
    listChanges: (projectId: string) => Promise<IpcResult<ProjectChangesEntry[]>>
    restartSession: (sessionId: string) => Promise<IpcResult<ChatSessionDetail>>
    getGuidance: (projectId: string) => Promise<IpcResult<string | null>>
    onEvent: (listener: (event: ChatEvent) => void) => () => void
  }
  scaffold: {
    preflight: () => Promise<IpcResult<ScaffoldPreflight>>
    create: (request: ScaffoldCreateRequest) => Promise<IpcResult<ScaffoldCreateResult>>
  }
}

export const IPC_CHANNELS = {
  appInfo: 'app:info',
  appSetUnsavedChanges: 'app:set-unsaved-changes',
  projectsList: 'projects:list',
  projectsPickFolder: 'projects:pick-folder',
  projectsRegister: 'projects:register',
  projectsOpen: 'projects:open',
  projectsRemove: 'projects:remove',
  projectsReveal: 'projects:reveal',
  projectsRelocate: 'projects:relocate',
  settingsGet: 'settings:get',
  settingsSetAgentOverride: 'settings:set-agent-override',
  settingsSetActiveAgent: 'settings:set-active-agent',
  settingsPickAgentOverride: 'settings:pick-agent-override',
  agentList: 'agent:list',
  agentProbe: 'agent:probe',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesWrite: 'files:write',
  filesCreateFile: 'files:create-file',
  filesCreateDirectory: 'files:create-directory',
  filesRename: 'files:rename',
  filesDelete: 'files:delete',
  gitStatus: 'git:status',
  gitInit: 'git:init',
  gitStage: 'git:stage',
  gitUnstage: 'git:unstage',
  gitCommit: 'git:commit',
  gitHistory: 'git:history',
  gitCommitDetail: 'git:commit-detail',
  gitBranches: 'git:branches',
  gitCreateBranch: 'git:create-branch',
  gitSwitchBranch: 'git:switch-branch',
  gitDeleteBranch: 'git:delete-branch',
  gitRemotes: 'git:remotes',
  gitAddRemote: 'git:add-remote',
  gitRemoveRemote: 'git:remove-remote',
  gitFetch: 'git:fetch',
  gitPull: 'git:pull',
  gitPush: 'git:push',
  gitGithubStatus: 'git:github-status',
  gitOpenGithub: 'git:open-github',
  gitCreatePullRequest: 'git:create-pull-request',
  gitPublishRepository: 'git:publish-repository',
  gitWorkingTreeDiff: 'git:working-tree-diff',
  gitDiscard: 'git:discard',
  gitSetIdentity: 'git:set-identity',
  gitContinueOperation: 'git:continue-operation',
  gitAbortOperation: 'git:abort-operation',
  studioStatus: 'studio:status',
  studioSetPlay: 'studio:set-play',
  studioConsole: 'studio:console',
  studioScreenshot: 'studio:screenshot',
  studioSaveScreenshot: 'studio:save-screenshot',
  studioRojoStart: 'studio:rojo-start',
  studioRojoStop: 'studio:rojo-stop',
  chatListSessions: 'chat:list-sessions',
  chatCreateSession: 'chat:create-session',
  chatGetSession: 'chat:get-session',
  chatSendMessage: 'chat:send-message',
  chatCancelTurn: 'chat:cancel-turn',
  chatRespondPermission: 'chat:respond-permission',
  chatCloseSession: 'chat:close-session',
  chatDeleteSession: 'chat:delete-session',
  chatDecideChanges: 'chat:decide-changes',
  chatListChanges: 'chat:list-changes',
  chatRestartSession: 'chat:restart-session',
  chatGetGuidance: 'chat:get-guidance',
  chatEvent: 'chat:event',
  scaffoldPreflight: 'scaffold:preflight',
  scaffoldCreate: 'scaffold:create'
} as const
