import { describe, expect, it } from 'vitest'
import { AGENT_IDS, type AgentDetection } from '@shared/contracts'
import {
  AGENT_PROVIDERS,
  AgentService,
  pickAutoAuthenticateMethod,
  type AgentDetectorLike
} from '../../src/main/agents/agentService'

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
})
