import { randomUUID } from 'node:crypto'
import type { SessionConfigOption } from '@agentclientprotocol/sdk'
import type {
  AgentId,
  AgentModelOption,
  AgentModelsResult,
  ChatConfigOptionView,
  DirectApiProviderId
} from '@shared/contracts'
import { AGENT_IDS } from '@shared/contracts'
import { AcpClient } from '../acp/acpClient'
import { pickAutoAuthenticateMethod, type AgentService } from './agentService'
import { DIRECT_API_PROVIDER_PRESETS, discoverDirectApiModels } from './directApiModels'
import type { Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { SettingsService } from '../settings/settingsService'

const MODELS_CACHE_TTL_MS = 5 * 60_000
const MODELS_PROBE_TIMEOUT_MS = 20_000

export interface ExtractedModelsInfo {
  configOptionId: string | null
  currentModelId: string | null
  models: AgentModelOption[]
  supported: boolean
  effortConfigOptionId: string | null
  effortOptionName: string | null
  currentEffort: string | null
  effortOptions: AgentModelOption[]
  effortSupported: boolean
}

export function isEffortConfigOption(opt: Record<string, unknown>): boolean {
  return (
    opt.category === 'thought_level' ||
    opt.id === 'reasoning_effort' ||
    opt.id === 'thinking' ||
    opt.id === 'effort'
  )
}

function parseSelectOptions(rawOptions: unknown): AgentModelOption[] {
  const list: AgentModelOption[] = []
  if (!Array.isArray(rawOptions)) return list
  for (const entry of rawOptions) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    if (Array.isArray(e.options)) {
      const groupName =
        typeof e.name === 'string' && e.name.trim()
          ? e.name.trim()
          : typeof e.group === 'string' && e.group.trim()
            ? e.group.trim()
            : null
      for (const sub of e.options) {
        if (!sub || typeof sub !== 'object') continue
        const s = sub as Record<string, unknown>
        if (typeof s.value !== 'string' || !s.value.trim()) continue
        list.push({
          value: s.value,
          name:
            typeof s.name === 'string' && s.name.trim() ? s.name.trim() : s.value,
          group: groupName,
          description:
            typeof s.description === 'string' && s.description.trim()
              ? s.description.trim()
              : null
        })
      }
    } else if (typeof e.value === 'string' && e.value.trim()) {
      list.push({
        value: e.value,
        name:
          typeof e.name === 'string' && e.name.trim() ? e.name.trim() : e.value,
        group: null,
        description:
          typeof e.description === 'string' && e.description.trim()
            ? e.description.trim()
            : null
      })
    }
  }
  return list
}

export function extractModelsFromSessionResponse(
  sessionResponse: unknown
): ExtractedModelsInfo {
  const emptyEffort = {
    effortConfigOptionId: null as string | null,
    effortOptionName: null as string | null,
    currentEffort: null as string | null,
    effortOptions: [] as AgentModelOption[],
    effortSupported: false
  }
  if (!sessionResponse || typeof sessionResponse !== 'object') {
    return {
      configOptionId: null,
      currentModelId: null,
      models: [],
      supported: false,
      ...emptyEffort
    }
  }
  const record = sessionResponse as Record<string, unknown>
  const configOptions = Array.isArray(record.configOptions)
    ? (record.configOptions as Array<Record<string, unknown>>)
    : []

  const effortOption = configOptions.find(
    (opt) => opt && typeof opt === 'object' && isEffortConfigOption(opt)
  )
  const effortInfo = effortOption
    ? (() => {
        const effortOptions = parseSelectOptions(effortOption.options)
        return {
          effortConfigOptionId:
            typeof effortOption.id === 'string' ? effortOption.id : 'reasoning_effort',
          effortOptionName:
            typeof effortOption.name === 'string' && effortOption.name.trim()
              ? effortOption.name.trim()
              : null,
          currentEffort:
            typeof effortOption.currentValue === 'string' &&
            effortOption.currentValue.trim()
              ? effortOption.currentValue
              : null,
          effortOptions,
          effortSupported: effortOptions.length > 0
        }
      })()
    : emptyEffort

  const modelOption = configOptions.find(
    (opt) =>
      opt &&
      typeof opt === 'object' &&
      (opt.category === 'model' || opt.id === 'model')
  )

  if (modelOption) {
    const models = parseSelectOptions(modelOption.options)
    return {
      configOptionId: typeof modelOption.id === 'string' ? modelOption.id : 'model',
      currentModelId:
        typeof modelOption.currentValue === 'string' && modelOption.currentValue.trim()
          ? modelOption.currentValue
          : null,
      models,
      supported: models.length > 0,
      ...effortInfo
    }
  }

  // Fallback for legacy ACP servers returning { models: { currentModelId, availableModels } }
  const legacyModels =
    record.models && typeof record.models === 'object'
      ? (record.models as Record<string, unknown>)
      : null
  if (legacyModels && Array.isArray(legacyModels.availableModels)) {
    const models: AgentModelOption[] = []
    for (const item of legacyModels.availableModels) {
      if (!item || typeof item !== 'object') continue
      const m = item as Record<string, unknown>
      const id =
        typeof m.modelId === 'string'
          ? m.modelId
          : typeof m.id === 'string'
            ? m.id
            : typeof m.value === 'string'
              ? m.value
              : ''
      if (!id.trim()) continue
      models.push({
        value: id,
        name:
          typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id,
        description:
          typeof m.description === 'string' && m.description.trim()
            ? m.description.trim()
            : null
      })
    }
    return {
      configOptionId: null,
      currentModelId:
        typeof legacyModels.currentModelId === 'string'
          ? legacyModels.currentModelId
          : null,
      models,
      supported: models.length > 0,
      ...effortInfo
    }
  }

  return {
    configOptionId: null,
    currentModelId: null,
    models: [],
    supported: false,
    ...effortInfo
  }
}

