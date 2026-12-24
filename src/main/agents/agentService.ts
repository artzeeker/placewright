import {
  AGENT_IDS,
  AGENT_PROVIDER_INFO,
  type AgentDetection,
  type AgentId
} from '@shared/contracts'
import { DeepSeekHarnessDetector } from './deepseekHarnessDetector'
import { OmpDetector } from './ompDetector'

export interface AgentProviderDefinition {
  id: AgentId
  name: string
  description: string
  args: string[]
  authenticateMethodId: string | null
}

export const AGENT_PROVIDERS: Record<AgentId, AgentProviderDefinition> = {
  [AGENT_IDS.deepseekHarness]: {
    id: AGENT_IDS.deepseekHarness,
    name: AGENT_PROVIDER_INFO[AGENT_IDS.deepseekHarness].name,
    description: AGENT_PROVIDER_INFO[AGENT_IDS.deepseekHarness].description,
    args: ['--profile', 'acp'],
    authenticateMethodId: null
  },
  [AGENT_IDS.omp]: {
    id: AGENT_IDS.omp,
    name: AGENT_PROVIDER_INFO[AGENT_IDS.omp].name,
    description: AGENT_PROVIDER_INFO[AGENT_IDS.omp].description,
    args: ['acp'],
    authenticateMethodId: 'agent'
  }
}

export interface AgentDetectorLike {
  detect(overridePath: string): Promise<AgentDetection>
}

export interface AgentServiceOptions {
  detectors?: Partial<Record<AgentId, AgentDetectorLike>>
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

export class AgentService {
  private readonly detectors: Record<AgentId, AgentDetectorLike>

  constructor(options: AgentServiceOptions = {}) {
    this.detectors = {
      [AGENT_IDS.deepseekHarness]:
        options.detectors?.[AGENT_IDS.deepseekHarness] ??
        new DeepSeekHarnessDetector({
          env: options.env,
          platform: options.platform
        }),
      [AGENT_IDS.omp]:
        options.detectors?.[AGENT_IDS.omp] ??
        new OmpDetector({
          env: options.env,
          platform: options.platform
        })
    }
  }

  listProviders(): AgentProviderDefinition[] {
    return Object.values(AGENT_PROVIDERS)
  }

  getProvider(agentId: AgentId): AgentProviderDefinition {
    const provider = AGENT_PROVIDERS[agentId]
    if (!provider) {
      throw new Error(`Unknown agent: ${String(agentId)}`)
    }
    return provider
  }

  async detect(agentId: AgentId, overridePath: string): Promise<AgentDetection> {
    const detector = this.detectors[agentId]
    if (!detector) {
      throw new Error(`No detector is registered for agent: ${String(agentId)}`)
    }
    return detector.detect(overridePath)
  }

  async detectAll(overrides: Partial<Record<AgentId, string>>): Promise<AgentDetection[]> {
    const providers = this.listProviders()
    const results = await Promise.allSettled(
      providers.map((provider) =>
        this.detect(provider.id, overrides[provider.id] ?? '')
      )
    )
    return results.map((result, index) => {
      const provider = providers[index]
      if (result.status === 'fulfilled') {
        return result.value
      }
      const error = result.reason
      return {
        id: provider.id,
        name: provider.name,
        status: 'error',
        source: 'none',
        commandPath: null,
        version: null,
        message:
          error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString()
      }
    })
  }
}

export function pickAutoAuthenticateMethod(
  provider: AgentProviderDefinition,
  authMethods: ReadonlyArray<{ id: string }> | null | undefined
): string | null {
  if (!provider.authenticateMethodId) {
    return null
  }
  return authMethods?.some((method) => method.id === provider.authenticateMethodId)
    ? provider.authenticateMethodId
    : null
}
