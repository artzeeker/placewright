import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AcpClient } from '../../src/main/acp/acpClient'
import { probeAcpConnection } from '../../src/main/acp/probeAcp'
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
})
