import path from 'node:path'
import {
  AGENT_IDS,
  AGENT_PROVIDER_INFO,
  type AgentDetection,
  type AgentId,
  type CustomAgentConfig
} from '@shared/contracts'
import { DeepSeekHarnessDetector } from './deepseekHarnessDetector'
import { OmpDetector } from './ompDetector'
import {
  CliAgentDetector,
  scanDynamicAcpBinaries,
  type DiscoveredAcpBinary
} from './cliAgentDetector'

export interface AgentProviderDefinition {
  id: AgentId
  name: string
  description: string
  args: string[]
  authenticateMethodId: string | null
  custom?: boolean
  discovered?: boolean
  fixedCommandPath?: string | null
}

interface ExtraBuiltInSpec {
  id: AgentId
  binaryNames: { win32: string[]; posix: string[] }
  acpArgs: string[]
  authenticateMethodId?: string | null
  defaultPaths?: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string[]
}

function getEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

const EXTRA_BUILTIN_SPECS: ExtraBuiltInSpec[] = [
  {
    id: AGENT_IDS.antigravity,
    binaryNames: {
      win32: ['agy.exe', 'agy.cmd', 'agy.bat'],
      posix: ['agy']
    },
    acpArgs: ['acp'],
    defaultPaths: (env, platform) => {
      if (platform !== 'win32') return []
      const localAppData =
        getEnvValue(env, 'LOCALAPPDATA') ??
        (getEnvValue(env, 'USERPROFILE')
          ? path.join(getEnvValue(env, 'USERPROFILE') as string, 'AppData', 'Local')
          : undefined)
      return localAppData ? [path.join(localAppData, 'agy', 'bin', 'agy.exe')] : []
    }
  },
  {
    id: AGENT_IDS.claudeAcp,
    binaryNames: {
      win32: [
        'claude-agent-acp.exe',
        'claude-agent-acp.cmd',
        'claude-code-acp.exe',
        'claude-code-acp.cmd',
        'claude-acp.exe',
        'claude-acp.cmd'
      ],
      posix: ['claude-agent-acp', 'claude-code-acp', 'claude-acp']
    },
    acpArgs: []
  },
  {
    id: AGENT_IDS.codexAcp,
    binaryNames: {
      win32: ['codex-acp.exe', 'codex-acp.cmd', 'codex-acp.bat'],
      posix: ['codex-acp']
    },
    acpArgs: []
  },
  {
    id: AGENT_IDS.opencode,
    binaryNames: {
      win32: ['opencode.exe', 'opencode.cmd', 'opencode.bat'],
      posix: ['opencode']
    },
    acpArgs: ['acp'],
    defaultPaths: (env, platform) => {
      const home = getEnvValue(env, 'USERPROFILE') ?? getEnvValue(env, 'HOME')
      if (!home) return []
      return platform === 'win32'
        ? [path.join(home, '.opencode', 'bin', 'opencode.exe')]
        : [path.join(home, '.opencode', 'bin', 'opencode')]
    }
  },
  {
    id: AGENT_IDS.piAcp,
    binaryNames: {
      win32: ['pi-acp.exe', 'pi-acp.cmd', 'pi-acp.bat'],
      posix: ['pi-acp']
    },
    acpArgs: []
  },
  {
    id: AGENT_IDS.grok,
    binaryNames: {
      win32: ['grok.exe', 'grok.cmd', 'grok.bat'],
      posix: ['grok']
    },
    acpArgs: ['agent', 'stdio'],
    defaultPaths: (env, platform) => {
      const home = getEnvValue(env, 'USERPROFILE') ?? getEnvValue(env, 'HOME')
      if (!home) return []
      return platform === 'win32'
        ? [path.join(home, '.grok', 'bin', 'grok.exe')]
        : [path.join(home, '.grok', 'bin', 'grok')]
    }
  },
  {
    id: AGENT_IDS.gemini,
    binaryNames: {
      win32: ['gemini.exe', 'gemini.cmd', 'gemini.bat'],
      posix: ['gemini']
    },
    acpArgs: ['--acp']
  }
]

const KNOWN_BINARY_STEMS: ReadonlySet<string> = new Set([
  'dsh',
  'omp',
  'agy',
  'claude-agent-acp',
  'claude-code-acp',
  'claude-acp',
  'codex-acp',
  'opencode',
  'pi-acp',
  'grok',
  'gemini'
])

export const AGENT_PROVIDERS: Record<string, AgentProviderDefinition> = {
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
  },
  ...Object.fromEntries(
    EXTRA_BUILTIN_SPECS.map((spec) => [
      spec.id,
      {
        id: spec.id,
        name: AGENT_PROVIDER_INFO[spec.id]?.name ?? spec.id,
        description:
          AGENT_PROVIDER_INFO[spec.id]?.description ?? 'ACP agent installed on your PC',
        args: [...spec.acpArgs],
        authenticateMethodId: spec.authenticateMethodId ?? null
      } satisfies AgentProviderDefinition
    ])
  )
}

