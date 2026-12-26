import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS } from '@shared/contracts'
import { AppDatabase } from '../../src/main/database/database'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { SettingsService, SETTING_KEYS } from '../../src/main/settings/settingsService'

describe('SettingsService', () => {
  let tempRoot: string
  let database: AppDatabase
  let repository: SettingsRepository
  let service: SettingsService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-settings-test-'))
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
    expect(service.getSettings()).toEqual({
      activeAgentId: AGENT_IDS.deepseekHarness,
      agentOverridePaths: {
        [AGENT_IDS.deepseekHarness]: '',
        [AGENT_IDS.omp]: ''
      },
      activeProjectId: '',
      desktopNotifications: true,
      autoCheckUpdates: true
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
    expect(second.getSettings()).toEqual({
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
      process.platform === 'win32' ? 'C:\\Projects\\Placewright' : '/tmp/projects'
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
})
