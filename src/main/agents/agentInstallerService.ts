import path from 'node:path'
import {
  AGENT_IDS,
  type AgentDetection,
  type AgentId,
  type AgentInstallProgressEvent,
  type AgentInstallResult,
  type InstallableAgentSummary
} from '@shared/contracts'
import { buildCommandInvocation } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { findOnPath, getEnv, stripAnsi } from '../scaffold/toolchainService'
import type { Logger } from '../logging/logger'
import type { AgentService } from './agentService'
import type { SettingsService } from '../settings/settingsService'

const INSTALL_PROCESS_ID = 'agent-installer'

export interface InstallableAgentSpec {
  id: AgentId
  name: string
  description: string
  method: 'npm' | 'winget'
  packageName: string
}

export const INSTALLABLE_AGENTS: InstallableAgentSpec[] = [
  {
    id: AGENT_IDS.omp,
    name: 'omp',
    description: 'Oh My Pi coding agent (fast ACP CLI with multi-provider models & thinking)',
    method: 'npm',
    packageName: '@oh-my-pi/pi-coding-agent'
  },
  {
    id: AGENT_IDS.opencode,
    name: 'OpenCode (v2)',
    description: 'OpenCode v2 terminal coding agent with native ACP server',
    method: 'npm',
    packageName: '@opencode/cli'
  },
  {
    id: AGENT_IDS.claudeAcp,
    name: 'Claude Code (ACP)',
    description: 'Claude Code driven via Zed ACP adapter',
    method: 'npm',
    packageName: '@zed-industries/claude-code-acp'
  },
  {
    id: AGENT_IDS.codexAcp,
    name: 'OpenAI Codex (ACP)',
    description: 'OpenAI Codex CLI driven via codex-acp adapter',
    method: 'npm',
    packageName: '@zed-industries/codex-acp'
  },
  {
    id: AGENT_IDS.piAcp,
    name: 'Pi (ACP)',
    description: 'Pi coding agent driven via pi-acp adapter over stdio',
    method: 'npm',
    packageName: '@earendil-works/pi-coding-agent pi-acp'
  },
  {
    id: AGENT_IDS.grok,
    name: 'Grok Build',
    description: 'xAI Grok CLI with native ACP server (via winget)',
    method: 'winget',
    packageName: 'xAI.GrokBuild'
  },
  {
    id: AGENT_IDS.gemini,
    name: 'Gemini CLI',
    description: 'Google Gemini CLI with native ACP mode (--acp)',
    method: 'npm',
    packageName: '@google/gemini-cli'
  }
]

export interface AgentInstallerServiceOptions {
  agentService: AgentService
  settingsService: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  emitProgress?: (event: AgentInstallProgressEvent) => void
}

export class AgentInstallerService {
  private readonly agentService: AgentService
  private readonly settingsService: SettingsService
  private readonly supervisor: ProcessSupervisor
  private readonly logger: Logger
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly emitProgress?: (event: AgentInstallProgressEvent) => void
  private activeAbort: AbortController | null = null

  constructor(options: AgentInstallerServiceOptions) {
    this.agentService = options.agentService
    this.settingsService = options.settingsService
    this.supervisor = options.supervisor
    this.logger = options.logger
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.emitProgress = options.emitProgress
  }

  async listInstallable(): Promise<InstallableAgentSummary[]> {
    const settings = this.settingsService.getSettings()
    const detected = await this.agentService.detectAll(
      settings.agentOverridePaths,
      settings.activeAgentId
    )
    const byId = new Map<AgentId, AgentDetection>(detected.map((d) => [d.id, d]))
    return INSTALLABLE_AGENTS.map((spec) => {
      const det = byId.get(spec.id)
      const ready = det?.status === 'ready'
      const installed = Boolean(det && det.status !== 'not-found')
      return {
        id: spec.id,
        name: spec.name,
        description: spec.description,
        method: spec.method,
        packageName: spec.packageName,
        installed,
        ready,
        requiresNode: spec.method === 'npm'
      }
    })
  }

