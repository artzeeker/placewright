import path from 'node:path'
import {
  AGENT_FEATURES,
  AGENT_IDS,
  DEFAULT_THEME_PREFERENCE,
  DIRECT_API_PROVIDERS,
  isAgentFeature,
  isAgentId,
  isChatPermissionMode,
  isStartupView,
  isThemePreference,
  isUiDensity,
  type AddCustomAgentInput,
  type AgentFeature,
  type AgentId,
  type AppPreferencesUpdate,
  type ChatPermissionMode,
  type CustomAgentConfig,
  type DirectApiProviderId,
  type FeatureAgentConfig,
  type RobloxCreatorType,
  type Settings,
  type StartupView,
  type ThemePreference,
  type UiDensity
} from '@shared/contracts'
import type { SettingsRepository } from '../database/settingsRepository'

export const SETTING_KEYS = {
  legacyAgentOverridePath: 'agent.overridePath',
  overridePrefix: 'agent.overridePath.',
  defaultModelPrefix: 'agent.defaultModel.',
  defaultEffortPrefix: 'agent.defaultEffort.',
  defaultPermissionPrefix: 'agent.defaultPermission.',
  featureAgentPrefix: 'agent.feature.',
  activeAgentId: 'agent.activeId',
  customAgents: 'agent.customProviders',
  activeProjectId: 'ui.activeProjectId',
  desktopNotifications: 'ui.desktopNotifications',
  autoCheckUpdates: 'app.autoCheckUpdates',
  defaultPermissionMode: 'chat.defaultPermissionMode',
  uiDensity: 'app.uiDensity',
  editorFontSize: 'app.editorFontSize',
  startupView: 'app.startupView',
  themeMode: 'app.themeMode',
  onboardingCompletedVersion: 'onboarding.completedVersion',
  defaultProjectsDir: 'onboarding.defaultProjectsDir',
  robloxOpenCloudCreatorType: 'roblox.openCloud.creatorType',
  robloxOpenCloudCreatorId: 'roblox.openCloud.creatorId',
  rojoPluginSyncedVersion: 'setup.rojoPluginSyncedVersion',
  githubOAuthClientId: 'github.oauthClientId',
  directApiProvider: 'directApi.provider',
  directApiBaseUrl: 'directApi.baseUrl',
  directApiCustomModel: 'directApi.customModel',
  roblueMcpEnabled: 'mcp.roblueServer.enabled'
} as const

function overrideKey(agentId: AgentId): string {
  return `${SETTING_KEYS.overridePrefix}${agentId}`
}

function validateLauncherPath(cleaned: string): void {
  if (cleaned.includes('\0')) {
    throw new Error('Launcher path contains invalid characters.')
  }
  if (cleaned.length > 4096) {
    throw new Error('Launcher path is too long.')
  }
  if (/^(\\\\|\/\/)/.test(cleaned)) {
    throw new Error('Network (UNC) launcher paths are not supported.')
  }
  if (!path.isAbsolute(cleaned) && !path.win32.isAbsolute(cleaned)) {
    throw new Error('Launcher path must be an absolute path.')
  }
}

export class SettingsService {
  constructor(private readonly repository: SettingsRepository) {}