export async function applyDesiredModelToAcpSession(
  client: Pick<AcpClient, 'setConfigOption'>,
  sessionId: string,
  configOptions: readonly (SessionConfigOption | ChatConfigOptionView)[] | null | undefined,
  desiredModelId: string | null | undefined,
  logger?: Logger
): Promise<SessionConfigOption[] | null> {
  const cleaned = typeof desiredModelId === 'string' ? desiredModelId.trim() : ''
  if (!cleaned || !Array.isArray(configOptions)) {
    return null
  }
  const modelOpt = configOptions.find((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const rec = entry as unknown as Record<string, unknown>
    return rec.category === 'model' || rec.id === 'model'
  })
  if (!modelOpt) {
    return null
  }
  const rec = modelOpt as unknown as Record<string, unknown>
  const configId = typeof rec.id === 'string' ? rec.id : 'model'
  const current = typeof rec.currentValue === 'string' ? rec.currentValue : ''
  if (current === cleaned) {
    return null
  }
  try {
    return await client.setConfigOption(sessionId, configId, cleaned)
  } catch (error) {
    logger?.warn('Could not apply desired model to ACP session', {
      sessionId,
      configId,
      modelId: cleaned,
      error: error instanceof Error ? error.message : String(error)
    })
    return null
  }
}

export async function applyDesiredEffortToAcpSession(
  client: Pick<AcpClient, 'setConfigOption'>,
  sessionId: string,
  configOptions: readonly (SessionConfigOption | ChatConfigOptionView)[] | null | undefined,
  desiredEffort: string | null | undefined,
  logger?: Logger
): Promise<SessionConfigOption[] | null> {
  const cleaned = typeof desiredEffort === 'string' ? desiredEffort.trim() : ''
  if (!cleaned || !Array.isArray(configOptions)) {
    return null
  }
  const effortOpt = configOptions.find((entry) => {
    if (!entry || typeof entry !== 'object') return false
    return isEffortConfigOption(entry as unknown as Record<string, unknown>)
  })
  if (!effortOpt) {
    return null
  }
  const rec = effortOpt as unknown as Record<string, unknown>
  const configId = typeof rec.id === 'string' ? rec.id : 'reasoning_effort'
  const current = typeof rec.currentValue === 'string' ? rec.currentValue : ''
  if (current === cleaned) {
    return null
  }
  const available = parseSelectOptions(rec.options)
  if (available.length > 0 && !available.some((opt) => opt.value === cleaned)) {
    logger?.debug('Skipping unsupported effort level for current ACP model', {
      sessionId,
      configId,
      effort: cleaned
    })
    return null
  }
  try {
    return await client.setConfigOption(sessionId, configId, cleaned)
  } catch (error) {
    logger?.warn('Could not apply desired effort to ACP session', {
      sessionId,
      configId,
      effort: cleaned,
      error: error instanceof Error ? error.message : String(error)
    })
    return null
  }
}

export interface AgentModelsServiceOptions {
  agentService: AgentService
  settingsService: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  defaultCwd: string
  appVersion?: string
  getDirectApiAuth?: () => {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null
}

export class AgentModelsService {
  private readonly cache = new Map<AgentId, { result: AgentModelsResult; at: number }>()
  private readonly inFlight = new Map<AgentId, Promise<AgentModelsResult>>()

  constructor(private readonly options: AgentModelsServiceOptions) {}

