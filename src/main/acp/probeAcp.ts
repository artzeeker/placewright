import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { AgentCapabilities, InitializeResponse } from '@agentclientprotocol/sdk'
import type { AcpProbeResult } from '@shared/contracts'
import { AcpClient } from './acpClient'
import type { ProcessSupervisor } from '../process/processSupervisor'
import { redactText, type Logger } from '../logging/logger'

export interface ProbeAcpOptions {
  commandPath: string
  cwd: string
  supervisor: ProcessSupervisor
  logger?: Logger
  appVersion?: string
  timeoutMs?: number
  args?: string[]
  autoAuthenticateMethodId?: string | null
}

export function summarizeCapabilities(capabilities: AgentCapabilities | undefined): string[] {
  if (!capabilities) {
    return []
  }

  const summary: string[] = []
  const sessionCapabilities = capabilities.sessionCapabilities as
    | (NonNullable<AgentCapabilities['sessionCapabilities']> & { fork?: unknown })
    | null
    | undefined

  if (capabilities.loadSession) {
    summary.push('Session load')
  }
  if (sessionCapabilities?.resume) {
    summary.push('Session resume')
  }
  if (sessionCapabilities?.fork) {
    summary.push('Session fork')
  }
  if (sessionCapabilities?.list) {
    summary.push('Session list')
  }
  if (sessionCapabilities?.close) {
    summary.push('Session close')
  }
  if (sessionCapabilities?.options) {
    summary.push('Session options')
  }
  if (capabilities.promptCapabilities?.image) {
    summary.push('Image input')
  }
  if (capabilities.promptCapabilities?.audio) {
    summary.push('Audio input')
  }
  if (capabilities.promptCapabilities?.embeddedContext) {
    summary.push('Embedded context')
  }
  if (capabilities.mcpCapabilities?.http) {
    summary.push('MCP over HTTP')
  }
  if (capabilities.mcpCapabilities?.sse) {
    summary.push('MCP over SSE')
  }

  return summary
}

function capArray<T>(value: T[] | null | undefined): T[] {
  return value ?? []
}

export async function probeAcpConnection(options: ProbeAcpOptions): Promise<AcpProbeResult> {
  const startedAt = Date.now()
  const timeoutMs = options.timeoutMs ?? 15_000
  const deadline = startedAt + timeoutMs
  const cwd = path.resolve(options.cwd)
  const stderrTail: string[] = []
  const client = new AcpClient({
    processId: `acp-probe-${randomUUID()}`,
    commandPath: options.commandPath,
    cwd,
    supervisor: options.supervisor,
    logger: options.logger,
    appVersion: options.appVersion,
    args: options.args,
    onStderr: (line) => {
      const trimmed = line.trim()
      if (!trimmed) {
        return
      }
      stderrTail.push(trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed)
      if (stderrTail.length > 8) {
        stderrTail.shift()
      }
    }
  })

  const remainingTimeoutMs = (): number => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new Error(`ACP probe timed out after ${timeoutMs} ms.`)
    }
    return remaining
  }

  let initialize: InitializeResponse | null = null

  try {
    initialize = await client.initialize({ timeoutMs: remainingTimeoutMs() })
    if (
      options.autoAuthenticateMethodId &&
      initialize.authMethods?.some((method) => method.id === options.autoAuthenticateMethodId)
    ) {
      await client.authenticate(options.autoAuthenticateMethodId, {
        timeoutMs: remainingTimeoutMs()
      })
    }
    const session = await client.createSession(cwd, [], {
      timeoutMs: remainingTimeoutMs()
    })

    return {
      ok: true,
      protocolVersion: initialize.protocolVersion ?? null,
      agentName: initialize.agentInfo?.name ?? null,
      agentVersion: initialize.agentInfo?.version ?? null,
      capabilities: summarizeCapabilities(initialize.agentCapabilities),
      authMethodCount: initialize.authMethods?.length ?? 0,
      sessionCreated: true,
      sessionId: session.sessionId ?? null,
      configOptionNames: capArray(session.configOptions).map((option) => option.id),
      error: null,
      durationMs: Date.now() - startedAt
    }
  } catch (error) {
    let rawMessage = redactText(error instanceof Error ? error.message : String(error))
    if (
      Date.now() >= deadline &&
      /cancel|abort|timed? ?out/i.test(rawMessage)
    ) {
      rawMessage = `ACP probe timed out after ${timeoutMs} ms.`
    }
    // Let any final stderr chunks from the failing process reach the listener.
    await new Promise((resolve) => setTimeout(resolve, 10))
    const stderrSummary = stderrTail.join('\n').trim()
    const message = stderrSummary
      ? `${rawMessage || 'ACP probe failed.'}\nAgent stderr:\n${stderrSummary}`
      : rawMessage
    options.logger?.warn('ACP probe failed', { commandPath: options.commandPath, error: message })

    return {
      ok: false,
      protocolVersion: initialize?.protocolVersion ?? null,
      agentName: initialize?.agentInfo?.name ?? null,
      agentVersion: initialize?.agentInfo?.version ?? null,
      capabilities: summarizeCapabilities(initialize?.agentCapabilities),
      authMethodCount: initialize?.authMethods?.length ?? 0,
      sessionCreated: false,
      sessionId: null,
      configOptionNames: [],
      error: message,
      durationMs: Date.now() - startedAt
    }
  } finally {
    await client.close()
  }
}