  getSettings(): Settings {
    const overridePaths: Record<string, string> = {}
    for (const agentId of Object.values(AGENT_IDS)) {
      overridePaths[agentId] = this.getAgentOverridePath(agentId)
    }
    const all = this.repository.getAll()
    for (const [key, value] of all.entries()) {
      if (key.startsWith(SETTING_KEYS.overridePrefix)) {
        const id = key.slice(SETTING_KEYS.overridePrefix.length)
        if (isAgentId(id)) {
          overridePaths[id] = value
        }
      }
    }

    const defaultModelByAgent: Record<string, string> = {}
    const defaultEffortByAgent: Record<string, string> = {}
    const defaultPermissionByAgent: Record<string, ChatPermissionMode> = {}
    for (const [key, value] of all.entries()) {
      if (key.startsWith(SETTING_KEYS.defaultModelPrefix) && value.trim()) {
        const id = key.slice(SETTING_KEYS.defaultModelPrefix.length)
        if (isAgentId(id)) {
          defaultModelByAgent[id] = value.trim()
        }
      } else if (key.startsWith(SETTING_KEYS.defaultEffortPrefix) && value.trim()) {
        const id = key.slice(SETTING_KEYS.defaultEffortPrefix.length)
        if (isAgentId(id)) {
          defaultEffortByAgent[id] = value.trim()
        }
      } else if (key.startsWith(SETTING_KEYS.defaultPermissionPrefix)) {
        const id = key.slice(SETTING_KEYS.defaultPermissionPrefix.length)
        if (isAgentId(id) && isChatPermissionMode(value)) {
          defaultPermissionByAgent[id] = value
        }
      }
    }

    const featureAgents = {} as Record<AgentFeature, FeatureAgentConfig>
    for (const feature of AGENT_FEATURES) {
      featureAgents[feature] = this.getFeatureAgent(feature)
    }

    const storedActive = this.repository.get(SETTING_KEYS.activeAgentId)
    return {
      activeAgentId: isAgentId(storedActive) ? storedActive : AGENT_IDS.deepseekHarness,
      agentOverridePaths: overridePaths,
      activeProjectId: this.repository.get(SETTING_KEYS.activeProjectId) ?? '',
      desktopNotifications:
        this.repository.get(SETTING_KEYS.desktopNotifications) !== 'false',
      autoCheckUpdates:
        this.repository.get(SETTING_KEYS.autoCheckUpdates) !== 'false',
      defaultPermissionMode: this.getDefaultPermissionMode(),
      uiDensity: this.getUiDensity(),
      editorFontSize: this.getEditorFontSize(),
      startupView: this.getStartupView(),
      themeMode: this.getThemeMode(),
      customAgents: this.getCustomAgents(),
      defaultModelByAgent,
      defaultEffortByAgent,
      defaultPermissionByAgent,
      featureAgents
    }
  }

  getActiveAgentId(): AgentId {
    const stored = this.repository.get(SETTING_KEYS.activeAgentId)
    return isAgentId(stored) ? stored : AGENT_IDS.deepseekHarness
  }

  getAgentOverridePath(agentId: AgentId): string {
    const stored = this.repository.get(overrideKey(agentId))
    if (stored !== undefined) {
      return stored
    }
    // Before P3 multi-agent support, only DeepSeek Harness had an override key.
    if (agentId === AGENT_IDS.deepseekHarness) {
      return this.repository.get(SETTING_KEYS.legacyAgentOverridePath) ?? ''
    }
    return ''
  }

