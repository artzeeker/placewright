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

export const BUILTIN_ROBLOX_MCP_ID = 'roblox-studio' as const

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse'] as const

export type McpTransport = (typeof MCP_TRANSPORTS)[number]

export function isMcpTransport(value: unknown): value is McpTransport {
  return (
    typeof value === 'string' &&
    (MCP_TRANSPORTS as readonly string[]).includes(value)
  )
}

export interface McpKeyValue {
  name: string
  value: string
}

export type McpServerStatus = 'ready' | 'missing' | 'broken' | 'disabled'

export interface McpProbeToolSummary {
  name: string
  description: string | null
}

export interface McpProbeResult {
  ok: boolean
  serverId: string
  transport: McpTransport
  protocolVersion: string | null
  serverName: string | null
  serverVersion: string | null
  toolCount: number
  tools: McpProbeToolSummary[]
  error: string | null
  durationMs: number
  checkedAt: string
}

export interface McpServerView {
  id: string
  name: string
  displayName: string
  description: string | null
  transport: McpTransport
  builtIn: boolean
  required: boolean
  enabled: boolean
  status: McpServerStatus
  statusMessage: string | null
  command: string | null
  resolvedCommand: string | null
  args: string[]
  env: McpKeyValue[]
  url: string | null
  headers: McpKeyValue[]
  lastProbe: McpProbeResult | null
  createdAt: string
  updatedAt: string
}

export interface McpServerInput {
  name: string
  transport: McpTransport
  enabled?: boolean
  command?: string | null
  args?: string[]
  env?: McpKeyValue[]
  url?: string | null
  headers?: McpKeyValue[]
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
  desktopNotifications: boolean
  autoCheckUpdates: boolean
}