export interface AgentDetectorLike {
  detect(overridePath: string): Promise<AgentDetection>
}

export interface AgentServiceOptions {
  detectors?: Partial<Record<AgentId, AgentDetectorLike>>
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  getCustomAgents?: () => CustomAgentConfig[]
  getDirectApiStatus?: () => {
    ready: boolean
    providerName: string
    model: string | null
    message: string | null
  }
  enableAutoDiscovery?: boolean
}

export class AgentService {
  private readonly detectors: Record<string, AgentDetectorLike>
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly getCustomAgentsFn?: () => CustomAgentConfig[]
  private readonly getDirectApiStatusFn?: AgentServiceOptions['getDirectApiStatus']
  private readonly autoDiscoveryEnabled: boolean
  private readonly discoveredCache = new Map<string, DiscoveredAcpBinary>()

  constructor(options: AgentServiceOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.getCustomAgentsFn = options.getCustomAgents
    this.getDirectApiStatusFn = options.getDirectApiStatus
    // Keep unit tests that inject detectors strictly scoped unless they opt in.
    this.autoDiscoveryEnabled =
      options.enableAutoDiscovery ?? options.detectors === undefined

    this.detectors = {
      [AGENT_IDS.deepseekHarness]:
        options.detectors?.[AGENT_IDS.deepseekHarness] ??
        new DeepSeekHarnessDetector({
          env: this.env,
          platform: this.platform
        }),
      [AGENT_IDS.omp]:
        options.detectors?.[AGENT_IDS.omp] ??
        new OmpDetector({
          env: this.env,
          platform: this.platform
        })
    }

    if (options.detectors) {
      for (const [id, detector] of Object.entries(options.detectors)) {
        if (detector) this.detectors[id] = detector
      }
    }

    if (this.autoDiscoveryEnabled) {
      for (const spec of EXTRA_BUILTIN_SPECS) {
        if (!this.detectors[spec.id]) {
          const info = AGENT_PROVIDER_INFO[spec.id]
          this.detectors[spec.id] = new CliAgentDetector({
            id: spec.id,
            name: info?.name ?? spec.id,
            description: info?.description ?? 'ACP agent installed on your PC',
            binaryNames: spec.binaryNames,
            acpArgs: spec.acpArgs,
            defaultPaths: spec.defaultPaths,
            env: this.env,
            platform: this.platform
          })
        }
      }
    }
  }

  private customProviders(): AgentProviderDefinition[] {
    const custom = this.getCustomAgentsFn?.() ?? []
    return custom.map((entry) => ({
      id: entry.id,
      name: entry.name,
      description: entry.description ?? `Custom ACP agent (${entry.commandPath})`,
      args: [...entry.args],
      authenticateMethodId: null,
      custom: true,
      fixedCommandPath: entry.commandPath
    }))
  }