  setAgentOverridePath(agentId: AgentId, launcherPath: string): Settings {
    if (!isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    const cleaned = launcherPath.trim()
    if (cleaned) {
      validateLauncherPath(cleaned)
      this.repository.set(overrideKey(agentId), cleaned)
    } else {
      this.repository.delete(overrideKey(agentId))
    }
    if (agentId === AGENT_IDS.deepseekHarness) {
      this.repository.delete(SETTING_KEYS.legacyAgentOverridePath)
    }
    return this.getSettings()
  }

  setActiveAgentId(agentId: AgentId): Settings {
    if (!isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    this.repository.set(SETTING_KEYS.activeAgentId, agentId)
    return this.getSettings()
  }

  setActiveProjectId(projectId: string): Settings {
    if (projectId) {
      this.repository.set(SETTING_KEYS.activeProjectId, projectId)
    } else {
      this.repository.delete(SETTING_KEYS.activeProjectId)
    }
    return this.getSettings()
  }

  setDesktopNotifications(enabled: boolean): Settings {
    if (typeof enabled !== 'boolean') {
      throw new Error('Desktop notifications must be enabled or disabled with a boolean.')
    }
    this.repository.set(
      SETTING_KEYS.desktopNotifications,
      enabled ? 'true' : 'false'
    )
    return this.getSettings()
  }

  getAutoCheckUpdates(): boolean {
    return this.repository.get(SETTING_KEYS.autoCheckUpdates) !== 'false'
  }

  setAutoCheckUpdates(enabled: boolean): Settings {
    if (typeof enabled !== 'boolean') {
      throw new Error('Automatic update checks must be enabled or disabled with a boolean.')
    }
    this.repository.set(
      SETTING_KEYS.autoCheckUpdates,
      enabled ? 'true' : 'false'
    )
    return this.getSettings()
  }

  getOnboardingCompletedVersion(): number {
    const raw = this.repository.get(SETTING_KEYS.onboardingCompletedVersion)
    if (!raw) return 0
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }

  setOnboardingCompletedVersion(version: number): void {
    if (!Number.isInteger(version) || version < 0) {
      throw new Error('Onboarding version must be a non-negative integer.')
    }
    if (version === 0) {
      this.repository.delete(SETTING_KEYS.onboardingCompletedVersion)
      return
    }
    this.repository.set(SETTING_KEYS.onboardingCompletedVersion, String(version))
  }

  resetOnboarding(): void {
    this.repository.delete(SETTING_KEYS.onboardingCompletedVersion)
  }

  getDefaultProjectsDir(): string {
    return this.repository.get(SETTING_KEYS.defaultProjectsDir) ?? ''
  }

  setDefaultProjectsDir(dir: string): void {
    const cleaned = dir.trim()
    if (!cleaned) {
      this.repository.delete(SETTING_KEYS.defaultProjectsDir)
      return
    }
    validateLauncherPath(cleaned)
    this.repository.set(SETTING_KEYS.defaultProjectsDir, cleaned)
  }

  getRobloxOpenCloudCreatorType(): RobloxCreatorType {
    return this.repository.get(SETTING_KEYS.robloxOpenCloudCreatorType) === 'group'
      ? 'group'
      : 'user'
  }

  setRobloxOpenCloudCreatorType(type: RobloxCreatorType): void {
    if (type !== 'user' && type !== 'group') {
      throw new Error('Roblox creator type must be "user" or "group".')
    }
    this.repository.set(SETTING_KEYS.robloxOpenCloudCreatorType, type)
  }

  getRobloxOpenCloudCreatorId(): string {
    return this.repository.get(SETTING_KEYS.robloxOpenCloudCreatorId) ?? ''
  }

  setRobloxOpenCloudCreatorId(id: string): void {
    const cleaned = id.trim()
    if (!cleaned) {
      this.repository.delete(SETTING_KEYS.robloxOpenCloudCreatorId)
      return
    }
    if (!/^\d+$/.test(cleaned)) {
      throw new Error('Roblox Creator ID (User ID or Group ID) must contain digits only.')
    }
    this.repository.set(SETTING_KEYS.robloxOpenCloudCreatorId, cleaned)
  }

  getRojoPluginSyncedVersion(): string {
    return this.repository.get(SETTING_KEYS.rojoPluginSyncedVersion)?.trim() ?? ''
  }

  setRojoPluginSyncedVersion(version: string): void {
    const cleaned = version.trim()
    if (!cleaned) {
      this.repository.delete(SETTING_KEYS.rojoPluginSyncedVersion)
      return
    }
    this.repository.set(SETTING_KEYS.rojoPluginSyncedVersion, cleaned.slice(0, 64))
  }

  getGitHubOAuthClientId(): string {
    return this.repository.get(SETTING_KEYS.githubOAuthClientId)?.trim() ?? ''
  }

  setGitHubOAuthClientId(clientId: string): void {
    const cleaned = clientId.trim()
    if (!cleaned) {
      this.repository.delete(SETTING_KEYS.githubOAuthClientId)
      return
    }
    if (cleaned.length > 128 || /[\s\0]/.test(cleaned)) {
      throw new Error('Invalid GitHub OAuth App Client ID.')
    }
    this.repository.set(SETTING_KEYS.githubOAuthClientId, cleaned)
  }

  getDirectApiConfig(): {
    provider: DirectApiProviderId
    baseUrl: string
    customModel: string
  } {
    const rawProvider = this.repository.get(SETTING_KEYS.directApiProvider)?.trim()
    const provider: DirectApiProviderId =
      rawProvider && (DIRECT_API_PROVIDERS as readonly string[]).includes(rawProvider)
        ? (rawProvider as DirectApiProviderId)
        : 'deepseek'
    return {
      provider,
      baseUrl: this.repository.get(SETTING_KEYS.directApiBaseUrl)?.trim() ?? '',
      customModel: this.repository.get(SETTING_KEYS.directApiCustomModel)?.trim() ?? ''
    }
  }

  setDirectApiConfig(patch: {
    provider?: DirectApiProviderId
    baseUrl?: string
    customModel?: string
  }): void {
    if (patch.provider !== undefined) {
      if (!(DIRECT_API_PROVIDERS as readonly string[]).includes(patch.provider)) {
        throw new Error('Unknown direct API provider.')
      }
      this.repository.set(SETTING_KEYS.directApiProvider, patch.provider)
    }
    if (patch.baseUrl !== undefined) {
      const cleaned = patch.baseUrl.trim()
      if (!cleaned) {
        this.repository.delete(SETTING_KEYS.directApiBaseUrl)
      } else {
        if (!/^https?:\/\//i.test(cleaned) || cleaned.length > 512) {
          throw new Error('Base URL must start with http:// or https://.')
        }
        this.repository.set(SETTING_KEYS.directApiBaseUrl, cleaned.replace(/\/+$/, ''))
      }
    }
    if (patch.customModel !== undefined) {
      const cleaned = patch.customModel.trim()
      if (!cleaned) {
        this.repository.delete(SETTING_KEYS.directApiCustomModel)
      } else {
        if (cleaned.length > 160 || /[\r\n\0]/.test(cleaned)) {
          throw new Error('Invalid model name.')
        }
        this.repository.set(SETTING_KEYS.directApiCustomModel, cleaned)
      }
    }
  }

  getDefaultPermissionMode(): ChatPermissionMode {
    const raw = this.repository.get(SETTING_KEYS.defaultPermissionMode)
    return isChatPermissionMode(raw) ? raw : 'ask'
  }

  setDefaultPermissionMode(mode: ChatPermissionMode): Settings {
    if (!isChatPermissionMode(mode)) {
      throw new Error('Invalid chat permission mode.')
    }
    this.repository.set(SETTING_KEYS.defaultPermissionMode, mode)
    return this.getSettings()
  }

  getUiDensity(): UiDensity {
    const raw = this.repository.get(SETTING_KEYS.uiDensity)
    return isUiDensity(raw) ? raw : 'comfortable'
  }

  getEditorFontSize(): number {
    const raw = this.repository.get(SETTING_KEYS.editorFontSize)
    if (!raw) return 13
    const parsed = Number.parseInt(raw, 10)
    if (!Number.isInteger(parsed) || parsed < 11 || parsed > 20) return 13
    return parsed
  }

  getStartupView(): StartupView {
    const raw = this.repository.get(SETTING_KEYS.startupView)
    return isStartupView(raw) ? raw : 'projects'
  }

  getThemeMode(): ThemePreference {
    const raw = this.repository.get(SETTING_KEYS.themeMode)
    return isThemePreference(raw) ? raw : DEFAULT_THEME_PREFERENCE
  }

  setAppPreferences(update: AppPreferencesUpdate): Settings {
    if (!update || typeof update !== 'object') {
      throw new Error('App preferences update must be an object.')
    }
    if (update.defaultPermissionMode !== undefined) {
      if (!isChatPermissionMode(update.defaultPermissionMode)) {
        throw new Error('Invalid default chat permission mode.')
      }
      this.repository.set(SETTING_KEYS.defaultPermissionMode, update.defaultPermissionMode)
    }
    if (update.uiDensity !== undefined) {
      if (!isUiDensity(update.uiDensity)) {
        throw new Error('Invalid interface density.')
      }
      this.repository.set(SETTING_KEYS.uiDensity, update.uiDensity)
    }
    if (update.editorFontSize !== undefined) {
      if (
        !Number.isInteger(update.editorFontSize) ||
        update.editorFontSize < 11 ||
        update.editorFontSize > 20
      ) {
        throw new Error('Editor font size must be an integer between 11 and 20.')
      }
      this.repository.set(SETTING_KEYS.editorFontSize, String(update.editorFontSize))
    }
    if (update.startupView !== undefined) {
      if (!isStartupView(update.startupView)) {
        throw new Error('Invalid startup view.')
      }
      this.repository.set(SETTING_KEYS.startupView, update.startupView)
    }
    if (update.themeMode !== undefined) {
      if (!isThemePreference(update.themeMode)) {
        throw new Error('Invalid theme mode.')
      }
      this.repository.set(SETTING_KEYS.themeMode, update.themeMode)
    }
    return this.getSettings()
  }

  getCustomAgents(): CustomAgentConfig[] {
    const raw = this.repository.get(SETTING_KEYS.customAgents)
    if (!raw) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const result: CustomAgentConfig[] = []
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        if (
          typeof rec.id !== 'string' ||
          !rec.id.startsWith('custom:') ||
          !isAgentId(rec.id) ||
          typeof rec.name !== 'string' ||
          !rec.name.trim() ||
          typeof rec.commandPath !== 'string' ||
          !rec.commandPath.trim()
        ) {
          continue
        }
        const args = Array.isArray(rec.args)
          ? rec.args.filter((entry): entry is string => typeof entry === 'string')
          : []
        result.push({
          id: rec.id,
          name: rec.name.trim(),
          description:
            typeof rec.description === 'string' && rec.description.trim()
              ? rec.description.trim()
              : undefined,
          commandPath: rec.commandPath.trim(),
          args
        })
      }
      return result
    } catch {
      return []
    }
  }