  async cancelInstall(): Promise<void> {
    if (this.activeAbort) {
      this.activeAbort.abort()
    }
    await this.supervisor.terminate(INSTALL_PROCESS_ID).catch(() => undefined)
  }

  buildInstallCommand(
    spec: InstallableAgentSpec,
    env: NodeJS.ProcessEnv = this.env
  ): { file: string; args: string[]; env: NodeJS.ProcessEnv } | null {
    const nextEnv = this.withNodePaths(env)
    if (spec.method === 'npm') {
      const npmPath = findOnPath(nextEnv, 'npm', this.platform)
      if (!npmPath) return null
      const packages = spec.packageName.split(/\s+/).filter(Boolean)
      return {
        file: npmPath,
        args: ['install', '-g', ...packages],
        env: nextEnv
      }
    }
    const wingetPath = findOnPath(nextEnv, 'winget', this.platform)
    if (!wingetPath) return null
    return {
      file: wingetPath,
      args: [
        'install',
        '--id',
        spec.packageName,
        '--exact',
        '--source',
        'winget',
        '--accept-package-agreements',
        '--accept-source-agreements'
      ],
      env: nextEnv
    }
  }

  async installAgent(agentId: AgentId): Promise<AgentInstallResult> {
    const spec = INSTALLABLE_AGENTS.find((entry) => entry.id === agentId)
    if (!spec) {
      throw new Error(`Agent "${agentId}" is not in the 1-click installer catalog.`)
    }
    if (this.activeAbort) {
      throw new Error('Another agent installation is already running.')
    }
    const controller = new AbortController()
    this.activeAbort = controller
    const emit = (
      phase: AgentInstallProgressEvent['phase'],
      message: string,
      logLine: string | null = null
    ): void => {
      try {
        this.emitProgress?.({ agentId, phase, message, logLine })
      } catch {
        // Best effort progress emission.
      }
    }

    try {
      emit('checking', `Checking prerequisites for ${spec.name}…`)
      let cmd = this.buildInstallCommand(spec)

      if (!cmd && spec.method === 'npm') {
        const wingetPath = findOnPath(this.env, 'winget', this.platform)
        if (!wingetPath) {
          const msg =
            'Node.js (npm) is required to install this agent, and winget is unavailable. Install Node.js LTS from https://nodejs.org/ first.'
          emit('failed', msg, msg)
          return {
            ok: false,
            agentId,
            message: msg,
            agents: await this.rescan()
          }
        }
        emit('installing-node', 'Installing Node.js LTS prerequisite via winget…', 'winget install --id OpenJS.NodeJS.LTS')
        const nodeOutcome = await this.runProcess(
          wingetPath,
          [
            'install',
            '--id',
            'OpenJS.NodeJS.LTS',
            '--exact',
            '--source',
            'winget',
            '--accept-package-agreements',
            '--accept-source-agreements'
          ],
          this.withNodePaths(this.env),
          controller.signal,
          (line) => emit('installing-node', 'Installing Node.js LTS via winget…', line)
        )
        if (!nodeOutcome.ok) {
          const msg = nodeOutcome.cancelled
            ? 'Installation cancelled.'
            : `Node.js LTS installation failed (exit ${nodeOutcome.code ?? 'unknown'}).`
          emit(nodeOutcome.cancelled ? 'cancelled' : 'failed', msg, msg)
          return {
            ok: false,
            agentId,
            message: msg,
            cancelled: nodeOutcome.cancelled,
            agents: await this.rescan()
          }
        }
        cmd = this.buildInstallCommand(spec)
      }

      if (!cmd) {
        const msg =
          spec.method === 'winget'
            ? 'winget was not found on this PC.'
            : 'npm was not found even after installing Node.js. Restart Placewright and retry.'
        emit('failed', msg, msg)
        return {
          ok: false,
          agentId,
          message: msg,
          agents: await this.rescan()
        }
      }

      emit(
        'installing',
        `Installing ${spec.name} (${spec.packageName})…`,
        `${path.basename(cmd.file)} ${cmd.args.join(' ')}`
      )
      const outcome = await this.runProcess(
        cmd.file,
        cmd.args,
        cmd.env,
        controller.signal,
        (line) => emit('installing', `Installing ${spec.name}…`, line)
      )
      if (!outcome.ok) {
        const msg = outcome.cancelled
          ? 'Installation cancelled.'
          : `${spec.name} installation failed (exit ${outcome.code ?? 'unknown'})${outcome.tail ? `: ${outcome.tail}` : '.'}`
        emit(outcome.cancelled ? 'cancelled' : 'failed', msg, msg)
        return {
          ok: false,
          agentId,
          message: msg,
          cancelled: outcome.cancelled,
          agents: await this.rescan()
        }
      }

      emit('scanning', `Refreshing detected agents for ${spec.name}…`)
      const agents = await this.rescan()
      const detected = agents.find((a) => a.id === agentId)
      const okMsg =
        detected?.status === 'ready'
          ? `${spec.name} installed and ready (${detected.version ?? 'detected'}).`
          : `${spec.name} package installed. Refresh or restart Placewright if PATH has not updated yet.`
      emit('completed', okMsg, okMsg)
      this.logger.info('Agent installation finished', {
        agentId,
        method: spec.method,
        ready: detected?.status === 'ready'
      })
      return {
        ok: true,
        agentId,
        message: okMsg,
        agents
      }
    } finally {
      this.activeAbort = null
    }
  }

