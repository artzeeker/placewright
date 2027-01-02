import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_IDS } from '@shared/contracts'
import {
  AgentInstallerService,
  INSTALLABLE_AGENTS
} from '../../src/main/agents/agentInstallerService'
import type { AgentService } from '../../src/main/agents/agentService'
import { Logger } from '../../src/main/logging/logger'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import type { SettingsService } from '../../src/main/settings/settingsService'

describe('AgentInstallerService', () => {
  let tempRoot: string
  let fakeBin: string
  let supervisor: ProcessSupervisor
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-agent-inst-'))
    fakeBin = path.join(tempRoot, 'bin')
    mkdirSync(fakeBin, { recursive: true })
    supervisor = new ProcessSupervisor()
    logger = new Logger(path.join(tempRoot, 'test.log'))
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function makeService(env: NodeJS.ProcessEnv = { PATH: '' }): AgentInstallerService {
    const agentService = {
      detectAll: vi.fn(async () => [
        {
          id: AGENT_IDS.omp,
          name: 'omp',
          status: 'ready' as const,
          source: 'path' as const,
          commandPath: 'C:\\bin\\omp.cmd',
          version: '1.0.0',
          message: null,
          checkedAt: '2026-01-01T00:00:00.000Z'
        }
      ])
    } as unknown as AgentService
    const settingsService = {
      getSettings: () => ({
        activeAgentId: AGENT_IDS.omp,
        agentOverridePaths: {}
      })
    } as unknown as SettingsService
    return new AgentInstallerService({
      agentService,
      settingsService,
      supervisor,
      logger,
      env,
      platform: 'win32'
    })
  }

  it('lists installable agents and reflects detected readiness', async () => {
    const service = makeService()
    const list = await service.listInstallable()
    expect(list.length).toBe(INSTALLABLE_AGENTS.length)
    expect(list.find((a) => a.id === AGENT_IDS.antigravity)).toMatchObject({
      method: 'winget',
      packageName: 'Google.AntigravityCLI',
      installed: false,
      ready: false,
      requiresNode: false
    })
    expect(list.find((a) => a.id === AGENT_IDS.omp)).toMatchObject({
      method: 'npm',
      installed: true,
      ready: true,
      requiresNode: true
    })
    expect(list.find((a) => a.id === AGENT_IDS.grok)).toMatchObject({
      method: 'winget',
      packageName: 'xAI.GrokBuild',
      installed: false,
      ready: false,
      requiresNode: false
    })
    expect(list.find((a) => a.id === AGENT_IDS.opencode)).toBeUndefined()
    expect(list.find((a) => a.id === AGENT_IDS.piAcp)).toBeUndefined()
    expect(list.find((a) => a.id === AGENT_IDS.gemini)).toBeUndefined()
  })

  it('builds npm install -g and winget install commands cleanly', () => {
    writeFileSync(path.join(fakeBin, 'npm.cmd'), '@echo off\r\n')
    writeFileSync(path.join(fakeBin, 'winget.cmd'), '@echo off\r\n')
    const service = makeService({ PATH: fakeBin })

    const ompSpec = INSTALLABLE_AGENTS.find((a) => a.id === AGENT_IDS.omp)!
    const ompCmd = service.buildInstallCommand(ompSpec)
    expect(ompCmd?.args).toEqual(['install', '-g', '@oh-my-pi/pi-coding-agent'])

    const claudeSpec = INSTALLABLE_AGENTS.find((a) => a.id === AGENT_IDS.claudeAcp)!
    const claudeCmd = service.buildInstallCommand(claudeSpec)
    expect(claudeCmd?.args).toEqual([
      'install',
      '-g',
      '@zed-industries/claude-code-acp'
    ])

    const agySpec = INSTALLABLE_AGENTS.find((a) => a.id === AGENT_IDS.antigravity)!
    const agyCmd = service.buildInstallCommand(agySpec)
    expect(agyCmd?.args).toContain('Google.AntigravityCLI')
    expect(agyCmd?.args).toContain('winget')

    const grokSpec = INSTALLABLE_AGENTS.find((a) => a.id === AGENT_IDS.grok)!
    const grokCmd = service.buildInstallCommand(grokSpec)
    expect(grokCmd?.args).toContain('xAI.GrokBuild')
    expect(grokCmd?.args).toContain('winget')
  })

  it('returns a clear error when npm and winget are both missing', async () => {
    // Use an isolated ProgramFiles/APPDATA so real system Node.js is not picked up.
    const service = makeService({
      PATH: '',
      ProgramFiles: path.join(tempRoot, 'no-pf'),
      APPDATA: path.join(tempRoot, 'no-appdata')
    })
    const res = await service.installAgent(AGENT_IDS.omp)
    expect(res.ok).toBe(false)
    expect(res.message).toMatch(/Node\.js.*winget is unavailable/i)
  })
})
