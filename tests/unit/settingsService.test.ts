import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS, isAgentId } from '@shared/contracts'
import { AppDatabase } from '../../src/main/database/database'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { SettingsService, SETTING_KEYS } from '../../src/main/settings/settingsService'

describe('SettingsService', () => {
  let tempRoot: string
  let database: AppDatabase
  let repository: SettingsRepository
  let service: SettingsService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-settings-test-'))
    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    repository = new SettingsRepository(database.connection)
    service = new SettingsService(repository)
  })

  afterEach(() => {
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('returns defaults for a new database', () => {
    expect(service.getSettings()).toMatchObject({
      activeAgentId: AGENT_IDS.deepseekHarness,
      agentOverridePaths: {
        [AGENT_IDS.deepseekHarness]: '',
        [AGENT_IDS.omp]: ''
      },
      activeProjectId: '',
      desktopNotifications: true,
      autoCheckUpdates: true,
      defaultPermissionMode: 'ask',
      uiDensity: 'comfortable',
      editorFontSize: 13,
      startupView: 'projects',
      themeMode: 'dark',
      customAgents: []
    })
  })

  it('stores and clears per-agent launcher overrides', () => {
    const dsh = service.setAgentOverridePath(
      AGENT_IDS.deepseekHarness,
      '  C:\\tools\\dsh.cmd  '
    )
    expect(dsh.agentOverridePaths[AGENT_IDS.deepseekHarness]).toBe('C:\\tools\\dsh.cmd')
    expect(service.getAgentOverridePath(AGENT_IDS.deepseekHarness)).toBe('C:\\tools\\dsh.cmd')

    const omp = service.setAgentOverridePath(AGENT_IDS.omp, 'C:\\tools\\omp.exe')
    expect(omp.agentOverridePaths[AGENT_IDS.omp]).toBe('C:\\tools\\omp.exe')
    expect(omp.agentOverridePaths[AGENT_IDS.deepseekHarness]).toBe('C:\\tools\\dsh.cmd')

    expect(
      service.setAgentOverridePath(AGENT_IDS.omp, '   ').agentOverridePaths[AGENT_IDS.omp]
    ).toBe('')
    expect(service.getAgentOverridePath(AGENT_IDS.deepseekHarness)).toBe('C:\\tools\\dsh.cmd')
  })

  it('stores and validates the active agent for new chats', () => {
    expect(service.getActiveAgentId()).toBe(AGENT_IDS.deepseekHarness)
    expect(service.setActiveAgentId(AGENT_IDS.omp).activeAgentId).toBe(AGENT_IDS.omp)
    expect(service.getActiveAgentId()).toBe(AGENT_IDS.omp)

    expect(() => service.setActiveAgentId('unknown-agent' as never)).toThrow(/unknown agent/i)
  })

  it('falls back to the legacy DeepSeek Harness override key', () => {
    repository.set(SETTING_KEYS.legacyAgentOverridePath, 'C:\\legacy\\dsh.cmd')

    expect(service.getAgentOverridePath(AGENT_IDS.deepseekHarness)).toBe('C:\\legacy\\dsh.cmd')
    expect(service.getSettings().agentOverridePaths[AGENT_IDS.deepseekHarness]).toBe(
      'C:\\legacy\\dsh.cmd'
    )

    service.setAgentOverridePath(AGENT_IDS.deepseekHarness, 'C:\\new\\dsh.cmd')
    expect(repository.get(SETTING_KEYS.legacyAgentOverridePath)).toBeUndefined()

    repository.set(SETTING_KEYS.legacyAgentOverridePath, 'C:\\legacy\\dsh.cmd')
    service.setAgentOverridePath(AGENT_IDS.deepseekHarness, '')
    expect(service.getAgentOverridePath(AGENT_IDS.deepseekHarness)).toBe('')
    expect(repository.get(SETTING_KEYS.legacyAgentOverridePath)).toBeUndefined()
  })

  it('stores and clears the active project id', () => {
    expect(service.setActiveProjectId('project-1').activeProjectId).toBe('project-1')
    expect(service.getSettings().activeProjectId).toBe('project-1')
    expect(service.setActiveProjectId('').activeProjectId).toBe('')
  })

  it('defaults desktop notifications to true and persists disabling them', () => {
    expect(service.getSettings().desktopNotifications).toBe(true)

    const disabled = service.setDesktopNotifications(false)
    expect(disabled.desktopNotifications).toBe(false)
    expect(service.getSettings().desktopNotifications).toBe(false)

    const reloaded = new SettingsService(
      new SettingsRepository(database.connection)
    )
    expect(reloaded.getSettings().desktopNotifications).toBe(false)

    expect(service.setDesktopNotifications(true).desktopNotifications).toBe(true)
    expect(() => service.setDesktopNotifications('yes' as never)).toThrow(
      /boolean/i
    )
  })

  it('defaults auto-check updates to true and persists toggling it', () => {
    expect(service.getAutoCheckUpdates()).toBe(true)
    expect(service.getSettings().autoCheckUpdates).toBe(true)

    const disabled = service.setAutoCheckUpdates(false)
    expect(disabled.autoCheckUpdates).toBe(false)
    expect(service.getAutoCheckUpdates()).toBe(false)

    const reloaded = new SettingsService(
      new SettingsRepository(database.connection)
    )
    expect(reloaded.getSettings().autoCheckUpdates).toBe(false)
    expect(reloaded.getAutoCheckUpdates()).toBe(false)

    expect(service.setAutoCheckUpdates(true).autoCheckUpdates).toBe(true)
    expect(() => service.setAutoCheckUpdates('yes' as never)).toThrow(
      /boolean/i
    )
  })

  it('persists settings in SQLite', () => {
    service.setAgentOverridePath(AGENT_IDS.deepseekHarness, 'C:\\custom\\dsh.cmd')
    service.setAgentOverridePath(AGENT_IDS.omp, 'C:\\custom\\omp.exe')
    service.setActiveAgentId(AGENT_IDS.omp)
    service.setActiveProjectId('abc')

    const second = new SettingsService(new SettingsRepository(database.connection))
    expect(second.getSettings()).toMatchObject({
      activeAgentId: AGENT_IDS.omp,
      agentOverridePaths: {
        [AGENT_IDS.deepseekHarness]: 'C:\\custom\\dsh.cmd',
        [AGENT_IDS.omp]: 'C:\\custom\\omp.exe'
      },
      activeProjectId: 'abc',
      desktopNotifications: true,
      autoCheckUpdates: true
    })
  })

  it('persists app preferences and custom ACP agents', () => {
    const updated = service.setAppPreferences({
      defaultPermissionMode: 'full-auto',
      uiDensity: 'compact',
      editorFontSize: 15,
      startupView: 'chat'
    })
    expect(updated).toMatchObject({
      defaultPermissionMode: 'full-auto',
      uiDensity: 'compact',
      editorFontSize: 15,
      startupView: 'chat'
    })
    expect(service.setAppPreferences({ startupView: 'workspace' }).startupView).toBe('workspace')
    const reloadedStartup = new SettingsService(new SettingsRepository(database.connection))
    expect(reloadedStartup.getSettings().startupView).toBe('workspace')
    expect(service.setAppPreferences({ themeMode: 'light' }).themeMode).toBe('light')
    expect(
      new SettingsService(new SettingsRepository(database.connection)).getSettings().themeMode
    ).toBe('light')
    expect(service.setAppPreferences({ themeMode: 'system' }).themeMode).toBe('system')
    expect(
      new SettingsService(new SettingsRepository(database.connection)).getSettings().themeMode
    ).toBe('system')
    expect(service.setAppPreferences({ themeMode: 'dark' }).themeMode).toBe('dark')
    expect(() =>
      service.setAppPreferences({ themeMode: 'sepia' as never })
    ).toThrow(/invalid theme mode/i)
    expect(() =>
      service.setAppPreferences({ editorFontSize: 9 })
    ).toThrow(/between 11 and 20/i)

    const launcher =
      process.platform === 'win32' ? 'C:\\tools\\my-acp.exe' : '/usr/local/bin/my-acp'
    const added = service.addCustomAgent({
      name: 'My ACP Agent',
      commandPath: launcher,
      args: ['--acp']
    })
    expect(added.id).toBe('custom:my-acp-agent')
    expect(service.getCustomAgents()).toEqual([added])

    service.setActiveAgentId(added.id)
    expect(service.getActiveAgentId()).toBe(added.id)

    service.removeCustomAgent(added.id)
    expect(service.getCustomAgents()).toEqual([])
    expect(service.getActiveAgentId()).toBe(AGENT_IDS.deepseekHarness)
  })

  it('rejects invalid, UNC, relative, and oversized launcher paths', () => {
    const invalidPaths = [
      'bad\0path',
      'C:\\tools\\a\0b',
      '\\\\server\\share\\dsh.cmd',
      '//server/share/dsh.cmd',
      'tools/dsh.cmd',
      'dsh.cmd',
      'x'.repeat(4097)
    ]

    for (const invalid of invalidPaths) {
      expect(() =>
        service.setAgentOverridePath(AGENT_IDS.deepseekHarness, invalid)
      ).toThrow()
    }
    expect(service.getAgentOverridePath(AGENT_IDS.deepseekHarness)).toBe('')

    const valid =
      process.platform === 'win32' ? 'C:\\tools\\dsh.cmd' : '/usr/local/bin/dsh'
    expect(
      service.setAgentOverridePath(AGENT_IDS.deepseekHarness, `  ${valid}  `)
        .agentOverridePaths[AGENT_IDS.deepseekHarness]
    ).toBe(valid)
  })

  it('persists onboarding completion version, reset, and default projects directory', () => {
    expect(service.getOnboardingCompletedVersion()).toBe(0)
    service.setOnboardingCompletedVersion(1)
    expect(service.getOnboardingCompletedVersion()).toBe(1)

    const defaultDir =
      process.platform === 'win32' ? 'C:\\Projects\\Roblue' : '/tmp/projects'
    service.setDefaultProjectsDir(`  ${defaultDir}  `)
    expect(service.getDefaultProjectsDir()).toBe(defaultDir)

    const reloaded = new SettingsService(new SettingsRepository(database.connection))
    expect(reloaded.getOnboardingCompletedVersion()).toBe(1)
    expect(reloaded.getDefaultProjectsDir()).toBe(defaultDir)

    service.resetOnboarding()
    expect(service.getOnboardingCompletedVersion()).toBe(0)
    expect(() => service.setOnboardingCompletedVersion(-1)).toThrow()
    expect(() => service.setDefaultProjectsDir('relative/path')).toThrow()
  })

  it('persists per-agent default models, per-feature agents, resolution precedence, and custom cleanup', () => {
    service.setActiveAgentId(AGENT_IDS.deepseekHarness)
    service.setDefaultModelForAgent(AGENT_IDS.deepseekHarness, 'dsh-default-model')
    service.setDefaultModelForAgent(AGENT_IDS.omp, 'omp-default-model')

    expect(service.getDefaultModelForAgent(AGENT_IDS.deepseekHarness)).toBe('dsh-default-model')
    expect(service.resolveAgentSelection('chat')).toEqual({
      agentId: AGENT_IDS.deepseekHarness,
      modelId: 'dsh-default-model',
      effort: null
    })

    // Feature override beats global default
    service.setFeatureAgent('assets', { agentId: AGENT_IDS.omp, modelId: null })
    expect(service.resolveAgentSelection('assets')).toEqual({
      agentId: AGENT_IDS.omp,
      modelId: 'omp-default-model',
      effort: null
    })

    // Explicit override beats feature override
    expect(
      service.resolveAgentSelection('assets', {
        agentId: AGENT_IDS.deepseekHarness,
        modelId: 'explicit-model'
      })
    ).toEqual({
      agentId: AGENT_IDS.deepseekHarness,
      modelId: 'explicit-model',
      effort: null
    })

    // Per-agent effort defaults, feature effort overrides, and permission overrides
    service.setAppPreferences({ defaultPermissionMode: 'ask' })
    service.setDefaultEffortForAgent(AGENT_IDS.deepseekHarness, 'high')
    service.setDefaultEffortForAgent(AGENT_IDS.omp, 'max')
    service.setDefaultPermissionForAgent(AGENT_IDS.omp, 'full-auto')
    expect(service.getDefaultEffortForAgent(AGENT_IDS.deepseekHarness)).toBe('high')
    expect(service.resolvePermissionModeForAgent(AGENT_IDS.deepseekHarness)).toBe('ask')
    expect(service.resolvePermissionModeForAgent(AGENT_IDS.omp)).toBe('full-auto')
    expect(service.resolveAgentSelection('chat')).toEqual({
      agentId: AGENT_IDS.deepseekHarness,
      modelId: 'dsh-default-model',
      effort: 'high'
    })
    service.setFeatureAgent('chat', { agentId: AGENT_IDS.omp, modelId: null, effort: 'low' })
    expect(service.resolveAgentSelection('chat')).toEqual({
      agentId: AGENT_IDS.omp,
      modelId: 'omp-default-model',
      effort: 'low'
    })
    expect(
      service.resolveAgentSelection('chat', { effort: 'off' })
    ).toEqual({
      agentId: AGENT_IDS.omp,
      modelId: 'omp-default-model',
      effort: 'off'
    })
    service.setDefaultPermissionForAgent(AGENT_IDS.omp, null)
    expect(service.resolvePermissionModeForAgent(AGENT_IDS.omp)).toBe('ask')

    // Removing a custom agent clears its default model, effort, permission, & feature references
    const launcher =
      process.platform === 'win32' ? 'C:\\tools\\temp-acp.exe' : '/usr/local/bin/temp-acp'
    const custom = service.addCustomAgent({
      name: 'Temp ACP',
      commandPath: launcher,
      args: ['--acp']
    })
    service.setDefaultModelForAgent(custom.id, 'custom-model-1')
    service.setDefaultEffortForAgent(custom.id, 'max')
    service.setDefaultPermissionForAgent(custom.id, 'full-auto')
    service.setFeatureAgent('git', { agentId: custom.id, modelId: 'custom-model-1', effort: 'max' })

    service.removeCustomAgent(custom.id)
    expect(service.getDefaultModelForAgent(custom.id)).toBe('')
    expect(service.getDefaultEffortForAgent(custom.id)).toBe('')
    expect(service.getDefaultPermissionForAgent(custom.id)).toBeNull()
    expect(service.getFeatureAgent('git')).toEqual({
      agentId: null,
      modelId: null,
      effort: null
    })
  })

  it('rejects legacy builtin:direct-api agent IDs and falls back to DeepSeek Harness', () => {
    expect(isAgentId('builtin:direct-api')).toBe(false)
    expect(isAgentId('custom:my-agent')).toBe(true)
    expect(isAgentId('discovered:foo-acp')).toBe(true)

    repository.set(SETTING_KEYS.activeAgentId, 'builtin:direct-api')
    repository.set(
      `${SETTING_KEYS.featureAgentPrefix}chat`,
      JSON.stringify({ agentId: 'builtin:direct-api', modelId: 'gpt-4', effort: 'high' })
    )
    expect(service.getActiveAgentId()).toBe(AGENT_IDS.deepseekHarness)
    expect(service.getSettings().activeAgentId).toBe(AGENT_IDS.deepseekHarness)
    expect(service.getFeatureAgent('chat')).toEqual({
      agentId: null,
      modelId: 'gpt-4',
      effort: 'high'
    })
  })
})