  private withNodePaths(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = { ...env }
    delete next.ELECTRON_RUN_AS_NODE
    if (this.platform === 'win32') {
      const pathKey = Object.keys(next).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
      const programFiles = getEnv(next, 'ProgramFiles') ?? 'C:\\Program Files'
      const appData = getEnv(next, 'APPDATA') ?? ''
      const extras = [
        path.join(programFiles, 'nodejs'),
        appData ? path.join(appData, 'npm') : ''
      ].filter(Boolean)
      const existing = next[pathKey] ?? ''
      next[pathKey] = [...extras, existing].filter(Boolean).join(';')
    }
    return next
  }

  private async rescan(): Promise<AgentDetection[]> {
    const settings = this.settingsService.getSettings()
    return this.agentService.detectAll(settings.agentOverridePaths, settings.activeAgentId)
  }

  private async runProcess(
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    signal: AbortSignal,
    onLine: (line: string) => void
  ): Promise<{ ok: boolean; cancelled: boolean; code: number | null; tail: string }> {
    const invocation = buildCommandInvocation(file, args)
    const child = this.supervisor.spawn(INSTALL_PROCESS_ID, invocation, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let tail = ''
    const handleChunk = (chunk: Buffer | string): void => {
      const text = stripAnsi(String(chunk))
      for (const raw of text.split(/\r?\n/)) {
        const trimmed = raw.trim()
        if (trimmed) {
          tail = trimmed.slice(0, 220)
          onLine(trimmed.slice(0, 300))
        }
      }
    }
    child.stdout?.on('data', handleChunk)
    child.stderr?.on('data', handleChunk)

    const exitCode = await new Promise<number | null>((resolve) => {
      const onAbort = (): void => {
        void this.supervisor.terminate(INSTALL_PROCESS_ID).catch(() => undefined)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      child.once('error', () => {
        signal.removeEventListener('abort', onAbort)
        resolve(1)
      })
      child.once('exit', (code) => {
        signal.removeEventListener('abort', onAbort)
        resolve(code)
      })
    })
    return {
      ok: !signal.aborted && exitCode === 0,
      cancelled: signal.aborted,
      code: exitCode,
      tail
    }
  }
}
