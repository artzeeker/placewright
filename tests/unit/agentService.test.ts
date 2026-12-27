import { describe, expect, it } from 'vitest'
import { AGENT_IDS, type AgentDetection } from '@shared/contracts'
import {
  AGENT_PROVIDERS,
  AgentService,
  pickAutoAuthenticateMethod,
  type AgentDetectorLike
} from '../../src/main/agents/agentService'
import { extractModelsFromSessionResponse } from '../../src/main/agents/agentModelsService'

function detection(id: 'deepseek-harness' | 'omp', name: string): AgentDetection {
  return {
    id,
    name,
    status: 'ready',
    source: 'path',
    commandPath: `C:\\tools\\${id}.exe`,
    version: '1.0.0',
    message: null,
    checkedAt: '2026-01-02T03:04:05.000Z'
  }
}

describe('AgentService', () => {
  it('exposes provider launch metadata for DeepSeek Harness and omp', () => {
    expect(AGENT_PROVIDERS[AGENT_IDS.deepseekHarness]).toMatchObject({
      id: AGENT_IDS.deepseekHarness,
      name: 'DeepSeek Harness',
      args: ['--profile', 'acp'],
      authenticateMethodId: null
    })
    expect(AGENT_PROVIDERS[AGENT_IDS.omp]).toMatchObject({
      id: AGENT_IDS.omp,
      name: 'omp',
      args: ['acp'],
      authenticateMethodId: 'agent'
    })
  })

  it('detects all providers with their own override paths', async () => {
    const calls: Array<{ id: string; overridePath: string }> = []
    const detectors: Record<string, AgentDetectorLike> = {
      [AGENT_IDS.deepseekHarness]: {
        detect: async (overridePath) => {
          calls.push({ id: AGENT_IDS.deepseekHarness, overridePath })
          return detection(AGENT_IDS.deepseekHarness, 'DeepSeek Harness')
        }
      },
      [AGENT_IDS.omp]: {
        detect: async (overridePath) => {
          calls.push({ id: AGENT_IDS.omp, overridePath })
          return detection(AGENT_IDS.omp, 'omp')
        }
      }
    }
    const service = new AgentService({ detectors })

    expect(service.listProviders().map((provider) => provider.id)).toEqual([
      AGENT_IDS.deepseekHarness,
      AGENT_IDS.omp
    ])
    expect(service.getProvider(AGENT_IDS.omp).args).toEqual(['acp'])

    const result = await service.detectAll({
      [AGENT_IDS.deepseekHarness]: 'C:\\override\\dsh.cmd',
      [AGENT_IDS.omp]: 'C:\\override\\omp.exe'
    })

    expect(result.map((item) => item.id)).toEqual([
      AGENT_IDS.deepseekHarness,
      AGENT_IDS.omp
    ])
    expect(calls).toEqual([
      { id: AGENT_IDS.deepseekHarness, overridePath: 'C:\\override\\dsh.cmd' },
      { id: AGENT_IDS.omp, overridePath: 'C:\\override\\omp.exe' }
    ])
  })

  it('only auto-authenticates when the provider asks for an offered method', () => {
    expect(
      pickAutoAuthenticateMethod(AGENT_PROVIDERS[AGENT_IDS.omp], [{ id: 'agent' }])
    ).toBe('agent')
    expect(
      pickAutoAuthenticateMethod(AGENT_PROVIDERS[AGENT_IDS.omp], [{ id: 'other' }])
    ).toBeNull()
    expect(pickAutoAuthenticateMethod(AGENT_PROVIDERS[AGENT_IDS.omp], [])).toBeNull()
    expect(
      pickAutoAuthenticateMethod(AGENT_PROVIDERS[AGENT_IDS.deepseekHarness], [
        { id: 'agent' }
      ])
    ).toBeNull()
  })

  it('degrades a throwing provider to an error detection without failing the others', async () => {
    const detectors: Record<string, AgentDetectorLike> = {
      [AGENT_IDS.deepseekHarness]: {
        detect: async () => {
          throw new Error('detector exploded')
        }
      },
      [AGENT_IDS.omp]: {
        detect: async () => detection(AGENT_IDS.omp, 'omp')
      }
    }
    const service = new AgentService({ detectors })

    const result = await service.detectAll({})

    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({
      id: AGENT_IDS.deepseekHarness,
      status: 'error',
      message: expect.stringContaining('detector exploded')
    })
    expect(result[0].checkedAt).toBeTypeOf('string')
    expect(result[1]).toMatchObject({
      id: AGENT_IDS.omp,
      status: 'ready'
    })
  })

  it('auto-detects installed ACP CLIs and dynamic *-acp binaries while skipping broken shims', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'placewright-agent-discover-'))
    try {
      const binDir = path.join(tempDir, 'bin')
      fs.mkdirSync(binDir, { recursive: true })
      const mkScript = (name: string, stdout: string, code = 0) => {
        if (process.platform === 'win32') {
          fs.writeFileSync(
            path.join(binDir, `${name}.cmd`),
            `@echo off\r\necho ${stdout}\r\nexit /b ${code}\r\n`
          )
        } else {
          const p = path.join(binDir, name)
          fs.writeFileSync(p, `#!/bin/sh\necho "${stdout}"\nexit ${code}\n`)
          fs.chmodSync(p, 0o755)
        }
      }
      mkScript('agy', '1.6.4', 0)
      mkScript('grok', 'grok 0.5.0', 0)
      mkScript('opencode', 'opencode 2.0.0', 0)
      mkScript('pi-acp', 'pi-acp 0.3.0', 0)
      mkScript('gemini', 'gemini-cli 1.5.0', 0)
      mkScript('customtool-acp', 'customtool-acp 0.2.0', 0)
      mkScript('claude-acp', 'CLI was not found. Run it in a terminal to install.', 1)

      const service = new AgentService({
        env: {
          PATH: binDir,
          HOME: tempDir,
          USERPROFILE: tempDir,
          APPDATA: path.join(tempDir, 'roaming'),
          LOCALAPPDATA: path.join(tempDir, 'local'),
          SystemRoot: process.env.SystemRoot ?? 'C:\\Windows'
        },
        platform: process.platform
      })

      const detected = await service.detectAll({})
      expect(
        detected.find((a) => a.id === AGENT_IDS.antigravity && a.status === 'ready')
      ).toMatchObject({ acpArgs: ['acp'], version: '1.6.4' })
      expect(
        detected.find((a) => a.id === AGENT_IDS.grok && a.status === 'ready')
      ).toMatchObject({ acpArgs: ['agent', 'stdio'] })
      expect(detected.some((a) => a.id === AGENT_IDS.opencode && a.status === 'ready')).toBe(true)
      expect(detected.some((a) => a.id === AGENT_IDS.piAcp && a.status === 'ready')).toBe(true)
      expect(detected.some((a) => a.id === AGENT_IDS.gemini && a.status === 'ready')).toBe(true)
      expect(
        detected.some((a) => a.id === 'discovered:customtool-acp' && a.discovered === true && a.status === 'ready')
      ).toBe(true)
      expect(detected.some((a) => a.id === AGENT_IDS.claudeAcp)).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('detects omp installed in %APPDATA%\\npm when PATH is empty', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { OmpDetector } = await import('../../src/main/agents/ompDetector')
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'placewright-omp-npm-'))
    try {
      const npmDir = path.join(tempDir, 'roaming', 'npm')
      fs.mkdirSync(npmDir, { recursive: true })
      const ompPath = path.join(npmDir, 'omp.cmd')
      fs.writeFileSync(ompPath, '@echo off\r\necho omp/1.9.0\r\n')

      const detector = new OmpDetector({
        platform: 'win32',
        env: {
          PATH: '',
          USERPROFILE: tempDir,
          APPDATA: path.join(tempDir, 'roaming'),
          LOCALAPPDATA: path.join(tempDir, 'local')
        },
        versionProbe: async () => 'omp/1.9.0'
      })
      const result = await detector.detect('')
      expect(result).toMatchObject({
        id: AGENT_IDS.omp,
        status: 'ready',
        source: 'default',
        commandPath: path.resolve(ompPath),
        version: '1.9.0'
      })
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('extracts grouped dsh, flat omp, and legacy availableModels schemas', () => {
    const dsh = extractModelsFromSessionResponse({
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          currentValue: '["deepseek-official","deepseek-v4-flash"]',
          options: [
            {
              group: 'deepseek-official',
              name: 'DeepSeek API',
              options: [
                {
                  value: '["deepseek-official","deepseek-v4-flash"]',
                  name: 'DeepSeek V4 Flash',
                  description: 'Fast coding model'
                }
              ]
            },
            {
              group: 'opencode',
              name: 'OpenCode',
              options: [
                { value: '["opencode","claude"]', name: 'Claude' }
              ]
            }
          ]
        }
      ]
    })
    expect(dsh.supported).toBe(true)
    expect(dsh.configOptionId).toBe('model')
    expect(dsh.currentModelId).toBe('["deepseek-official","deepseek-v4-flash"]')
    expect(dsh.models).toEqual([
      {
        value: '["deepseek-official","deepseek-v4-flash"]',
        name: 'DeepSeek V4 Flash',
        group: 'DeepSeek API',
        description: 'Fast coding model'
      },
      {
        value: '["opencode","claude"]',
        name: 'Claude',
        group: 'OpenCode',
        description: null
      }
    ])

    const omp = extractModelsFromSessionResponse({
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'opencode-go/model-a',
          options: [
            { value: 'opencode-go/model-a', name: 'Model A' },
            { value: 'opencode-go/model-b', name: 'Model B' }
          ]
        }
      ]
    })
    expect(omp.supported).toBe(true)
    expect(omp.models).toHaveLength(2)
    expect(omp.models[0]).toMatchObject({ value: 'opencode-go/model-a', group: null })

    const legacy = extractModelsFromSessionResponse({
      models: {
        currentModelId: 'legacy-1',
        availableModels: [{ modelId: 'legacy-1', name: 'Legacy One' }]
      }
    })
    expect(legacy.supported).toBe(true)
    expect(legacy.currentModelId).toBe('legacy-1')
    expect(legacy.models[0]).toMatchObject({ value: 'legacy-1', name: 'Legacy One' })
    expect(legacy.effortSupported).toBe(false)

    // Extract thought_level options for both dsh (reasoning_effort) and omp (thinking)
    const dshWithEffort = extractModelsFromSessionResponse({
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: '["deepseek-official","deepseek-v4-pro"]',
          options: [{ value: '["deepseek-official","deepseek-v4-pro"]', name: 'V4 Pro' }]
        },
        {
          id: 'reasoning_effort',
          name: 'Reasoning effort',
          category: 'thought_level',
          currentValue: 'high',
          options: [
            { value: 'off', name: 'Off' },
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High' },
            { value: 'max', name: 'Max' }
          ]
        }
      ]
    })
    expect(dshWithEffort.effortSupported).toBe(true)
    expect(dshWithEffort.effortConfigOptionId).toBe('reasoning_effort')
    expect(dshWithEffort.effortOptionName).toBe('Reasoning effort')
    expect(dshWithEffort.currentEffort).toBe('high')
    expect(dshWithEffort.effortOptions.map((o) => o.value)).toEqual(['off', 'low', 'high', 'max'])

    const ompWithEffort = extractModelsFromSessionResponse({
      configOptions: [
        {
          id: 'thinking',
          name: 'Thinking',
          category: 'thought_level',
          currentValue: 'auto',
          options: [
            { value: 'off', name: 'Off' },
            { value: 'auto', name: 'Auto' },
            { value: 'low', name: 'low' },
            { value: 'high', name: 'high' },
            { value: 'max', name: 'max' }
          ]
        }
      ]
    })
    expect(ompWithEffort.effortSupported).toBe(true)
    expect(ompWithEffort.effortConfigOptionId).toBe('thinking')
    expect(ompWithEffort.effortOptionName).toBe('Thinking')
    expect(ompWithEffort.currentEffort).toBe('auto')
    expect(ompWithEffort.effortOptions.map((o) => o.value)).toEqual([
      'off',
      'auto',
      'low',
      'high',
      'max'
    ])
  })
})
