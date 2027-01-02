import {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PREFERENCE,
  THEME_MODES,
  THEME_PREFERENCES,
  isThemePreference,
  resolveThemeMode,
  type ThemeMode,
  type ThemePreference
} from './themeTokens'
import {
  RIG_ANIMATION_CLIPS,
  RIG_PRESETS,
  isAssetRigPreset,
  type AssetAnimationClip,
  type AssetRigPreset
} from './rigPresets'

export {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PREFERENCE,
  THEME_MODES,
  THEME_PREFERENCES,
  isThemePreference,
  resolveThemeMode,
  RIG_ANIMATION_CLIPS,
  RIG_PRESETS,
  isAssetRigPreset,
  type ThemeMode,
  type ThemePreference,
  type AssetAnimationClip,
  type AssetRigPreset
}

export const AGENT_IDS = {
  deepseekHarness: 'deepseek-harness',
  omp: 'omp',
  antigravity: 'antigravity',
  claudeAcp: 'claude-acp',
  codexAcp: 'codex-acp',
  opencode: 'opencode',
  piAcp: 'pi-acp',
  grok: 'grok',
  gemini: 'gemini'
} as const

export type BuiltInAgentId = (typeof AGENT_IDS)[keyof typeof AGENT_IDS]
export type AgentId = string

const BUILT_IN_AGENT_ID_SET: ReadonlySet<string> = new Set(Object.values(AGENT_IDS))
const DYNAMIC_AGENT_ID_PATTERN = /^(?:custom|discovered):[a-z0-9][a-z0-9._-]{0,62}$/

export const AGENT_PROVIDER_INFO: Record<
  string,
  { name: string; description: string }
> = {
  [AGENT_IDS.deepseekHarness]: {
    name: 'DeepSeek Harness',
    description: 'ACP agent installed separately on your PC'
  },
  [AGENT_IDS.omp]: {
    name: 'omp',
    description: 'Oh My Pi coding agent · ACP server over stdio'
  },
  [AGENT_IDS.antigravity]: {
    name: 'Antigravity',
    description: 'Google Antigravity CLI (agy) · native ACP server'
  },
  [AGENT_IDS.claudeAcp]: {
    name: 'Claude Code (ACP)',
    description: 'Claude Code driven via ACP adapter over stdio'
  },
  [AGENT_IDS.codexAcp]: {
    name: 'OpenAI Codex (ACP)',
    description: 'OpenAI Codex CLI driven via codex-acp adapter'
  },
  [AGENT_IDS.opencode]: {
    name: 'OpenCode',
    description: 'OpenCode (v1/v2) terminal coding agent · native ACP server'
  },
  [AGENT_IDS.piAcp]: {
    name: 'Pi (ACP)',
    description: 'Pi coding agent driven via pi-acp adapter over stdio'
  },
  [AGENT_IDS.grok]: {
    name: 'Grok Build',
    description: 'xAI Grok CLI · native ACP server (grok agent stdio)'
  },
  [AGENT_IDS.gemini]: {
    name: 'Gemini CLI',
    description: 'Google Gemini CLI · native ACP mode (--acp)'
  }
}

export interface InstallableAgentSummary {
  id: AgentId
  name: string
  description: string
  method: 'npm' | 'winget'
  packageName: string
  installed: boolean
  ready: boolean
  requiresNode: boolean
}

export interface AgentInstallProgressEvent {
  agentId: AgentId
  phase: 'checking' | 'installing-node' | 'installing' | 'scanning' | 'completed' | 'failed' | 'cancelled'
  message: string
  logLine: string | null
}

export interface AgentInstallResult {
  ok: boolean
  agentId: AgentId
  message: string
  agents: AgentDetection[]
  cancelled?: boolean
}

export interface McpPresetSummary {
  id: string
  name: string
  displayName: string
  description: string
  transport: 'http' | 'sse'
  url: string
  requiresGitHubAuth: boolean
  installed: boolean
}

export interface NodeRuntimeStatus {
  installed: boolean
  nodePath: string | null
  npmPath: string | null
  version: string | null
  wingetAvailable: boolean
}

export interface StudioVfsGrantsStatus {
  defaultProjectsDir: string
  grantedDirs: string[]
  defaultDirApproved: boolean
}

export interface CustomAgentConfig {
  id: string
  name: string
  description?: string
  commandPath: string
  args: string[]
}

export const AGENT_FEATURES = ['chat', 'assets', 'git'] as const
export type AgentFeature = (typeof AGENT_FEATURES)[number]

export function isAgentFeature(value: unknown): value is AgentFeature {
  return (
    typeof value === 'string' &&
    (AGENT_FEATURES as readonly string[]).includes(value)
  )
}

export interface FeatureAgentConfig {
  agentId: AgentId | null
  modelId: string | null
  effort?: string | null
}

export interface AgentModelOption {
  value: string
  name: string
  group?: string | null
  description?: string | null
  effortOptions?: AgentModelOption[] | null
  defaultEffort?: string | null
}

export interface AgentModelsResult {
  agentId: AgentId
  configOptionId: string | null
  currentModelId: string | null
  models: AgentModelOption[]
  supported: boolean
  effortConfigOptionId: string | null
  effortOptionName: string | null
  currentEffort: string | null
  effortOptions: AgentModelOption[]
  effortSupported: boolean
  checkedAt: string
  error?: string | null
}

export interface CreateChatSessionOptions {
  agentId?: AgentId
  modelId?: string | null
  effort?: string | null
}

export interface AddCustomAgentInput {
  name: string
  description?: string
  commandPath: string
  args?: string[]
}

export function isAgentId(value: unknown): value is AgentId {
  if (typeof value !== 'string') return false
  return BUILT_IN_AGENT_ID_SET.has(value) || DYNAMIC_AGENT_ID_PATTERN.test(value)
}

export function agentDisplayName(agentId: string): string {
  return AGENT_PROVIDER_INFO[agentId]?.name ?? agentId.replace(/^(?:custom|discovered):/, '')
}

export const CHAT_PERMISSION_MODES = ['ask', 'full-auto'] as const

export type ChatPermissionMode = (typeof CHAT_PERMISSION_MODES)[number]

export function isChatPermissionMode(value: unknown): value is ChatPermissionMode {
  return (
    typeof value === 'string' &&
    (CHAT_PERMISSION_MODES as readonly string[]).includes(value)
  )
}

export const UI_DENSITIES = ['comfortable', 'compact'] as const
export type UiDensity = (typeof UI_DENSITIES)[number]

export function isUiDensity(value: unknown): value is UiDensity {
  return typeof value === 'string' && (UI_DENSITIES as readonly string[]).includes(value)
}

export const STARTUP_VIEWS = [
  'projects',
  'workspace',
  'chat',
  'code',
  'assets',
  'studio'
] as const
export type StartupView = (typeof STARTUP_VIEWS)[number]

