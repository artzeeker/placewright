import path from 'node:path'
import {
  AGENT_IDS,
  isAgentId,
  type AgentId,
  type Settings
} from '@shared/contracts'
import type { SettingsRepository } from '../database/settingsRepository'

export const SETTING_KEYS = {
  legacyAgentOverridePath: 'agent.overridePath',
  overridePrefix: 'agent.overridePath.',
  activeAgentId: 'agent.activeId',
  activeProjectId: 'ui.activeProjectId',
  desktopNotifications: 'ui.desktopNotifications',
  autoCheckUpdates: 'app.autoCheckUpdates',
  onboardingCompletedVersion: 'onboarding.completedVersion',
  defaultProjectsDir: 'onboarding.defaultProjectsDir'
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
    const overridePaths = {} as Record<AgentId, string>
    for (const agentId of Object.values(AGENT_IDS)) {
      overridePaths[agentId] = this.getAgentOverridePath(agentId)
    }

    const storedActive = this.repository.get(SETTING_KEYS.activeAgentId)
    return {
      activeAgentId: isAgentId(storedActive) ? storedActive : AGENT_IDS.deepseekHarness,
      agentOverridePaths: overridePaths,
      activeProjectId: this.repository.get(SETTING_KEYS.activeProjectId) ?? '',
      desktopNotifications:
        this.repository.get(SETTING_KEYS.desktopNotifications) !== 'false',
      autoCheckUpdates:
        this.repository.get(SETTING_KEYS.autoCheckUpdates) !== 'false'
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
}