  listProviders(): AgentProviderDefinition[] {
    const base = Object.keys(this.detectors)
      .map((id) => AGENT_PROVIDERS[id])
      .filter((item): item is AgentProviderDefinition => Boolean(item))
    const discovered = [...this.discoveredCache.values()].map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      args: [...item.acpArgs],
      authenticateMethodId: null,
      discovered: true,
      fixedCommandPath: item.commandPath
    }))
    const directApi = this.getDirectApiStatusFn
      ? [this.getProvider(AGENT_IDS.directApi)]
      : []
    return [...base, ...directApi, ...discovered, ...this.customProviders()]
  }

  getProvider(agentId: AgentId): AgentProviderDefinition {
    const builtin = AGENT_PROVIDERS[agentId]
    if (builtin) {
      return builtin
    }
    if (agentId === AGENT_IDS.directApi) {
      const info = AGENT_PROVIDER_INFO[AGENT_IDS.directApi]
      return {
        id: AGENT_IDS.directApi,
        name: info.name,
        description: info.description,
        args: [],
        authenticateMethodId: null
      }
    }
    const discovered = this.discoveredCache.get(agentId)
    if (discovered) {
      return {
        id: discovered.id,
        name: discovered.name,
        description: discovered.description,
        args: [...discovered.acpArgs],
        authenticateMethodId: null,
        discovered: true,
        fixedCommandPath: discovered.commandPath
      }
    }
    const custom = this.customProviders().find((entry) => entry.id === agentId)
    if (custom) {
      return custom
    }
    throw new Error(`Unknown agent: ${String(agentId)}`)
  }

  async detect(agentId: AgentId, overridePath: string): Promise<AgentDetection> {
    if (agentId === AGENT_IDS.directApi) {
      const st = this.getDirectApiStatusFn?.()
      const info = AGENT_PROVIDER_INFO[AGENT_IDS.directApi]
      return {
        id: AGENT_IDS.directApi,
        name: st?.ready ? `${info.name} (${st.providerName})` : info.name,
        description: info.description,
        status: st?.ready ? 'ready' : 'not-found',
        source: st?.ready ? 'default' : 'none',
        commandPath: st?.ready ? 'builtin://direct-api' : null,
        version: st?.model ?? null,
        message: st?.ready
          ? null
          : (st?.message ?? 'Add an API key in Agent & Settings to use Placewright without installing a CLI agent.'),
        checkedAt: new Date().toISOString()
      }
    }
    const detector = this.detectors[agentId]
    if (detector) {
      const result = await detector.detect(overridePath)
      const info = AGENT_PROVIDER_INFO[agentId]
      return {
        ...result,
        description: result.description ?? info?.description,
        acpArgs: result.acpArgs ?? AGENT_PROVIDERS[agentId]?.args
      }
    }

    const custom = this.customProviders().find((entry) => entry.id === agentId)
    if (custom) {
      const customDetector = new CliAgentDetector({
        id: custom.id,
        name: custom.name,
        description: custom.description,
        binaryNames: { win32: [], posix: [] },
        acpArgs: custom.args,
        custom: true,
        env: this.env,
        platform: this.platform
      })
      return customDetector.detect(overridePath.trim() || custom.fixedCommandPath || '')
    }

    if (agentId.startsWith('discovered:')) {
      if (!this.discoveredCache.has(agentId) && this.autoDiscoveryEnabled) {
        const scanned = await scanDynamicAcpBinaries(
          this.env,
          this.platform,
          KNOWN_BINARY_STEMS
        )
        for (const item of scanned) {
          this.discoveredCache.set(item.id, item)
        }
      }
      const discovered = this.discoveredCache.get(agentId)
      if (discovered) {
        return {
          id: discovered.id,
          name: discovered.name,
          description: discovered.description,
          acpArgs: [...discovered.acpArgs],
          discovered: true,
          status: 'ready',
          source: overridePath.trim() ? 'override' : 'path',
          commandPath: overridePath.trim() || discovered.commandPath,
          version: discovered.version,
          message: null,
          checkedAt: new Date().toISOString()
        }
      }
    }

    throw new Error(`No detector is registered for agent: ${String(agentId)}`)
  }

  async detectAll(
    overrides: Partial<Record<AgentId, string>>,
    activeAgentId?: AgentId
  ): Promise<AgentDetection[]> {
    const detectorIds = Object.keys(this.detectors)
    const customList = this.customProviders()

    const [builtInSettled, customSettled, dynamicFound] = await Promise.all([
      Promise.allSettled(
        detectorIds.map((id) => this.detect(id, overrides[id] ?? ''))
      ),
      Promise.allSettled(
        customList.map((entry) => this.detect(entry.id, overrides[entry.id] ?? ''))
      ),
      this.autoDiscoveryEnabled
        ? scanDynamicAcpBinaries(this.env, this.platform, KNOWN_BINARY_STEMS).catch(
            () => [] as DiscoveredAcpBinary[]
          )
        : Promise.resolve([] as DiscoveredAcpBinary[])
    ])

    const baselineIds = new Set<string>([
      AGENT_IDS.deepseekHarness,
      AGENT_IDS.omp
    ])

    const out: AgentDetection[] = []
    builtInSettled.forEach((result, index) => {
      const id = detectorIds[index]
      const provider = AGENT_PROVIDERS[id]
      if (result.status === 'fulfilled') {
        const detection = result.value
        const hasOverride = Boolean(overrides[id]?.trim())
        const shouldInclude =
          !this.autoDiscoveryEnabled ||
          baselineIds.has(id) ||
          detection.status === 'ready' ||
          detection.status === 'error' ||
          hasOverride ||
          id === activeAgentId
        if (shouldInclude) {
          out.push(detection)
        }
        return
      }
      const error = result.reason
      if (baselineIds.has(id) || !this.autoDiscoveryEnabled || id === activeAgentId) {
        out.push({
          id,
          name: provider?.name ?? id,
          description: provider?.description,
          status: 'error',
          source: 'none',
          commandPath: null,
          version: null,
          message: error instanceof Error ? error.message : String(error),
          checkedAt: new Date().toISOString()
        })
      }
    })

    this.discoveredCache.clear()
    const checkedAt = new Date().toISOString()
    for (const item of dynamicFound) {
      this.discoveredCache.set(item.id, item)
      out.push({
        id: item.id,
        name: item.name,
        description: item.description,
        acpArgs: [...item.acpArgs],
        discovered: true,
        status: 'ready',
        source: 'path',
        commandPath: overrides[item.id]?.trim() || item.commandPath,
        version: item.version,
        message: null,
        checkedAt
      })
    }

    customSettled.forEach((result, index) => {
      const entry = customList[index]
      if (result.status === 'fulfilled') {
        out.push(result.value)
      } else {
        out.push({
          id: entry.id,
          name: entry.name,
          description: entry.description,
          acpArgs: [...entry.args],
          custom: true,
          status: 'error',
          source: 'none',
          commandPath: entry.fixedCommandPath ?? null,
          version: null,
          message:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
          checkedAt
        })
      }
    })

    if (this.getDirectApiStatusFn || activeAgentId === AGENT_IDS.directApi) {
      out.push(await this.detect(AGENT_IDS.directApi, ''))
    }

    return out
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