export function isStartupView(value: unknown): value is StartupView {
  return typeof value === 'string' && (STARTUP_VIEWS as readonly string[]).includes(value)
}

export interface AppPreferencesUpdate {
  defaultPermissionMode?: ChatPermissionMode
  uiDensity?: UiDensity
  editorFontSize?: number
  startupView?: StartupView
  themeMode?: ThemePreference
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
  agentOverridePaths: Record<string, string>
  activeProjectId: string
  desktopNotifications: boolean
  autoCheckUpdates: boolean
  defaultPermissionMode: ChatPermissionMode
  uiDensity: UiDensity
  editorFontSize: number
  startupView: StartupView
  themeMode: ThemePreference
  customAgents: CustomAgentConfig[]
  defaultModelByAgent: Record<string, string>
  defaultEffortByAgent: Record<string, string>
  defaultPermissionByAgent: Record<string, ChatPermissionMode>
  featureAgents: Record<AgentFeature, FeatureAgentConfig>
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
  description?: string
  acpArgs?: string[]
  custom?: boolean
  discovered?: boolean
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

export type GitHubAuthSource = 'oauth' | 'pat' | 'gh-cli' | 'none'

export interface GitHubCliStatus {
  available: boolean
  version: string | null
  authenticated: boolean
  account: string | null
  host: string | null
  authSource?: GitHubAuthSource
  message: string | null
}

export interface GitHubAuthStatus {
  authenticated: boolean
  account: string | null
  name: string | null
  email: string | null
  source: GitHubAuthSource
  maskedTokenHint: string | null
  encryptionAvailable: boolean
  oauthClientIdConfigured: boolean
  oauthClientId: string
  message: string | null
}

export interface GitHubDeviceFlowStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface GitHubDeviceFlowPollResult {
  status: 'pending' | 'slow_down' | 'authorized' | 'expired' | 'denied' | 'error'
  authStatus?: GitHubAuthStatus
  error?: string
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

export interface ChatAvailableCommand {
  name: string
  description: string
  inputHint: string | null
}

export type ChatBackgroundCommandStatus = 'running' | 'exited' | 'killed'

export interface ChatBackgroundCommandView {
  id: string
  sessionId: string
  command: string
  args: string[]
  cwd: string
  source: 'acp-terminal' | 'direct-api'
  status: ChatBackgroundCommandStatus
  startedAt: string
  finishedAt: string | null
  exitCode: number | null
  signal: string | null
  output: string
  truncated: boolean
}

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
  hasMessages?: boolean
  permissionMode: ChatPermissionMode
  modelId: string | null
  effort: string | null
  usage: ChatSessionUsage | null
  configOptions: ChatConfigOptionView[]
  availableCommands?: ChatAvailableCommand[]
  backgroundCommands?: ChatBackgroundCommandView[]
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

export type GameKitCategory = 'persistence' | 'economy' | 'gameplay' | 'ui' | 'vfx'

export interface GameKitSummary {
  id: string
  name: string
  category: GameKitCategory
  description: string
  dependencies: string[]
  files: string[]
  setupNotes: string[]
  installed: boolean
}

export interface GameKitFilePreview {
  relativePath: string
  status: 'new' | 'identical' | 'conflict'
}

export interface GameKitInstallPreview {
  projectId: string
  requestedKitIds: string[]
  resolvedKitIds: string[]
  files: GameKitFilePreview[]
  conflictCount: number
}

export interface GameKitInstallRequest {
  projectId: string
  kitIds: string[]
  overwriteConflicts?: boolean
  runChecks?: boolean
}

export interface GameKitInstallResult {
  projectId: string
  installedKitIds: string[]
  writtenFiles: string[]
  skippedFiles: string[]
  setupNotes: string[]
  seleneResult: SeleneLintResult | null
  rojoBuildOk: boolean | null
  rojoBuildMessage: string | null
}

export interface RoblueMcpLastCall {
  toolName: string
  timestamp: string
  ok: boolean
  errorCode: string | null
}

export interface RoblueMcpBuildPlan {
  id: string
  projectId: string | null
  title: string
  summary: string
  steps: string[]
  createdAt: string
}

export interface RoblueMcpServerStatus {
  enabled: boolean
  listening: boolean
  endpoint: string | null
  executablePath: string
  hasToken: boolean
  maskedTokenHint: string | null
  encryptionAvailable: boolean
  lastCall: RoblueMcpLastCall | null
  submittedPlans: RoblueMcpBuildPlan[]
  error: string | null
}

export interface RoblueMcpTokenResult {
  token: string
  status: RoblueMcpServerStatus
}

export type AuditRuleId =
  | 'remote-no-validation'
  | 'datastore-unsafe'
  | 'connection-leak-risk'
  | 'waitforchild-no-timeout'
  | 'ui-offset-root'
  | 'unsafe-dynamic-exec'

export type AuditSeverity = 'critical' | 'warning' | 'info'

export type AuditCategory =
  | 'security'
  | 'persistence'
  | 'memory'
  | 'ui'
  | 'reliability'

export interface AuditFinding {
  id: string
  ruleId: AuditRuleId
  severity: AuditSeverity
  category: AuditCategory
  filePath: string
  line: number
  column: number
  snippet: string
  message: string
  remediation: string
}

export interface AuditScanRequest {
  projectId: string
  paths?: string[]
  rules?: AuditRuleId[]
}

export interface AuditScanResult {
  projectId: string
  scannedFiles: number
  durationMs: number
  counts: {
    critical: number
    warning: number
    info: number
    total: number
  }
  findings: AuditFinding[]
}

export interface AuditAiPromptRequest {
  projectId: string
  findingIds?: string[]
  findings: AuditFinding[]
  maxFiles?: number
}

export interface AuditAiPromptResult {
  prompt: string
  includedFiles: string[]
  truncated: boolean
}

export interface MarketGameEntry {
  universeId: string
  placeId: string | null
  rank: number
  name: string
  creatorName: string
  genre: string
  playing: number
  visits: number
  upVotes: number
  downVotes: number
  likeRatio: number | null
  thumbnailDataUrl: string | null
  playingDelta: number | null
  rankDelta: number | null
}

export interface MarketGenreSummary {
  genre: string
  gameCount: number
  sharePercent: number
  totalPlaying: number
  medianPlaying: number
  avgLikeRatio: number | null
}

export interface MarketSnapshotView {
  snapshotId: string | null
  fetchedAt: string | null
  sourceStatus: 'live' | 'cached' | 'offline-fallback' | 'empty'
  stale: boolean
  warning: string | null
  hasPreviousSnapshot: boolean
  games: MarketGameEntry[]
  genres: MarketGenreSummary[]
}

export interface MarketGameHistoryPoint {
  snapshotId: string
  fetchedAt: string
  rank: number
  playing: number
  upVotes: number
  downVotes: number
}

export type PromoTemplateId = 'prompt-story' | 'showcase' | 'teach-one-thing'

export type PromoFramingMode = 'crop-fill' | 'blur-pad'

export interface FfmpegStatus {
  available: boolean
  source: 'path' | 'managed' | 'override' | 'none'
  path: string | null
  version: string | null
  managedInstallSupported: boolean
  downloadSizeHint: string
  downloadSource: string
  message: string | null
}

export interface PromoCopyDraftRequest {
  projectId: string
  templateId: PromoTemplateId
  topic: string
  userNote?: string
}

export interface PromoCopyDraft {
  hook: string
  subtitle: string
  caption: string
  hashtags: string[]
  source: 'ai' | 'template'
}

export interface PromoRenderRequest {
  projectId: string
  clipPath: string
  outputPath?: string
  templateId: PromoTemplateId
  framing: PromoFramingMode
  hookText: string
  subtitleText?: string
  startSec?: number
  endSec?: number
}

export interface PromoRenderProgressEvent {
  jobId: string
  phase: 'preparing' | 'rendering' | 'done' | 'cancelled' | 'error'
  percent: number
  timeSec: number
  message: string
}

export interface PromoRenderResult {
  rendered: boolean
  outputPath: string | null
  durationSec: number
  message: string
}

export interface LanInterfaceOption {
  name: string
  address: string
  isPrivate: boolean
}

export interface PhoneCompanionStatus {
  enabled: boolean
  listening: boolean
  bindAddress: string | null
  port: number | null
  url: string | null
  pairingUrl: string | null
  qrSvg: string | null
  connectedClients: number
  interfaces: LanInterfaceOption[]
  warning: string | null
}

export type CreatorStoreCategory = 'models' | 'audio' | 'vfx'

export type ScriptSafetyBadge =
  | 'no-scripts'
  | 'scripts-verified'
  | 'scripts-inspect'
  | 'risky'

export type ScriptSafetySeverity = 'info' | 'warning' | 'high'

export interface ScriptSafetyFinding {
  ruleId: string
  title: string
  severity: ScriptSafetySeverity
  scriptPath: string
  line: number
  snippet: string
  explanation: string
}

export interface ScriptSafetyReport {
  badge: ScriptSafetyBadge
  summary: string
  scriptCount: number
  inspectedSource: boolean
  isVerifiedCreator: boolean
  findings: ScriptSafetyFinding[]
  note: string | null
}

export interface CreatorStoreItem {
  assetId: string
  name: string
  description: string
  category: CreatorStoreCategory
  assetTypeId: number
  creatorName: string
  creatorId: string | null
  isVerifiedCreator: boolean
  isEndorsed: boolean
  hasScripts: boolean
  upVotes: number
  downVotes: number
  thumbnailDataUrl: string | null
  previewBadge: ScriptSafetyBadge
}

export interface CreatorStoreSearchRequest {
  query: string
  category: CreatorStoreCategory
  page?: number
  limit?: number
  verifiedOnly?: boolean
}

export interface CreatorStoreSearchResult {
  items: CreatorStoreItem[]
  page: number
  totalResults: number
  hasMore: boolean
  rateLimited?: boolean
  warning?: string | null
}

export interface CreatorStoreInspectResult {
  item: CreatorStoreItem
  safety: ScriptSafetyReport
}

export interface CreatorStoreInsertRequest {
  projectId: string
  studioId: string
  assetId: string
  assetName: string
  category: CreatorStoreCategory
  parentPath?: string
  safetyAcknowledged: boolean
  safetyBadge: ScriptSafetyBadge
}

export interface PlaybookChapterSummary {
  id: string
  title: string
  category: string
  summary: string
  tags: string[]
  tokenEstimate: number
}

export interface PlaybookChapterDetail extends PlaybookChapterSummary {
  content: string
}

export interface RolePresetSummary {
  id: string
  label: string
  shortDescription: string
  defaultChapters: string[]
  recommendedEffort?: string | null
}

export interface ProjectPlaybookConfig {
  projectId: string
  enabledChapterIds: string[]
  autoMatch: boolean
  defaultRoleId: string | null
}

export interface ProjectPlaybookConfigUpdate {
  enabledChapterIds?: string[]
  autoMatch?: boolean
  defaultRoleId?: string | null
}

export interface ProjectMapPreview {
  projectId: string
  markdown: string
  existingAgentsMd: string | null
  mergedAgentsMd: string
  includedStudioSummary: boolean
  scriptCount: number
  moduleCount: number
}

export type ChatImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface ChatImageAttachment {
  id: string
  dataUrl: string
  mimeType: ChatImageMimeType
  label?: string
  width?: number
  height?: number
}

export interface ChatSendMessageOptions {
  roleId?: string | null
  chapterIds?: string[]
  agentId?: AgentId | null
  modelId?: string | null
  effort?: string | null
  images?: ChatImageAttachment[]
}

export interface RewindChatSessionRequest {
  sessionId: string
  partId: string
  rollbackChanges: boolean
}

export interface RewindChatSessionResult {
  detail: ChatSessionDetail
  rolledBackPaths: string[]
}

export interface UserMessagePart extends TimelinePartBase {
  kind: 'user_message'
  text: string
  images?: ChatImageAttachment[]
  roleId?: string | null
  roleLabel?: string | null
  playbookChapters?: string[]
}

export interface AgentMessagePart extends TimelinePartBase {
  kind: 'agent_message'
  text: string
  images?: ChatImageAttachment[]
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
  images?: ChatImageAttachment[]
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

export type TurnQaStatus = 'pass' | 'warn' | 'fail'

export interface TurnQaReport {
  status: TurnQaStatus
  studioId: string
  studioName: string
  beforeScreenshotPath: string | null
  afterScreenshotPath: string | null
  consoleErrorCount: number
  consoleWarningCount: number
  consoleExcerpt: string
  durationMs: number
  note: string | null
  ranAt: string
}

export interface RunQaPlaytestRequest {
  sessionId: string
  turnId: string
  studioId?: string
  durationMs?: number
  captureBefore?: boolean
}

export interface AttachQaSnapshotRequest {
  sessionId: string
  turnId: string
  studioId?: string
}

export interface RequestChangesInput {
  sessionId: string
  turnId: string
  feedback: string
  includeConsole?: boolean
}

export interface RequestChangesResult {
  dispatched: boolean
  sessionId: string
  prompt: string
  reason: string | null
}

export interface ChangesPart extends TimelinePartBase {
  kind: 'changes'
  turnId: string
  snapshotDir: string | null
  files: ChangeFileEntry[]
  qaReport?: TurnQaReport | null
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
  | { type: 'session_rewound'; sessionId: string; detail: ChatSessionDetail }
  | {
      type: 'background_commands_updated'
      sessionId: string
      commands: ChatBackgroundCommandView[]
    }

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
    name: 'Roblue'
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
  'rojo-plugin',
  'studio'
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

export type SetupRokitInstallMethod = 'managed-zip' | 'winget'

export type SetupStudioInstallMethod = 'winget' | 'download-and-run'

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
  method?:
    | SetupGitInstallMethod
    | SetupGhInstallMethod
    | SetupRokitInstallMethod
    | SetupStudioInstallMethod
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

export type SetupStudioLaunchMode = 'winget' | 'download-and-run' | 'open-browser'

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

// ---------- 3D Asset Forge ----------

export const ROBLOX_ASSET_PROFILES = ['prop', 'hero', 'tool', 'ugc', 'avatar'] as const
export type RobloxAssetProfile = (typeof ROBLOX_ASSET_PROFILES)[number]

export function isRobloxAssetProfile(value: unknown): value is RobloxAssetProfile {
  return (
    typeof value === 'string' &&
    (ROBLOX_ASSET_PROFILES as readonly string[]).includes(value)
  )
}

export type AssetReadinessStatus = 'ready' | 'warning' | 'blocked'
export type AssetKind = 'procedural' | 'imported'
export type AssetSourceFormat = 'procedural' | 'glb' | 'gltf' | 'obj' | 'fbx'
export type AssetCheckStatus = 'pass' | 'warn' | 'fail'
export type AssetStylePreset = 'low-poly' | 'pbr-stylized' | 'voxel' | 'realistic'

export const ROBLOX_COLLISION_FIDELITIES = [
  'Box',
  'Hull',
  'Default',
  'PreciseConvexDecomposition'
] as const
export type RobloxCollisionFidelity = (typeof ROBLOX_COLLISION_FIDELITIES)[number]

export const ROBLOX_RENDER_FIDELITIES = [
  'Automatic',
  'Performance',
  'Precise'
] as const
export type RobloxRenderFidelity = (typeof ROBLOX_RENDER_FIDELITIES)[number]

export interface AssetDimensionsStuds {
  x: number
  y: number
  z: number
}

export interface AssetPartSummary {
  name: string
  triangles: number
  vertices: number
  exceedsLimit: boolean
}

export interface AssetTextureSummary {
  name: string
  mimeType: string
  width: number
  height: number
  bytes: number
  slots: string[]
}

export interface AssetValidationCheck {
  id: string
  label: string
  status: AssetCheckStatus
  message: string
  actual: string
  target: string
  autoFixable: boolean
}

export interface RobloxValidationReport {
  profile: RobloxAssetProfile
  status: AssetReadinessStatus
  score: number
  totalTriangles: number
  maxMeshTriangles: number
  meshCount: number
  vertexCount: number
  fileSizeBytes: number
  estimatedVramBytes: number
  dimensionsStuds: AssetDimensionsStuds
  minYStuds: number
  hasNegativeScale: boolean
  hasUvs: boolean
  hasNormals: boolean
  recommendedCollision: RobloxCollisionFidelity
  canAutoFix: boolean
  parts: AssetPartSummary[]
  textures: AssetTextureSummary[]
  checks: AssetValidationCheck[]
}

export interface RobloxAssetPreset {
  collisionFidelity: RobloxCollisionFidelity
  renderFidelity: RobloxRenderFidelity
  anchored: boolean
  canCollide: boolean
  castShadow: boolean
  doubleSided: boolean
}

export interface ProceduralParamOption {
  label: string
  value: string
}

export type ProceduralParamDef =
  | {
      key: string
      label: string
      type: 'number'
      default: number
      min: number
      max: number
      step: number
    }
  | {
      key: string
      label: string
      type: 'color'
      default: string
    }
  | {
      key: string
      label: string
      type: 'boolean'
      default: boolean
    }
  | {
      key: string
      label: string
      type: 'select'
      default: string
      options: ProceduralParamOption[]
    }

export type ProceduralParamValues = Record<string, number | string | boolean>

export type AssetPivotMode = 'original' | 'bottom-center' | 'center'
export type AssetShadingMode = 'preserve' | 'flat' | 'smooth'
export type AssetMaxTextureSize = 0 | 256 | 512 | 1024 | 2048

export interface AssetEditParams {
  targetHeightStuds: number | null
  scaleMultiplier: number
  rotationDeg: { x: number; y: number; z: number }
  pivotMode: AssetPivotMode
  decimateRatio: number
  shading: AssetShadingMode
  albedoTint: string
  brightness: number
  saturation: number
  roughnessScale: number
  metalnessScale: number
  maxTextureSize: AssetMaxTextureSize
  doubleSided: boolean
  hiddenNodeNames: string[]
}

export interface ProjectAssetSummary {
  id: string
  projectId: string
  slug: string
  name: string
  kind: AssetKind
  sourceFormat: AssetSourceFormat
  profile: RobloxAssetProfile
  status: AssetReadinessStatus
  score: number
  totalTriangles: number
  meshCount: number
  fileSizeBytes: number
  dimensionsStuds: AssetDimensionsStuds
  robloxAssetId: string | null
  prompt: string | null
  style: AssetStylePreset | null
  relativeDir: string
  modelRelativePath: string
  thumbnailDataUrl: string | null
  largeFileWarning: boolean
  createdAt: string
  updatedAt: string
}

export interface AssetSessionMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  agentId?: AgentId | null
  agentName?: string | null
  modelId?: string | null
  effort?: string | null
  revisionId?: string | null
  revisionNumber?: number | null
  triangles?: number | null
  score?: number | null
  status?: AssetReadinessStatus | null
  createdAt: string
}

export interface AssetRevisionSummary {
  id: string
  number: number
  summary: string
  agentName: string | null
  modelId: string | null
  effort?: string | null
  triangles: number
  score: number
  status: AssetReadinessStatus
  createdAt: string
}

export interface ProjectAssetDetail extends ProjectAssetSummary {
  generatorCode: string | null
  paramsSchema: ProceduralParamDef[]
  paramValues: ProceduralParamValues
  editParams: AssetEditParams
  hasSourceBackup: boolean
  validation: RobloxValidationReport
  robloxPreset: RobloxAssetPreset
  rigPreset?: AssetRigPreset
  sessionMessages: AssetSessionMessage[]
  revisions: AssetRevisionSummary[]
  lastAgentId: AgentId | null
  lastModelId: string | null
  lastEffort?: string | null
}

export interface AssetBinaryPayload {
  bytes: Uint8Array
  mimeType: string
  fileName: string
  fileSizeBytes: number
}

export interface AssetGenerateRequest {
  projectId: string
  name?: string
  prompt: string
  style: AssetStylePreset
  profile: RobloxAssetProfile
  targetHeightStuds?: number
  agentId?: AgentId
  modelId?: string | null
  effort?: string | null
}

export interface AssetRefineRequest {
  projectId: string
  assetId: string
  instruction: string
  agentId?: AgentId
  modelId?: string | null
  effort?: string | null
}

export type AssetGenerationPhase =
  | 'prompting'
  | 'compiling'
  | 'validating'
  | 'repairing'
  | 'done'
  | 'error'
  | 'cancelled'

export interface AssetGenerationEvent {
  jobId: string
  projectId: string
  phase: AssetGenerationPhase
  message: string
  attempt: number
  assetId?: string
  error?: string
}

export interface AssetTemplateSummary {
  id: string
  name: string
  description: string
  profile: RobloxAssetProfile
  style: AssetStylePreset
}

export interface AssetMetaUpdateInput {
  name?: string
  profile?: RobloxAssetProfile
  robloxAssetId?: string | null
  robloxPreset?: Partial<RobloxAssetPreset>
  rigPreset?: AssetRigPreset
}

export interface AssetVisualCritiqueImage {
  angle: string
  dataUrl: string
}

export interface AssetVisualCritiqueRequest {
  projectId: string
  assetId: string
  images: AssetVisualCritiqueImage[]
  agentId?: AgentId
  modelId?: string | null
  effort?: string | null
}

export interface AssetVisualCritiqueResult {
  status: 'refined' | 'looks-good' | 'unsupported'
  message: string
  asset: ProjectAssetDetail | null
}

export interface AssetImportBufferInput {
  projectId: string
  fileName: string
  bytes: Uint8Array
  sourceFormat?: AssetSourceFormat
  name?: string
  profile?: RobloxAssetProfile
}

export interface AssetExportResult {
  exported: boolean
  paths: string[]
  message: string
}

export interface AssetCatalogSyncResult {
  catalogJsonPath: string
  luauPath: string
  assetCount: number
}

// ---------- Phase A4: Roblox Open Cloud, Studio Live Insert & Power Tools ----------

export type RobloxCreatorType = 'user' | 'group'

export interface RobloxOpenCloudStatus {
  configured: boolean
  encryptionAvailable: boolean
  hasApiKey: boolean
  maskedKeyHint: string | null
  creatorType: RobloxCreatorType
  creatorId: string
}

export interface RobloxOpenCloudUpdateInput {
  apiKey?: string
  clearApiKey?: boolean
  creatorType?: RobloxCreatorType
  creatorId?: string
}

export type AssetUploadPhase =
  | 'uploading'
  | 'polling'
  | 'done'
  | 'error'
  | 'cancelled'

export interface AssetUploadEvent {
  jobId: string
  projectId: string
  assetId: string
  phase: AssetUploadPhase
  message: string
  robloxAssetId?: string
  error?: string
}

export type AssetUploadTransport = 'studio-mcp' | 'open-cloud-api'

export interface AssetUploadResult {
  asset: ProjectAssetDetail
  robloxAssetId: string
  operationId: string | null
  transport: AssetUploadTransport
}

export interface StudioAssetUploadCapabilities {
  mcpReady: boolean
  studioId: string | null
  studioName: string | null
  hasOpenCloudInvoke: boolean
  hasAssetRead: boolean
  hasAssetWrite: boolean
  requestsEnabled: boolean
  uploadDirectories: string[]
  pathApproved: boolean
  creatorType: RobloxCreatorType
  creatorId: string | null
  reason: string | null
}

export interface AssetUploadRouteStatus {
  activeRoute: AssetUploadTransport | 'none'
  mcp: StudioAssetUploadCapabilities
  openCloudFallback: RobloxOpenCloudStatus
  summary: string
}

export interface StudioPermissionRequestResult {
  granted: boolean
  message: string
}

export interface StudioInsertTargetSummary {
  id: string
  name: string
  mode: string | null
  isPlaying: boolean
}

export interface StudioAssetInsertCapabilities {
  ready: boolean
  studios: StudioInsertTargetSummary[]
  supportsInsertAsset: boolean
  supportsExecuteLuau: boolean
  message: string | null
}

export interface StudioInsertAssetRequest {
  projectId: string
  assetId: string
  studioId: string
  parentPath?: string
  applyPreset?: boolean
}

export interface StudioInsertAssetResult {
  inserted: boolean
  studioId: string
  studioName: string
  parentPath: string
  robloxAssetId: string
  presetApplied: boolean
  message: string
}

export interface AssetLodLevelSummary {
  level: 0 | 1 | 2
  label: string
  ratio: number
  triangles: number
  fileSizeBytes: number
  reductionPercent: number
  recommendedDistanceStuds: number
}

export interface AssetLodReport {
  assetId: string
  generatedAt: string
  levels: AssetLodLevelSummary[]
}

export interface AssetSplitResult {
  createdAssets: ProjectAssetDetail[]
  message: string
}

export interface ProjectAssetBudgetEntry {
  id: string
  slug: string
  name: string
  profile: RobloxAssetProfile
  status: AssetReadinessStatus
  score: number
  triangles: number
  fileSizeBytes: number
  estimatedVramBytes: number
  hasRobloxAssetId: boolean
}

export interface ProjectAssetBudgetSummary {
  projectId: string
  totalAssets: number
  readyCount: number
  warningCount: number
  blockedCount: number
  uploadedCount: number
  missingUploadCount: number
  totalTriangles: number
  averageTriangles: number
  totalFileBytes: number
  totalEstimatedVramBytes: number
  mobileRating: 'great' | 'moderate' | 'heavy'
  guidance: string
  assets: ProjectAssetBudgetEntry[]
}

export type ChatMediaKind = 'image' | 'video' | 'audio'

export interface ChatMediaPayload {
  kind: ChatMediaKind
  mimeType: string
  fileName: string
  resolvedPath: string
  size: number
  bytes: Uint8Array
}

export interface FileSearchOptions {
  caseSensitive?: boolean
  wholeWord?: boolean
  regex?: boolean
  include?: string
  exclude?: string
  maxResults?: number
}

export interface RoblueApi {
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
    setAppPreferences: (
      input: AppPreferencesUpdate
    ) => Promise<IpcResult<Settings>>
    setDefaultAgentModel: (
      agentId: AgentId,
      modelId: string | null
    ) => Promise<IpcResult<Settings>>
    setDefaultAgentEffort: (
      agentId: AgentId,
      effort: string | null
    ) => Promise<IpcResult<Settings>>
    setDefaultAgentPermission: (
      agentId: AgentId,
      mode: ChatPermissionMode | null
    ) => Promise<IpcResult<Settings>>
    setFeatureAgent: (
      feature: AgentFeature,
      config: FeatureAgentConfig
    ) => Promise<IpcResult<Settings>>
    getRobloxOpenCloud: () => Promise<IpcResult<RobloxOpenCloudStatus>>
    setRobloxOpenCloud: (
      input: RobloxOpenCloudUpdateInput
    ) => Promise<IpcResult<RobloxOpenCloudStatus>>
  }
  github: {
    authStatus: (refresh?: boolean) => Promise<IpcResult<GitHubAuthStatus>>
    startDeviceFlow: (clientId?: string) => Promise<IpcResult<GitHubDeviceFlowStart>>
    pollDeviceFlow: (
      deviceCode: string,
      clientId?: string
    ) => Promise<IpcResult<GitHubDeviceFlowPollResult>>
    setToken: (token: string) => Promise<IpcResult<GitHubAuthStatus>>
    setOAuthClientId: (clientId: string) => Promise<IpcResult<GitHubAuthStatus>>
    signOut: () => Promise<IpcResult<GitHubAuthStatus>>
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
    listModels: (
      agentId: AgentId,
      projectId?: string,
      refresh?: boolean
    ) => Promise<IpcResult<AgentModelsResult>>
    addCustom: (input: AddCustomAgentInput) => Promise<IpcResult<CustomAgentConfig>>
    removeCustom: (agentId: AgentId) => Promise<IpcResult<void>>
    listInstallable: () => Promise<IpcResult<InstallableAgentSummary[]>>
    install: (agentId: AgentId) => Promise<IpcResult<AgentInstallResult>>
    cancelInstall: () => Promise<IpcResult<void>>
    onInstallProgress: (
      listener: (event: AgentInstallProgressEvent) => void
    ) => () => void
  }
  mcp: {
    list: (refresh?: boolean) => Promise<IpcResult<McpServerView[]>>
    create: (input: McpServerInput) => Promise<IpcResult<McpServerView>>
    update: (id: string, input: McpServerInput) => Promise<IpcResult<McpServerView>>
    setEnabled: (id: string, enabled: boolean) => Promise<IpcResult<McpServerView>>
    delete: (id: string) => Promise<IpcResult<void>>
    probe: (id: string) => Promise<IpcResult<McpProbeResult>>
    pickCommand: () => Promise<IpcResult<string | null>>
    listPresets: () => Promise<IpcResult<McpPresetSummary[]>>
    enablePreset: (presetId: string) => Promise<IpcResult<McpServerView>>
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
      options?: boolean | FileSearchOptions
    ) => Promise<IpcResult<FileSearchResult>>
    watch: (projectId: string) => Promise<IpcResult<void>>
    unwatch: () => Promise<IpcResult<void>>
    getPathForFile?: (file: File) => string | null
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
      options?: {
        stageAllIfUnstaged?: boolean
        agentId?: AgentId
        modelId?: string | null
        effort?: string | null
      }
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
    vfsGrants: () => Promise<IpcResult<StudioVfsGrantsStatus>>
  }
  chat: {
    listSessions: (projectId?: string) => Promise<IpcResult<ChatSessionSummary[]>>
    createSession: (
      projectId: string,
      options?: CreateChatSessionOptions
    ) => Promise<IpcResult<ChatSessionDetail>>
    getSession: (sessionId: string) => Promise<IpcResult<ChatSessionDetail>>
    sendMessage: (
      sessionId: string,
      text: string,
      options?: ChatSendMessageOptions
    ) => Promise<IpcResult<void>>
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
    runQaPlaytest: (request: RunQaPlaytestRequest) => Promise<IpcResult<ChangesPart>>
    cancelQaPlaytest: (sessionId: string, turnId: string) => Promise<IpcResult<void>>
    attachQaSnapshot: (request: AttachQaSnapshotRequest) => Promise<IpcResult<ChangesPart>>
    readQaImage: (imagePath: string) => Promise<IpcResult<string>>
    readMedia: (projectId: string, rawPath: string) => Promise<IpcResult<ChatMediaPayload>>
    revealMedia: (projectId: string, rawPath: string) => Promise<IpcResult<void>>
    requestChanges: (input: RequestChangesInput) => Promise<IpcResult<RequestChangesResult>>
    restartSession: (sessionId: string) => Promise<IpcResult<ChatSessionDetail>>
    rewindSession: (
      request: RewindChatSessionRequest
    ) => Promise<IpcResult<RewindChatSessionResult>>
    getGuidance: (projectId: string) => Promise<IpcResult<string | null>>
    renameSession: (
      sessionId: string,
      title: string
    ) => Promise<IpcResult<ChatSessionSummary>>
    setSessionPinned: (
      sessionId: string,
      pinned: boolean
    ) => Promise<IpcResult<ChatSessionSummary>>
    setPermissionMode: (
      sessionId: string,
      mode: ChatPermissionMode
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
    switchAgent: (
      sessionId: string,
      config: { agentId: AgentId; modelId?: string | null; effort?: string | null }
    ) => Promise<IpcResult<ChatSessionDetail>>
    killBackgroundCommand: (
      sessionId: string,
      commandId: string
    ) => Promise<IpcResult<void>>
    dismissBackgroundCommand: (
      sessionId: string,
      commandId: string
    ) => Promise<IpcResult<void>>
    onEvent: (listener: (event: ChatEvent) => void) => () => void
  }
  playbook: {
    list: () => Promise<
      IpcResult<{ chapters: PlaybookChapterSummary[]; roles: RolePresetSummary[] }>
    >
    getChapter: (chapterId: string) => Promise<IpcResult<PlaybookChapterDetail>>
    getProjectConfig: (projectId: string) => Promise<IpcResult<ProjectPlaybookConfig>>
    setProjectConfig: (
      projectId: string,
      update: ProjectPlaybookConfigUpdate
    ) => Promise<IpcResult<ProjectPlaybookConfig>>
    mapProject: (projectId: string) => Promise<IpcResult<ProjectMapPreview>>
    applyProjectMap: (
      projectId: string,
      mergedAgentsMd: string
    ) => Promise<IpcResult<{ saved: boolean; path: string }>>
  }
  kits: {
    list: (projectId?: string) => Promise<IpcResult<GameKitSummary[]>>
    preview: (
      projectId: string,
      kitIds: string[]
    ) => Promise<IpcResult<GameKitInstallPreview>>
    install: (request: GameKitInstallRequest) => Promise<IpcResult<GameKitInstallResult>>
  }
  creatorStore: {
    search: (
      request: CreatorStoreSearchRequest
    ) => Promise<IpcResult<CreatorStoreSearchResult>>
    inspect: (
      assetId: string,
      knownItem?: CreatorStoreItem
    ) => Promise<IpcResult<CreatorStoreInspectResult>>
    insert: (
      request: CreatorStoreInsertRequest
    ) => Promise<IpcResult<StudioInsertAssetResult>>
  }
  roblueMcp: {
    getStatus: () => Promise<IpcResult<RoblueMcpServerStatus>>
    setEnabled: (enabled: boolean) => Promise<IpcResult<RoblueMcpServerStatus>>
    rotateToken: () => Promise<IpcResult<RoblueMcpTokenResult>>
    revokeToken: () => Promise<IpcResult<RoblueMcpServerStatus>>
    revealToken: () => Promise<IpcResult<string | null>>
    dismissPlan: (planId: string) => Promise<IpcResult<RoblueMcpServerStatus>>
  }
  audit: {
    scan: (request: AuditScanRequest) => Promise<IpcResult<AuditScanResult>>
    buildAiPrompt: (
      request: AuditAiPromptRequest
    ) => Promise<IpcResult<AuditAiPromptResult>>
  }
  market: {
    getSnapshot: () => Promise<IpcResult<MarketSnapshotView>>
    refresh: () => Promise<IpcResult<MarketSnapshotView>>
    gameHistory: (
      universeId: string,
      limit?: number
    ) => Promise<IpcResult<MarketGameHistoryPoint[]>>
  }
  media: {
    ffmpegStatus: () => Promise<IpcResult<FfmpegStatus>>
    installFfmpeg: () => Promise<IpcResult<FfmpegStatus>>
    pickClip: () => Promise<IpcResult<string | null>>
    draftCopy: (request: PromoCopyDraftRequest) => Promise<IpcResult<PromoCopyDraft>>
    renderPromo: (request: PromoRenderRequest) => Promise<IpcResult<PromoRenderResult>>
    cancelRender: () => Promise<IpcResult<void>>
    onRenderProgress: (
      listener: (event: PromoRenderProgressEvent) => void
    ) => () => void
  }
  companion: {
    getStatus: () => Promise<IpcResult<PhoneCompanionStatus>>
    enable: (bindAddress?: string) => Promise<IpcResult<PhoneCompanionStatus>>
    disable: () => Promise<IpcResult<PhoneCompanionStatus>>
    rotateToken: () => Promise<IpcResult<PhoneCompanionStatus>>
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
    nodeStatus: () => Promise<IpcResult<NodeRuntimeStatus>>
    installNode: () => Promise<IpcResult<SetupInstallResult>>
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
  assets: {
    list: (projectId: string) => Promise<IpcResult<ProjectAssetSummary[]>>
    get: (projectId: string, assetId: string) => Promise<IpcResult<ProjectAssetDetail>>
    readBinary: (
      projectId: string,
      assetId: string,
      variant?: 'model' | 'source' | 'lod1' | 'lod2'
    ) => Promise<IpcResult<AssetBinaryPayload>>
    pickImportFile: () => Promise<IpcResult<string | null>>
    importFile: (
      projectId: string,
      filePath: string,
      profile?: RobloxAssetProfile
    ) => Promise<IpcResult<ProjectAssetDetail>>
    importBuffer: (
      input: AssetImportBufferInput
    ) => Promise<IpcResult<ProjectAssetDetail>>
    templates: () => Promise<IpcResult<AssetTemplateSummary[]>>
    createFromTemplate: (
      projectId: string,
      templateId: string,
      name?: string
    ) => Promise<IpcResult<ProjectAssetDetail>>
    generate: (request: AssetGenerateRequest) => Promise<IpcResult<ProjectAssetDetail>>
    cancelGenerate: (jobId?: string) => Promise<IpcResult<void>>
    refine: (request: AssetRefineRequest) => Promise<IpcResult<ProjectAssetDetail>>
    restoreRevision: (
      projectId: string,
      assetId: string,
      revisionId: string
    ) => Promise<IpcResult<ProjectAssetDetail>>
    updateParams: (
      projectId: string,
      assetId: string,
      paramValues: ProceduralParamValues
    ) => Promise<IpcResult<ProjectAssetDetail>>
    updateCode: (
      projectId: string,
      assetId: string,
      code: string
    ) => Promise<IpcResult<ProjectAssetDetail>>
    applyEdits: (
      projectId: string,
      assetId: string,
      editParams: AssetEditParams
    ) => Promise<IpcResult<ProjectAssetDetail>>
    autoFix: (projectId: string, assetId: string) => Promise<IpcResult<ProjectAssetDetail>>
    resetEdits: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<ProjectAssetDetail>>
    updateMeta: (
      projectId: string,
      assetId: string,
      patch: AssetMetaUpdateInput
    ) => Promise<IpcResult<ProjectAssetDetail>>
    saveThumbnail: (
      projectId: string,
      assetId: string,
      dataUrl: string
    ) => Promise<IpcResult<ProjectAssetDetail>>
    delete: (projectId: string, assetId: string) => Promise<IpcResult<void>>
    exportGlb: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    exportObj: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    exportPbrPack: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    exportRbxmx: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    visualCritique: (
      request: AssetVisualCritiqueRequest
    ) => Promise<IpcResult<AssetVisualCritiqueResult>>
    reveal: (projectId: string, assetId: string) => Promise<IpcResult<void>>
    syncCatalog: (projectId: string) => Promise<IpcResult<AssetCatalogSyncResult>>
    uploadRoblox: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetUploadResult>>
    uploadRouteStatus: (
      projectId: string,
      assetId?: string
    ) => Promise<IpcResult<AssetUploadRouteStatus>>
    requestStudioUploadPerms: (
      projectId: string,
      studioId: string
    ) => Promise<IpcResult<StudioPermissionRequestResult>>
    cancelUpload: (jobId?: string) => Promise<IpcResult<void>>
    onUploadEvent: (listener: (event: AssetUploadEvent) => void) => () => void
    studioInsertCapabilities: (
      projectId: string
    ) => Promise<IpcResult<StudioAssetInsertCapabilities>>
    insertIntoStudio: (
      request: StudioInsertAssetRequest
    ) => Promise<IpcResult<StudioInsertAssetResult>>
    generateLods: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetLodReport>>
    exportLodPack: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    splitPart: (
      projectId: string,
      assetId: string,
      partName: string
    ) => Promise<IpcResult<AssetSplitResult>>
    splitAllParts: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetSplitResult>>
    exportSplitParts: (
      projectId: string,
      assetId: string
    ) => Promise<IpcResult<AssetExportResult>>
    projectBudget: (
      projectId: string
    ) => Promise<IpcResult<ProjectAssetBudgetSummary>>
    onGenerationEvent: (
      listener: (event: AssetGenerationEvent) => void
    ) => () => void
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
  settingsSetAppPreferences: 'settings:set-app-preferences',
  settingsSetDefaultAgentModel: 'settings:set-default-agent-model',
  settingsSetDefaultAgentEffort: 'settings:set-default-agent-effort',
  settingsSetDefaultAgentPermission: 'settings:set-default-agent-permission',
  settingsSetFeatureAgent: 'settings:set-feature-agent',
  settingsGetRobloxOpenCloud: 'settings:get-roblox-open-cloud',
  settingsSetRobloxOpenCloud: 'settings:set-roblox-open-cloud',
  githubAuthStatus: 'github:auth-status',
  githubAuthStartDeviceFlow: 'github:auth-start-device-flow',
  githubAuthPollDeviceFlow: 'github:auth-poll-device-flow',
  githubAuthSetToken: 'github:auth-set-token',
  githubAuthSetOAuthClientId: 'github:auth-set-oauth-client-id',
  githubAuthSignOut: 'github:auth-sign-out',
  updaterGetStatus: 'updater:get-status',
  updaterCheck: 'updater:check',
  updaterDownload: 'updater:download',
  updaterInstall: 'updater:install',
  updaterStatusChanged: 'updater:status-changed',
  agentList: 'agent:list',
  agentProbe: 'agent:probe',
  agentListModels: 'agent:list-models',
  agentAddCustom: 'agent:add-custom',
  agentRemoveCustom: 'agent:remove-custom',
  agentListInstallable: 'agent:list-installable',
  agentInstall: 'agent:install',
  agentCancelInstall: 'agent:cancel-install',
  agentInstallProgress: 'agent:install-progress',
  mcpList: 'mcp:list',
  mcpCreate: 'mcp:create',
  mcpUpdate: 'mcp:update',
  mcpSetEnabled: 'mcp:set-enabled',
  mcpDelete: 'mcp:delete',
  mcpProbe: 'mcp:probe',
  mcpPickCommand: 'mcp:pick-command',
  mcpListPresets: 'mcp:list-presets',
  mcpEnablePreset: 'mcp:enable-preset',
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
  studioVfsGrants: 'studio:vfs-grants',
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
  chatRunQaPlaytest: 'chat:run-qa-playtest',
  chatCancelQaPlaytest: 'chat:cancel-qa-playtest',
  chatAttachQaSnapshot: 'chat:attach-qa-snapshot',
  chatReadQaImage: 'chat:read-qa-image',
  chatReadMedia: 'chat:read-media',
  chatRevealMedia: 'chat:reveal-media',
  chatRequestChanges: 'chat:request-changes',
  chatRestartSession: 'chat:restart-session',
  chatRewindSession: 'chat:rewind-session',
  chatGetGuidance: 'chat:get-guidance',
  chatRenameSession: 'chat:rename-session',
  chatSetSessionPinned: 'chat:set-session-pinned',
  chatSetPermissionMode: 'chat:set-permission-mode',
  chatExportSession: 'chat:export-session',
  chatListPermissionAudit: 'chat:list-permission-audit',
  chatSetConfigOption: 'chat:set-config-option',
  chatSwitchAgent: 'chat:switch-agent',
  chatKillBackgroundCommand: 'chat:kill-background-command',
  chatDismissBackgroundCommand: 'chat:dismiss-background-command',
  chatEvent: 'chat:event',
  playbookList: 'playbook:list',
  playbookGetChapter: 'playbook:get-chapter',
  playbookGetProjectConfig: 'playbook:get-project-config',
  playbookSetProjectConfig: 'playbook:set-project-config',
  playbookMapProject: 'playbook:map-project',
  playbookApplyProjectMap: 'playbook:apply-project-map',
  kitsList: 'kits:list',
  kitsPreview: 'kits:preview',
  kitsInstall: 'kits:install',
  creatorStoreSearch: 'creator-store:search',
  creatorStoreInspect: 'creator-store:inspect',
  creatorStoreInsert: 'creator-store:insert',
  roblueMcpStatus: 'roblue-mcp:status',
  roblueMcpSetEnabled: 'roblue-mcp:set-enabled',
  roblueMcpRotateToken: 'roblue-mcp:rotate-token',
  roblueMcpRevokeToken: 'roblue-mcp:revoke-token',
  roblueMcpRevealToken: 'roblue-mcp:reveal-token',
  roblueMcpDismissPlan: 'roblue-mcp:dismiss-plan',
  auditScan: 'audit:scan',
  auditBuildAiPrompt: 'audit:build-ai-prompt',
  marketGetSnapshot: 'market:get-snapshot',
  marketRefresh: 'market:refresh',
  marketGameHistory: 'market:game-history',
  mediaFfmpegStatus: 'media:ffmpeg-status',
  mediaInstallFfmpeg: 'media:install-ffmpeg',
  mediaPickClip: 'media:pick-clip',
  mediaDraftCopy: 'media:draft-copy',
  mediaRenderPromo: 'media:render-promo',
  mediaCancelRender: 'media:cancel-render',
  mediaRenderProgress: 'media:render-progress',
  companionStatus: 'companion:status',
  companionEnable: 'companion:enable',
  companionDisable: 'companion:disable',
  companionRotateToken: 'companion:rotate-token',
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
  setupNodeStatus: 'setup:node-status',
  setupInstallNode: 'setup:install-node',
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
  sceneUpdated: 'scene:updated',
  assetsList: 'assets:list',
  assetsGet: 'assets:get',
  assetsReadBinary: 'assets:read-binary',
  assetsPickImportFile: 'assets:pick-import-file',
  assetsImportFile: 'assets:import-file',
  assetsImportBuffer: 'assets:import-buffer',
  assetsTemplates: 'assets:templates',
  assetsCreateFromTemplate: 'assets:create-from-template',
  assetsGenerate: 'assets:generate',
  assetsCancelGenerate: 'assets:cancel-generate',
  assetsRefine: 'assets:refine',
  assetsRestoreRevision: 'assets:restore-revision',
  assetsUpdateParams: 'assets:update-params',
  assetsUpdateCode: 'assets:update-code',
  assetsApplyEdits: 'assets:apply-edits',
  assetsAutoFix: 'assets:auto-fix',
  assetsResetEdits: 'assets:reset-edits',
  assetsUpdateMeta: 'assets:update-meta',
  assetsSaveThumbnail: 'assets:save-thumbnail',
  assetsDelete: 'assets:delete',
  assetsExportGlb: 'assets:export-glb',
  assetsExportObj: 'assets:export-obj',
  assetsExportPbrPack: 'assets:export-pbr-pack',
  assetsExportRbxmx: 'assets:export-rbxmx',
  assetsVisualCritique: 'assets:visual-critique',
  assetsReveal: 'assets:reveal',
  assetsSyncCatalog: 'assets:sync-catalog',
  assetsGenerationEvent: 'assets:generation-event',
  assetsUploadRoblox: 'assets:upload-roblox',
  assetsUploadRouteStatus: 'assets:upload-route-status',
  assetsRequestStudioUploadPerms: 'assets:request-studio-upload-perms',
  assetsCancelUpload: 'assets:cancel-upload',
  assetsUploadEvent: 'assets:upload-event',
  assetsStudioInsertCapabilities: 'assets:studio-insert-capabilities',
  assetsInsertIntoStudio: 'assets:insert-into-studio',
  assetsGenerateLods: 'assets:generate-lods',
  assetsExportLodPack: 'assets:export-lod-pack',
  assetsSplitPart: 'assets:split-part',
  assetsSplitAllParts: 'assets:split-all-parts',
  assetsExportSplitParts: 'assets:export-split-parts',
  assetsProjectBudget: 'assets:project-budget'
} as const