export type AppUpdatePhase =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface AppUpdateStatus {
  phase: AppUpdatePhase
  supported: boolean
  reason: string | null
  currentVersion: string
  availableVersion: string | null
  releaseDate: string | null
  releaseNotes: string | null
  downloadPercent: number | null
  bytesPerSecond: number | null
  transferredBytes: number | null
  totalBytes: number | null
  checkedAt: string | null
  error: string | null
  autoCheckEnabled: boolean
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

export interface FileChangedEvent {
  projectId: string
  paths: string[]
}

export interface FileSearchMatch {
  path: string
  line: number
  column: number
  preview: string
}

export interface FileSearchResult {
  query: string
  matches: FileSearchMatch[]
  truncated: boolean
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

export interface GitStashEntry {
  ref: string
  index: number
  message: string
  date: string
}

export interface GitCommitOptions {
  amend?: boolean
}

export interface GitCloneInput {
  url: string
  parentDir: string
  folderName?: string
  name?: string
}

export interface GitCloneResult {
  project: Project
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
  pinned: boolean
  usage: ChatSessionUsage | null
  configOptions: ChatConfigOptionView[]
}

export interface ChatSessionUsage {
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  contextUsed: number | null
  contextSize: number | null
}

export interface ChatConfigOptionView {
  id: string
  name: string
  category: string | null
  currentValue: string
  options: Array<{ value: string; name: string }>
}

export type PermissionAuditDecision = 'allow' | 'reject' | 'cancelled'

export type PermissionAuditScope =
  | 'allow_once'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'
  | 'reject'
  | 'cancelled'

export interface PermissionAuditEntry {
  id: string
  projectId: string
  sessionId: string
  permissionId: string
  toolCallId: string
  title: string
  decision: PermissionAuditDecision
  scope: PermissionAuditScope
  selectedOptionId: string | null
  selectedOptionName: string | null
  createdAt: string
}

export type TimelinePartKind =
  | 'user_message'
  | 'agent_message'
  | 'thinking'
  | 'tool_call'
  | 'permission'
  | 'error'
  | 'changes'
  | 'plan'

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

export interface PlanEntryView {
  content: string
  priority?: string | null
  status: string
}

export interface PlanPart extends TimelinePartBase {
  kind: 'plan'
  entries: PlanEntryView[]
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
  | PlanPart

export interface ChatSessionDetail extends ChatSessionSummary {
  parts: TimelinePart[]
}

export interface ChatExportResult {
  saved: boolean
  path: string | null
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

export interface SeleneDiagnostic {
  path: string
  line: number
  column: number
  endLine: number
  endColumn: number
  severity: 'error' | 'warning'
  code: string
  message: string
}

export interface SeleneLintResult {
  available: boolean
  diagnostics: SeleneDiagnostic[]
  message: string | null
}

export interface StyLuaFormatResult {
  formatted: string
  changed: boolean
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

export const PROJECT_ENVIRONMENT_TOOL_IDS = [
  'rokit',
  'rojo',
  'rojo-plugin',
  'wally',
  'selene',
  'stylua',
  'lune',
  'git',
  'gh',
  'agent',
  'studio'
] as const

export type ProjectEnvironmentToolId =
  (typeof PROJECT_ENVIRONMENT_TOOL_IDS)[number]

export function isProjectEnvironmentToolId(
  value: unknown
): value is ProjectEnvironmentToolId {
  return (
    typeof value === 'string' &&
    (PROJECT_ENVIRONMENT_TOOL_IDS as readonly string[]).includes(value)
  )
}

export type ProjectEnvironmentToolCategory =
  | 'toolchain'
  | 'roblox'
  | 'workspace'

export type ProjectEnvironmentToolStatus = 'ready' | 'missing' | 'broken'

export interface ProjectEnvironmentTool {
  id: ProjectEnvironmentToolId
  name: string
  category: ProjectEnvironmentToolCategory
  required: boolean
  status: ProjectEnvironmentToolStatus
  version: string | null
  path: string | null
  pinned: string | null
  message: string | null
  guidance: string[]
  installUrl: string | null
}

export type ProjectFeatureId =
  | 'packages'
  | 'code.format'
  | 'code.lint'
  | 'git'
  | 'github'
  | 'chat'
  | 'studio.rojo'
  | 'studio.playtest'

export interface ProjectFeatureGate {
  id: ProjectFeatureId
  label: string
  enabled: boolean
  missingTools: ProjectEnvironmentToolId[]
  message: string | null
  guidance: string[]
}

export interface ProjectEnvironmentSetupAvailability {
  available: boolean
  reason: string | null
}

export interface ProjectEnvironmentStatus {
  projectId: string
  projectPath: string
  checkedAt: string
  ready: boolean
  summary: string
  requiredMissing: ProjectEnvironmentToolId[]
  tools: ProjectEnvironmentTool[]
  features: ProjectFeatureGate[]
  setup: ProjectEnvironmentSetupAvailability
}

export interface ProjectEnvironmentSetupResult {
  outcome: ToolchainOutcome
  status: ProjectEnvironmentStatus
}

export const SETUP_INSTALLABLE_TOOL_IDS = [
  'git',
  'gh',
  'rokit',
  'rojo-plugin'
] as const

export type SetupInstallableToolId = (typeof SETUP_INSTALLABLE_TOOL_IDS)[number]

export function isSetupInstallableToolId(
  value: unknown
): value is SetupInstallableToolId {
  return (
    typeof value === 'string' &&
    (SETUP_INSTALLABLE_TOOL_IDS as readonly string[]).includes(value)
  )
}

export const SETUP_ROKIT_TOOL_IDS = [
  'rojo',
  'wally',
  'selene',
  'stylua',
  'lune'
] as const

export type SetupRokitToolId = (typeof SETUP_ROKIT_TOOL_IDS)[number]

export function isSetupRokitToolId(value: unknown): value is SetupRokitToolId {
  return (
    typeof value === 'string' &&
    (SETUP_ROKIT_TOOL_IDS as readonly string[]).includes(value)
  )
}

export type SetupToolCategory = 'core' | 'toolchain' | 'studio' | 'agent'

export type SetupToolSource =
  | 'system'
  | 'managed'
  | 'rokit'
  | 'plugin-local'
  | 'plugin-cloud'
  | 'override'
  | 'none'

export type SetupGitInstallMethod = 'managed-mingit' | 'winget'

export type SetupGhInstallMethod = 'managed-zip' | 'winget'

export interface SetupToolCheck {
  id: ProjectEnvironmentToolId
  name: string
  category: SetupToolCategory
  required: boolean
  installableInApp: boolean
  status: ProjectEnvironmentToolStatus
  source: SetupToolSource
  version: string | null
  path: string | null
  pinned: string | null
  message: string | null
  guidance: string[]
  installUrl: string | null
}

export interface RojoPluginStatus {
  installed: boolean
  source: 'local' | 'creator-store' | 'none'
  version: string | null
  path: string | null
  pluginsDir: string | null
  message: string | null
  hasDuplicateCloudPlugin?: boolean
}

export interface MachineEnvironmentStatus {
  checkedAt: string
  platform: string
  managedToolsDir: string
  defaultProjectsDir: string
  ready: boolean
  coreReady: boolean
  studioReady: boolean
  agentReady: boolean
  summary: string
  requiredMissing: ProjectEnvironmentToolId[]
  tools: SetupToolCheck[]
  studio: StudioInstallationInfo
  rojoPlugin: RojoPluginStatus
  agents: AgentDetection[]
  activeAgentId: AgentId
  wingetAvailable: boolean
}

export interface OnboardingState {
  completedVersion: number
  completed: boolean
  skippedByEnv: boolean
  shouldShowOnStartup: boolean
  defaultProjectsDir: string
  managedToolsDir: string
}

export type SetupProgressPhase =
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'installing'
  | 'verifying-install'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface SetupProgressEvent {
  operationId: string
  toolId: string
  phase: SetupProgressPhase
  message: string
  percent: number | null
  bytesDownloaded: number | null
  bytesTotal: number | null
  logLine: string | null
}

export interface SetupInstallToolRequest {
  toolId: SetupInstallableToolId
  method?: SetupGitInstallMethod | SetupGhInstallMethod
  rokitHome?: string
  projectDir?: string
}

export interface SetupInstallRokitToolsRequest {
  tools: SetupRokitToolId[]
  trustApproved: boolean
}

export interface SetupInstallResult {
  ok: boolean
  cancelled?: boolean
  toolId: string
  version: string | null
  path: string | null
  message: string | null
  guidance: string[]
  machine: MachineEnvironmentStatus
}

export type SetupStudioLaunchMode = 'download-and-run' | 'open-browser'

export interface SetupStudioLaunchResult {
  launched: boolean
  message: string
}

export const PROJECT_INIT_FILE_IDS = [
  'rokit.toml',
  'default.project.json',
  'wally.toml',
  'selene.toml',
  'stylua.toml',
  'AGENTS.md',
  '.gitignore',
  '.rbxsetup.json',
  'starter-scripts',
  'place-file'
] as const

export type ProjectInitFileId = (typeof PROJECT_INIT_FILE_IDS)[number]

export function isProjectInitFileId(value: unknown): value is ProjectInitFileId {
  return (
    typeof value === 'string' &&
    (PROJECT_INIT_FILE_IDS as readonly string[]).includes(value)
  )
}

export interface ProjectInitFileItem {
  id: ProjectInitFileId
  relativePath: string
  label: string
  description: string
  exists: boolean
  recommended: boolean
}

export interface ProjectInitInspection {
  projectId: string
  projectPath: string
  projectName: string
  isGitRepo: boolean
  hasAnyRojoProjectFile: boolean
  needsInit: boolean
  files: ProjectInitFileItem[]
  missingRecommended: ProjectInitFileId[]
}

export interface ProjectInitRequest {
  projectId: string
  files: ProjectInitFileId[]
  tools?: ScaffoldToolsSelection
  gitInit?: boolean
  runRokitInstall?: boolean
  trustPinnedRepos?: boolean
}

export interface ProjectInitResult {
  projectId: string
  createdFiles: string[]
  skippedExisting: string[]
  gitInitialized: boolean
  toolchain: ToolchainOutcome | null
  environment: ProjectEnvironmentStatus
}

export interface ToolchainPinsSnapshot {
  pins: Record<SetupRokitToolId, string>
  online: boolean
  checkedAt: string
}

export interface ToolchainUpdateItem {
  tool: SetupRokitToolId
  currentSpec: string
  currentVersion: string | null
  latestSpec: string
  latestVersion: string
  updateAvailable: boolean
}

export interface ToolchainUpdateCheck {
  projectId: string
  checkedAt: string
  online: boolean
  hasUpdates: boolean
  items: ToolchainUpdateItem[]
}

export interface ToolchainUpdateResult {
  projectId: string
  updatedTools: SetupRokitToolId[]
  rojoPluginUpdated: boolean
  rojoPluginError: string | null
  toolchain: ToolchainOutcome
  environment: ProjectEnvironmentStatus
}

export interface AiCommitDraft {
  message: string
  subject: string
  body: string
  filesIncluded: string[]
  stagedOnly: boolean
  agentName: string
}

export interface AiCommitExecuteRequest {
  message: string
  stageAll: boolean
  amend?: boolean
}

export interface SceneSyncStatus {
  projectId: string
  projectFile: string | null
  placeFilePath: string | null
  placeFileRelativePath: string | null
  placeFileExists: boolean
  placeFileSizeBytes: number | null
  largeFileWarning: boolean
  lastSavedAt: string | null
  needsStudioReload: boolean
  lastError: string | null
}

export interface SceneOpenStudioResult {
  status: SceneSyncStatus
  rojoStarted: boolean
  studioLaunched: boolean
  message: string
}

export interface SceneUpdatedEvent {
  projectId: string
  status: SceneSyncStatus
  reason: 'created' | 'opened' | 'studio-saved' | 'git-changed' | 'dismissed'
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
    setDesktopNotifications: (enabled: boolean) => Promise<IpcResult<Settings>>
    setAutoCheckUpdates: (enabled: boolean) => Promise<IpcResult<Settings>>
  }
  updater: {
    getStatus: () => Promise<IpcResult<AppUpdateStatus>>
    check: () => Promise<IpcResult<AppUpdateStatus>>
    download: () => Promise<IpcResult<AppUpdateStatus>>
    install: () => Promise<IpcResult<void>>
    onStatusChanged: (listener: (status: AppUpdateStatus) => void) => () => void
  }
  agent: {
    list: () => Promise<IpcResult<AgentDetection[]>>
    probe: (agentId: AgentId, projectId?: string) => Promise<IpcResult<AcpProbeResult>>
  }
  mcp: {
    list: (refresh?: boolean) => Promise<IpcResult<McpServerView[]>>
    create: (input: McpServerInput) => Promise<IpcResult<McpServerView>>
    update: (id: string, input: McpServerInput) => Promise<IpcResult<McpServerView>>
    setEnabled: (id: string, enabled: boolean) => Promise<IpcResult<McpServerView>>
    delete: (id: string) => Promise<IpcResult<void>>
    probe: (id: string) => Promise<IpcResult<McpProbeResult>>
    pickCommand: () => Promise<IpcResult<string | null>>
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
    search: (
      projectId: string,
      query: string,
      caseSensitive?: boolean
    ) => Promise<IpcResult<FileSearchResult>>
    watch: (projectId: string) => Promise<IpcResult<void>>
    unwatch: () => Promise<IpcResult<void>>
    onChanged: (listener: (event: FileChangedEvent) => void) => () => void
    formatStylua: (
      projectId: string,
      relativePath: string,
      content: string
    ) => Promise<IpcResult<StyLuaFormatResult>>
    lintSelene: (projectId: string) => Promise<IpcResult<SeleneLintResult>>
  }
  git: {
    status: (projectId: string) => Promise<IpcResult<GitStatusResult>>
    init: (projectId: string) => Promise<IpcResult<GitStatusResult>>
    stage: (projectId: string, paths: string[]) => Promise<IpcResult<GitStatusResult>>
    unstage: (projectId: string, paths: string[]) => Promise<IpcResult<GitStatusResult>>
    commit: (
      projectId: string,
      message: string,
      options?: GitCommitOptions
    ) => Promise<IpcResult<GitStatusResult>>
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
    stashList: (projectId: string) => Promise<IpcResult<GitStashEntry[]>>
    stashPush: (
      projectId: string,
      message?: string,
      includeUntracked?: boolean
    ) => Promise<IpcResult<GitStatusResult>>
    stashPop: (projectId: string, ref?: string) => Promise<IpcResult<GitStatusResult>>
    stashDrop: (projectId: string, ref: string) => Promise<IpcResult<GitStashEntry[]>>
    clone: (input: GitCloneInput) => Promise<IpcResult<GitCloneResult>>
    aiDraftCommit: (
      projectId: string,
      options?: { stageAllIfUnstaged?: boolean }
    ) => Promise<IpcResult<AiCommitDraft>>
    aiCommit: (
      projectId: string,
      request: AiCommitExecuteRequest
    ) => Promise<IpcResult<GitStatusResult>>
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
    renameSession: (
      sessionId: string,
      title: string
    ) => Promise<IpcResult<ChatSessionSummary>>
    setSessionPinned: (
      sessionId: string,
      pinned: boolean
    ) => Promise<IpcResult<ChatSessionSummary>>
    exportSession: (sessionId: string) => Promise<IpcResult<ChatExportResult>>
    listPermissionAudit: (
      projectId: string,
      limit?: number
    ) => Promise<IpcResult<PermissionAuditEntry[]>>
    setConfigOption: (
      sessionId: string,
      configId: string,
      value: string
    ) => Promise<IpcResult<ChatSessionDetail>>
    onEvent: (listener: (event: ChatEvent) => void) => () => void
  }
  scaffold: {
    preflight: () => Promise<IpcResult<ScaffoldPreflight>>
    create: (request: ScaffoldCreateRequest) => Promise<IpcResult<ScaffoldCreateResult>>
  }
  environment: {
    status: (
      projectId: string,
      refresh?: boolean
    ) => Promise<IpcResult<ProjectEnvironmentStatus>>
    setup: (projectId: string) => Promise<IpcResult<ProjectEnvironmentSetupResult>>
    openInstall: (toolId: ProjectEnvironmentToolId) => Promise<IpcResult<void>>
  }
  setup: {
    getState: () => Promise<IpcResult<OnboardingState>>
    scan: (refresh?: boolean) => Promise<IpcResult<MachineEnvironmentStatus>>
    getDefaultProjectsDir: () => Promise<IpcResult<string>>
    pickDefaultProjectsDir: () => Promise<IpcResult<string | null>>
    suggestProjectName: (parentDir?: string) => Promise<IpcResult<string>>
    getLatestToolchainPins: (
      refresh?: boolean
    ) => Promise<IpcResult<ToolchainPinsSnapshot>>
    checkProjectToolUpdates: (
      projectId: string
    ) => Promise<IpcResult<ToolchainUpdateCheck>>
    updateProjectTools: (
      projectId: string,
      tools?: SetupRokitToolId[]
    ) => Promise<IpcResult<ToolchainUpdateResult>>
    installTool: (
      request: SetupInstallToolRequest
    ) => Promise<IpcResult<SetupInstallResult>>
    installRokitTools: (
      request: SetupInstallRokitToolsRequest
    ) => Promise<IpcResult<SetupInstallResult>>
    installRojoPlugin: (projectId?: string) => Promise<IpcResult<SetupInstallResult>>
    launchStudioInstaller: (
      mode: SetupStudioLaunchMode
    ) => Promise<IpcResult<SetupStudioLaunchResult>>
    openPluginsFolder: () => Promise<IpcResult<void>>
    cancelInstall: (operationId?: string) => Promise<IpcResult<void>>
    inspectProject: (
      projectId: string
    ) => Promise<IpcResult<ProjectInitInspection>>
    initializeProject: (
      request: ProjectInitRequest
    ) => Promise<IpcResult<ProjectInitResult>>
    completeOnboarding: () => Promise<IpcResult<OnboardingState>>
    resetOnboarding: () => Promise<IpcResult<OnboardingState>>
    onProgress: (listener: (event: SetupProgressEvent) => void) => () => void
  }
  scene: {
    status: (projectId: string) => Promise<IpcResult<SceneSyncStatus>>
    createPlace: (projectId: string) => Promise<IpcResult<SceneSyncStatus>>
    openInStudio: (projectId: string) => Promise<IpcResult<SceneOpenStudioResult>>
    dismissReload: (projectId: string) => Promise<IpcResult<SceneSyncStatus>>
    watch: (projectId: string) => Promise<IpcResult<void>>
    unwatch: () => Promise<IpcResult<void>>
    onUpdated: (listener: (event: SceneUpdatedEvent) => void) => () => void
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
  settingsSetDesktopNotifications: 'settings:set-desktop-notifications',
  settingsSetAutoCheckUpdates: 'settings:set-auto-check-updates',
  updaterGetStatus: 'updater:get-status',
  updaterCheck: 'updater:check',
  updaterDownload: 'updater:download',
  updaterInstall: 'updater:install',
  updaterStatusChanged: 'updater:status-changed',
  agentList: 'agent:list',
  agentProbe: 'agent:probe',
  mcpList: 'mcp:list',
  mcpCreate: 'mcp:create',
  mcpUpdate: 'mcp:update',
  mcpSetEnabled: 'mcp:set-enabled',
  mcpDelete: 'mcp:delete',
  mcpProbe: 'mcp:probe',
  mcpPickCommand: 'mcp:pick-command',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesWrite: 'files:write',
  filesCreateFile: 'files:create-file',
  filesCreateDirectory: 'files:create-directory',
  filesRename: 'files:rename',
  filesDelete: 'files:delete',
  filesSearch: 'files:search',
  filesWatch: 'files:watch',
  filesUnwatch: 'files:unwatch',
  filesChanged: 'files:changed',
  filesFormatStylua: 'files:format-stylua',
  filesLintSelene: 'files:lint-selene',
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
  gitStashList: 'git:stash-list',
  gitStashPush: 'git:stash-push',
  gitStashPop: 'git:stash-pop',
  gitStashDrop: 'git:stash-drop',
  gitClone: 'git:clone',
  gitAiDraftCommit: 'git:ai-draft-commit',
  gitAiCommit: 'git:ai-commit',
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
  chatRenameSession: 'chat:rename-session',
  chatSetSessionPinned: 'chat:set-session-pinned',
  chatExportSession: 'chat:export-session',
  chatListPermissionAudit: 'chat:list-permission-audit',
  chatSetConfigOption: 'chat:set-config-option',
  chatEvent: 'chat:event',
  scaffoldPreflight: 'scaffold:preflight',
  scaffoldCreate: 'scaffold:create',
  environmentStatus: 'environment:status',
  environmentSetup: 'environment:setup',
  environmentOpenInstall: 'environment:open-install',
  setupGetState: 'setup:get-state',
  setupScan: 'setup:scan',
  setupGetDefaultProjectsDir: 'setup:get-default-projects-dir',
  setupInstallTool: 'setup:install-tool',
  setupInstallRokitTools: 'setup:install-rokit-tools',
  setupInstallRojoPlugin: 'setup:install-rojo-plugin',
  setupLaunchStudioInstaller: 'setup:launch-studio-installer',
  setupOpenPluginsFolder: 'setup:open-plugins-folder',
  setupCancelInstall: 'setup:cancel-install',
  setupInspectProject: 'setup:inspect-project',
  setupInitializeProject: 'setup:initialize-project',
  setupCompleteOnboarding: 'setup:complete-onboarding',
  setupResetOnboarding: 'setup:reset-onboarding',
  setupProgress: 'setup:progress',
  setupPickDefaultProjectsDir: 'setup:pick-default-projects-dir',
  setupSuggestProjectName: 'setup:suggest-project-name',
  setupGetLatestToolchainPins: 'setup:get-latest-toolchain-pins',
  setupCheckProjectToolUpdates: 'setup:check-project-tool-updates',
  setupUpdateProjectTools: 'setup:update-project-tools',
  sceneStatus: 'scene:status',
  sceneCreatePlace: 'scene:create-place',
  sceneOpenInStudio: 'scene:open-in-studio',
  sceneDismissReload: 'scene:dismiss-reload',
  sceneWatch: 'scene:watch',
  sceneUnwatch: 'scene:unwatch',
  sceneUpdated: 'scene:updated'
} as const