  addCustomAgent(input: AddCustomAgentInput): CustomAgentConfig {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) {
      throw new Error('Agent name is required.')
    }
    if (name.length > 64) {
      throw new Error('Agent name must be 64 characters or fewer.')
    }
    const commandPath =
      typeof input.commandPath === 'string' ? input.commandPath.trim() : ''
    if (!commandPath) {
      throw new Error('Launcher path is required.')
    }
    validateLauncherPath(commandPath)

    const args = Array.isArray(input.args)
      ? input.args
          .map((arg) => (typeof arg === 'string' ? arg.trim() : ''))
          .filter((arg) => arg.length > 0 && !arg.includes('\0'))
          .slice(0, 16)
      : []

    const existing = this.getCustomAgents()
    const baseSlug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'agent'
    let id = `custom:${baseSlug}`
    let counter = 2
    while (existing.some((agent) => agent.id === id)) {
      id = `custom:${baseSlug}-${counter}`
      counter += 1
    }

    const description =
      typeof input.description === 'string' && input.description.trim()
        ? input.description.trim().slice(0, 160)
        : undefined
    const entry: CustomAgentConfig = {
      id,
      name,
      ...(description ? { description } : {}),
      commandPath,
      args
    }
    this.repository.set(
      SETTING_KEYS.customAgents,
      JSON.stringify([...existing, entry])
    )
    return entry
  }

  removeCustomAgent(agentId: AgentId): void {
    const existing = this.getCustomAgents()
    const next = existing.filter((agent) => agent.id !== agentId)
    if (next.length === existing.length) {
      return
    }
    this.repository.set(SETTING_KEYS.customAgents, JSON.stringify(next))
    this.repository.delete(overrideKey(agentId))
    this.repository.delete(`${SETTING_KEYS.defaultModelPrefix}${agentId}`)
    this.repository.delete(`${SETTING_KEYS.defaultEffortPrefix}${agentId}`)
    this.repository.delete(`${SETTING_KEYS.defaultPermissionPrefix}${agentId}`)
    for (const feature of AGENT_FEATURES) {
      const cfg = this.getFeatureAgent(feature)
      if (cfg.agentId === agentId) {
        this.repository.delete(`${SETTING_KEYS.featureAgentPrefix}${feature}`)
      }
    }
    if (this.getActiveAgentId() === agentId) {
      this.repository.set(SETTING_KEYS.activeAgentId, AGENT_IDS.deepseekHarness)
    }
  }

  getDefaultModelForAgent(agentId: AgentId): string {
    if (!isAgentId(agentId)) return ''
    return (
      this.repository.get(`${SETTING_KEYS.defaultModelPrefix}${agentId}`)?.trim() ??
      ''
    )
  }

  setDefaultModelForAgent(agentId: AgentId, modelId: string | null): Settings {
    if (!isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    const key = `${SETTING_KEYS.defaultModelPrefix}${agentId}`
    const cleaned = typeof modelId === 'string' ? modelId.trim() : ''
    if (!cleaned) {
      this.repository.delete(key)
    } else {
      if (cleaned.length > 256 || cleaned.includes('\0')) {
        throw new Error('Invalid model id.')
      }
      this.repository.set(key, cleaned)
    }
    return this.getSettings()
  }

  getDefaultEffortForAgent(agentId: AgentId): string {
    if (!isAgentId(agentId)) return ''
    return (
      this.repository.get(`${SETTING_KEYS.defaultEffortPrefix}${agentId}`)?.trim() ??
      ''
    )
  }

  setDefaultEffortForAgent(agentId: AgentId, effort: string | null): Settings {
    if (!isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    const key = `${SETTING_KEYS.defaultEffortPrefix}${agentId}`
    const cleaned = typeof effort === 'string' ? effort.trim() : ''
    if (!cleaned) {
      this.repository.delete(key)
    } else {
      if (cleaned.length > 64 || cleaned.includes('\0')) {
        throw new Error('Invalid effort value.')
      }
      this.repository.set(key, cleaned)
    }
    return this.getSettings()
  }

  getDefaultPermissionForAgent(agentId: AgentId): ChatPermissionMode | null {
    if (!isAgentId(agentId)) return null
    const raw = this.repository.get(`${SETTING_KEYS.defaultPermissionPrefix}${agentId}`)
    return isChatPermissionMode(raw) ? raw : null
  }

  setDefaultPermissionForAgent(
    agentId: AgentId,
    mode: ChatPermissionMode | null
  ): Settings {
    if (!isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    const key = `${SETTING_KEYS.defaultPermissionPrefix}${agentId}`
    if (mode === null) {
      this.repository.delete(key)
    } else if (!isChatPermissionMode(mode)) {
      throw new Error('Invalid chat permission mode.')
    } else {
      this.repository.set(key, mode)
    }
    return this.getSettings()
  }

  resolvePermissionModeForAgent(agentId: AgentId): ChatPermissionMode {
    return this.getDefaultPermissionForAgent(agentId) ?? this.getDefaultPermissionMode()
  }

  getFeatureAgent(feature: AgentFeature): FeatureAgentConfig {
    if (!isAgentFeature(feature)) {
      throw new Error('Unknown feature id.')
    }
    const raw = this.repository.get(`${SETTING_KEYS.featureAgentPrefix}${feature}`)
    if (!raw) return { agentId: null, modelId: null, effort: null }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const agentId =
        typeof parsed.agentId === 'string' && isAgentId(parsed.agentId)
          ? parsed.agentId
          : null
      const modelId =
        typeof parsed.modelId === 'string' && parsed.modelId.trim()
          ? parsed.modelId.trim()
          : null
      const effort =
        typeof parsed.effort === 'string' && parsed.effort.trim()
          ? parsed.effort.trim()
          : null
      return { agentId, modelId, effort }
    } catch {
      return { agentId: null, modelId: null, effort: null }
    }
  }

  setFeatureAgent(feature: AgentFeature, config: FeatureAgentConfig): Settings {
    if (!isAgentFeature(feature)) {
      throw new Error('Unknown feature id.')
    }
    const agentId =
      typeof config.agentId === 'string' && config.agentId.trim()
        ? config.agentId.trim()
        : null
    if (agentId && !isAgentId(agentId)) {
      throw new Error('Unknown agent id.')
    }
    const modelId =
      typeof config.modelId === 'string' && config.modelId.trim()
        ? config.modelId.trim()
        : null
    if (modelId && (modelId.length > 256 || modelId.includes('\0'))) {
      throw new Error('Invalid model id.')
    }
    const effort =
      typeof config.effort === 'string' && config.effort.trim()
        ? config.effort.trim()
        : null
    if (effort && (effort.length > 64 || effort.includes('\0'))) {
      throw new Error('Invalid effort value.')
    }
    const key = `${SETTING_KEYS.featureAgentPrefix}${feature}`
    if (!agentId && !modelId && !effort) {
      this.repository.delete(key)
    } else {
      this.repository.set(key, JSON.stringify({ agentId, modelId, effort }))
    }
    return this.getSettings()
  }

  resolveAgentSelection(
    feature: AgentFeature,
    override?: {
      agentId?: AgentId | null
      modelId?: string | null
      effort?: string | null
    }
  ): { agentId: AgentId; modelId: string | null; effort: string | null } {
    const featureCfg = this.getFeatureAgent(feature)
    const explicitAgent =
      override?.agentId && isAgentId(override.agentId) ? override.agentId : null
    const agentId = explicitAgent ?? featureCfg.agentId ?? this.getActiveAgentId()

    let modelId: string | null = null
    if (override?.modelId !== undefined && override.modelId !== null) {
      const trimmed = override.modelId.trim()
      modelId = trimmed || null
    } else if (
      featureCfg.modelId &&
      (!explicitAgent || explicitAgent === featureCfg.agentId)
    ) {
      modelId = featureCfg.modelId
    } else {
      const defaultModel = this.getDefaultModelForAgent(agentId)
      modelId = defaultModel || null
    }

    let effort: string | null = null
    if (override?.effort !== undefined && override.effort !== null) {
      const trimmed = override.effort.trim()
      effort = trimmed || null
    } else if (
      featureCfg.effort &&
      (!explicitAgent || explicitAgent === featureCfg.agentId)
    ) {
      effort = featureCfg.effort
    } else {
      const defaultEffort = this.getDefaultEffortForAgent(agentId)
      effort = defaultEffort || null
    }
    return { agentId, modelId, effort }
  }

  getRoblueMcpEnabled(): boolean {
    return this.repository.get(SETTING_KEYS.roblueMcpEnabled) === 'true'
  }

  setRoblueMcpEnabled(enabled: boolean): boolean {
    this.repository.set(SETTING_KEYS.roblueMcpEnabled, enabled ? 'true' : 'false')
    return enabled
  }
}
