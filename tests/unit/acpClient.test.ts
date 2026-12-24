import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentCapabilities } from '@agentclientprotocol/sdk'
import { AcpClient } from '../../src/main/acp/acpClient'
import { probeAcpConnection, summarizeCapabilities } from '../../src/main/acp/probeAcp'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'

const mockScript = fileURLToPath(new URL('../fixtures/mock-acp-agent.mjs', import.meta.url))

describe('AcpClient with a mock ACP agent', () => {
  let tempRoot: string
  let cwd: string
  let launcher: string
  let supervisor: ProcessSupervisor

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-acp-test-'))
    cwd = path.join(tempRoot, 'project')
    mkdirSync(cwd, { recursive: true })
    supervisor = new ProcessSupervisor()

    if (process.platform === 'win32') {
      launcher = path.join(tempRoot, 'mock-acp.cmd')
      writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
    } else {
      launcher = path.join(tempRoot, 'mock-acp.sh')
      writeFileSync(
        launcher,
        `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`
      )
      chmodSync(launcher, 0o755)
    }
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function writeMockAgent(name: string, source: string): string {
    const scriptPath = path.join(tempRoot, `${name}.mjs`)
    writeFileSync(scriptPath, source)
    if (process.platform === 'win32') {
      const launcherPath = path.join(tempRoot, `${name}.cmd`)
      writeFileSync(launcherPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
      return launcherPath
    }
    const launcherPath = path.join(tempRoot, `${name}.sh`)
    writeFileSync(launcherPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
    chmodSync(launcherPath, 0o755)
    return launcherPath
  }

  const basicAgentBody = `
process.stdin.setEncoding('utf8')
let buffer = ''
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
function respondInitialize(message) {
  send({
    jsonrpc: '2.0',
    id: message.id,
    result: {
      protocolVersion: 1,
      agentInfo: { name: 'Test Agent', version: '1.0.0' },
      agentCapabilities: {},
      authMethods: []
    }
  })
}
function respondNewSession(message) {
  send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'test-session' } })
}
`

  it('initializes, creates a session, streams updates, and handles permission allow', async () => {
    const updates: unknown[] = []
    const permissionKinds: string[] = []
    const client = new AcpClient({
      processId: 'mock-acp',
      commandPath: launcher,
      cwd,
      supervisor,
      onPermissionRequest: async (request) => {
        permissionKinds.push(...request.options.map((option) => option.kind))
        return { outcome: { outcome: 'selected', optionId: 'allow' } }
      },
      onSessionUpdate: (notification) => {
        updates.push(notification)
      }
    })

    try {
      const init = await client.initialize({ timeoutMs: 5000 })
      expect(init.protocolVersion).toBe(1)
      expect(init.agentInfo?.name).toBe('Mock Agent')

      const session = await client.createSession(cwd, [], { timeoutMs: 5000 })
      expect(session.sessionId).toBe('mock-session')

      const result = await client.prompt(session.sessionId, 'hello', { timeoutMs: 5000 })
      expect(result.stopReason).toBe('end_turn')
      expect(permissionKinds).toEqual(['allow_once', 'reject_once'])

      const serialized = JSON.stringify(updates)
      expect(serialized).toContain('Reading...')
      expect(serialized).toContain('Allowed')
      expect(supervisor.list()).toHaveLength(1)
    } finally {
      await client.close()
    }

    expect(supervisor.list()).toHaveLength(0)
  })

  it('rejects permission by default when no handler is supplied', async () => {
    const updates: unknown[] = []
    const client = new AcpClient({
      processId: 'mock-acp-default',
      commandPath: launcher,
      cwd,
      supervisor,
      onSessionUpdate: (notification) => {
        updates.push(notification)
      }
    })

    try {
      await client.initialize({ timeoutMs: 5000 })
      const session = await client.createSession(cwd, [], { timeoutMs: 5000 })
      const result = await client.prompt(session.sessionId, 'hello', { timeoutMs: 5000 })
      expect(result.stopReason).toBe('end_turn')
      expect(JSON.stringify(updates)).toContain('Rejected')
    } finally {
      await client.close()
    }
  })

  it('cancels an in-flight prompt', async () => {
    const updates: unknown[] = []
    const client = new AcpClient({
      processId: 'mock-acp-cancel',
      commandPath: launcher,
      cwd,
      supervisor,
      onSessionUpdate: (notification) => {
        updates.push(notification)
      }
    })

    try {
      await client.initialize({ timeoutMs: 5000 })
      const session = await client.createSession(cwd, [], { timeoutMs: 5000 })

      const promptPromise = client.prompt(session.sessionId, 'slow task', { timeoutMs: 5000 })
      await new Promise((resolve) => setTimeout(resolve, 150))
      await client.cancel(session.sessionId)

      const result = await promptPromise
      expect(result.stopReason).toBe('cancelled')
      expect(JSON.stringify(updates)).toContain('Working')
    } finally {
      await client.close()
    }
  })

  it('probes handshake and session creation and reports capabilities', async () => {
    const result = await probeAcpConnection({
      commandPath: launcher,
      cwd,
      supervisor,
      timeoutMs: 5000
    })

    expect(result.ok).toBe(true)
    expect(result.protocolVersion).toBe(1)
    expect(result.agentName).toBe('Mock Agent')
    expect(result.agentVersion).toBe('1.2.3')
    expect(result.sessionCreated).toBe(true)
    expect(result.sessionId).toBe('mock-session')
    expect(result.configOptionNames).toEqual(['model'])
    expect(result.capabilities).toEqual(
      expect.arrayContaining(['Session resume', 'Session close', 'Session list', 'MCP over HTTP'])
    )
    expect(result.error).toBeNull()
    expect(typeof result.durationMs).toBe('number')
    expect(supervisor.list()).toHaveLength(0)
  })

  it('passes custom args and performs optional ACP authentication before creating a session', async () => {
    const client = new AcpClient({
      processId: 'mock-omp',
      commandPath: launcher,
      args: ['acp'],
      cwd,
      supervisor
    })

    try {
      const init = await client.initialize({ timeoutMs: 5000 })
      expect(init.authMethods?.map((method) => method.id)).toEqual(['agent'])

      await expect(client.createSession(cwd, [], { timeoutMs: 5000 })).rejects.toThrow(
        /authentication required/i
      )

      await client.authenticate('agent', { timeoutMs: 5000 })
      const session = await client.createSession(cwd, [], { timeoutMs: 5000 })
      expect(session.sessionId).toBe('mock-session')
    } finally {
      await client.close()
    }

    expect(supervisor.list()).toHaveLength(0)
  })

  it('auto-authenticates during the probe when the provider offers the configured method', async () => {
    const result = await probeAcpConnection({
      commandPath: launcher,
      args: ['acp'],
      autoAuthenticateMethodId: 'agent',
      cwd,
      supervisor,
      timeoutMs: 5000
    })

    expect(result.ok).toBe(true)
    expect(result.agentName).toBe('Mock Agent')
    expect(result.sessionCreated).toBe(true)
    expect(result.error).toBeNull()
    expect(supervisor.list()).toHaveLength(0)
  })

  it('reports a probe failure when the launcher cannot start', async () => {
    const result = await probeAcpConnection({
      commandPath: path.join(tempRoot, 'does-not-exist.cmd'),
      cwd,
      supervisor,
      timeoutMs: 3000
    })

    expect(result.ok).toBe(false)
    expect(result.sessionCreated).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('line-buffers stderr before redacting secrets split across chunks and flushes remainders on close', async () => {
    const splitLauncher = writeMockAgent(
      'split-stderr',
      `${basicAgentBody}
process.stderr.write('Bearer sec')
setTimeout(() => {
  process.stderr.write('ret-token\\n')
}, 40)
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') respondInitialize(message)
    if (message.method === 'session/new') respondNewSession(message)
  }
})
`
    )
    const stderrLines: string[] = []
    const client = new AcpClient({
      processId: 'split-stderr-client',
      commandPath: splitLauncher,
      cwd,
      supervisor,
      onStderr: (line) => stderrLines.push(line)
    })

    try {
      await client.initialize({ timeoutMs: 5000 })
      await expect
        .poll(() => stderrLines.length, { timeout: 3000 })
        .toBeGreaterThan(0)
      expect(stderrLines).toContain('Bearer [redacted]')
      expect(stderrLines.join('\n')).not.toContain('secret-token')
    } finally {
      await client.close()
    }

    const remainderLauncher = writeMockAgent(
      'remainder-stderr',
      `${basicAgentBody}
process.stderr.write('sk-abcdefghijklmnop')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') respondInitialize(message)
  }
})
`
    )
    const remainderLines: string[] = []
    const remainderClient = new AcpClient({
      processId: 'remainder-stderr-client',
      commandPath: remainderLauncher,
      cwd,
      supervisor,
      onStderr: (line) => remainderLines.push(line)
    })
    try {
      await remainderClient.initialize({ timeoutMs: 5000 })
    } finally {
      await remainderClient.close()
    }
    expect(remainderLines.join('\n')).toContain('[redacted-key]')
    expect(remainderLines.join('\n')).not.toContain('abcdefghijklmnop')
  })

  it('rejects an in-flight prompt when the agent process exits even if stdout stays open', async () => {
    const launcher = writeMockAgent(
      'grandchild-stdout',
      `import { spawn } from 'node:child_process'
if (process.env.PLACEWRIGHT_HOLD_STDOUT !== '1') {
  spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 900)'], {
    stdio: ['ignore', 'inherit', 'ignore'],
    windowsHide: true,
    env: { ...process.env, PLACEWRIGHT_HOLD_STDOUT: '1' }
  })
}
process.stdin.setEncoding('utf8')
let buffer = ''
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Grandchild Agent', version: '1.0.0' },
          agentCapabilities: {},
          authMethods: []
        }
      })
    } else if (message.method === 'session/new') {
      send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'grandchild-session' } })
    } else if (message.method === 'session/prompt') {
      process.exit(0)
    }
  }
})
`
    )
    const closedReasons: string[] = []
    const client = new AcpClient({
      processId: 'grandchild-client',
      commandPath: launcher,
      cwd,
      supervisor,
      onClosed: (reason) => closedReasons.push(reason)
    })
    try {
      await client.initialize({ timeoutMs: 5000 })
      const session = await client.createSession(cwd, [], { timeoutMs: 5000 })
      const startedAt = Date.now()
      await expect(
        client.prompt(session.sessionId, 'hang', { timeoutMs: 5000 })
      ).rejects.toThrow(/exited|closed|connection/i)
      expect(Date.now() - startedAt).toBeLessThan(2500)
      expect(client.isConnected).toBe(false)
      await expect.poll(() => closedReasons.length, { timeout: 2000 }).toBeGreaterThan(0)
    } finally {
      await client.close()
    }
  })

  it('uses one deadline across probe initialize, authenticate, and session creation', async () => {
    const launcher = writeMockAgent(
      'slow-probe',
      `process.stdin.setEncoding('utf8')
let buffer = ''
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    void (async () => {
      if (message.method === 'initialize') {
        await delay(80)
        send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Slow Agent', version: '1.0.0' },
            agentCapabilities: {},
            authMethods: []
          }
        })
      } else if (message.method === 'session/new') {
        await delay(80)
        send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'slow-session' } })
      }
    })()
  }
})
`
    )

    const result = await probeAcpConnection({
      commandPath: launcher,
      cwd,
      supervisor,
      timeoutMs: 140
    })

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/timed? ?out|abort/i)
    expect(result.durationMs).toBeLessThan(350)
    expect(supervisor.list()).toHaveLength(0)
  })

  it('includes redacted stderr diagnostics in probe failures', async () => {
    const launcher = writeMockAgent(
      'stderr-fail',
      `process.stderr.write('Bearer super-secret-token\\n')
setTimeout(() => process.exit(1), 40)
process.stdin.resume()
`
    )
    const result = await probeAcpConnection({
      commandPath: launcher,
      cwd,
      supervisor,
      timeoutMs: 3000
    })

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Agent stderr:/i)
    expect(result.error).toContain('Bearer [redacted]')
    expect(result.error).not.toContain('super-secret-token')
  })

  it('summarizes the fork session capability when advertised', () => {
    const capabilities = {
      loadSession: true,
      sessionCapabilities: { resume: {}, fork: {} }
    } as unknown as AgentCapabilities
    expect(summarizeCapabilities(capabilities)).toEqual(
      expect.arrayContaining(['Session load', 'Session resume', 'Session fork'])
    )
  })
})