  invalidate(agentId?: AgentId): void {
    if (agentId) {
      this.cache.delete(agentId)
    } else {
      this.cache.clear()
    }
  }

  async listModels(
    agentId: AgentId,
    cwd?: string,
    refresh = false
  ): Promise<AgentModelsResult> {
    if (!refresh) {
      const cached = this.cache.get(agentId)
      if (cached && Date.now() - cached.at < MODELS_CACHE_TTL_MS) {
        return cached.result
      }
      const existing = this.inFlight.get(agentId)
      if (existing) {
        return existing
      }
    }

    const promise = this.probeModels(agentId, cwd || this.options.defaultCwd)
      .then((result) => {
        if (!result.error) {
          this.cache.set(agentId, { result, at: Date.now() })
        }
        return result
      })
      .finally(() => {
        if (this.inFlight.get(agentId) === promise) {
          this.inFlight.delete(agentId)
        }
      })

    this.inFlight.set(agentId, promise)
    return promise
  }

  private async probeModels(
    agentId: AgentId,
    cwd: string
  ): Promise<AgentModelsResult> {
    const checkedAt = new Date().toISOString()
    if (agentId === AGENT_IDS.directApi) {
      const auth = this.options.getDirectApiAuth?.()
      if (!auth) {
        return {
          agentId,
          configOptionId: null,
          currentModelId: null,
          models: [],
          supported: false,
          effortConfigOptionId: null,
          effortOptionName: null,
          currentEffort: null,
          effortOptions: [],
          effortSupported: false,
          checkedAt,
          error: 'Built-in API Agent is not configured yet.'
        }
      }
      const preset = DIRECT_API_PROVIDER_PRESETS[auth.provider]
      const discovered = await discoverDirectApiModels(
        auth.provider,
        auth.apiKey,
        auth.baseUrl,
        auth.customModel
      )
      return {
        agentId,
        configOptionId: 'model',
        currentModelId: discovered.defaultModel,
        models: discovered.models,
        supported: discovered.models.length > 0,
        effortConfigOptionId: 'reasoning_effort',
        effortOptionName: 'Reasoning effort',
        currentEffort: 'high',
        effortOptions: preset.effortOptions,
        effortSupported: preset.effortOptions.length > 0,
        checkedAt,
        error: null
      }
    }
    let provider
    try {
      provider = this.options.agentService.getProvider(agentId)
    } catch (error) {
      return {
        agentId,
        configOptionId: null,
        currentModelId: null,
        models: [],
        supported: false,
        effortConfigOptionId: null,
        effortOptionName: null,
        currentEffort: null,
        effortOptions: [],
        effortSupported: false,
        checkedAt,
        error: error instanceof Error ? error.message : String(error)
      }
    }

    const overridePath = this.options.settingsService.getAgentOverridePath(agentId)
    const detection = await this.options.agentService.detect(agentId, overridePath)
    if (detection.status !== 'ready' || !detection.commandPath) {
      return {
        agentId,
        configOptionId: null,
        currentModelId: null,
        models: [],
        supported: false,
        effortConfigOptionId: null,
        effortOptionName: null,
        currentEffort: null,
        effortOptions: [],
        effortSupported: false,
        checkedAt,
        error: detection.message ?? `${provider.name} is not ready.`
      }
    }

    const client = new AcpClient({
      processId: `agent-models-${agentId}-${randomUUID().slice(0, 8)}`,
      commandPath: detection.commandPath,
      args: provider.args,
      cwd,
      supervisor: this.options.supervisor,
      logger: this.options.logger,
      appVersion: this.options.appVersion
    })

    try {
      const init = await client.initialize({ timeoutMs: MODELS_PROBE_TIMEOUT_MS })
      const authMethod = pickAutoAuthenticateMethod(provider, init.authMethods)
      if (authMethod) {
        await client.authenticate(authMethod, { timeoutMs: MODELS_PROBE_TIMEOUT_MS })
      }
      const session = await client.createSession(cwd, [], {
        timeoutMs: MODELS_PROBE_TIMEOUT_MS
      })
      const extracted = extractModelsFromSessionResponse(session)
      return {
        agentId,
        ...extracted,
        checkedAt,
        error: null
      }
    } catch (error) {
      return {
        agentId,
        configOptionId: null,
        currentModelId: null,
        models: [],
        supported: false,
        effortConfigOptionId: null,
        effortOptionName: null,
        currentEffort: null,
        effortOptions: [],
        effortSupported: false,
        checkedAt,
        error: error instanceof Error ? error.message : String(error)
      }
    } finally {
      await client.close().catch(() => undefined)
    }
  }
}
