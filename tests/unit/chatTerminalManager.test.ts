import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatBackgroundCommandView } from '@shared/contracts'
import { AcpClient } from '../../src/main/acp/acpClient'
import {
  ChatTerminalManager,
  resolveSafeTerminalCwd
} from '../../src/main/chat/chatTerminalManager'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'

describe('ChatTerminalManager and ACP terminal integration', () => {
  let tempRoot: string
  let projectDir: string
  let supervisor: ProcessSupervisor
  let manager: ChatTerminalManager
  let snapshots: Array<{ sessionId: string; commands: ChatBackgroundCommandView[] }>

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-chat-term-'))
    projectDir = path.join(tempRoot, 'project')
    mkdirSync(projectDir, { recursive: true })
    supervisor = new ProcessSupervisor()
    snapshots = []
    manager = new ChatTerminalManager({
      supervisor,
      onSessionCommandsChanged: (sessionId, commands) => {
        snapshots.push({ sessionId, commands })
      }
    })
  })

  afterEach(async () => {
    await manager.disposeAll()
    await supervisor.terminateAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('rejects cwd escaping the project root', () => {
    const inside = resolveSafeTerminalCwd(projectDir, '.')
    expect(inside).toBe(path.resolve(projectDir))
    expect(() => resolveSafeTerminalCwd(projectDir, path.join(tempRoot, 'outside'))).toThrow(
      /escapes project root/
    )
    expect(() => resolveSafeTerminalCwd(projectDir, '../outside')).toThrow(/escapes project root/)
  })

  it('captures output, waits for exit, and truncates from the beginning when over limit', async () => {
    const { terminalId } = manager.create({
      sessionId: 'sess-1',
      projectRoot: projectDir,
      command: process.execPath,
      args: ['-e', 'process.stdout.write("START-" + "x".repeat(2000) + "-END")'],
      outputByteLimit: 1024,
      source: 'direct-api'
    })

    const exitStatus = await manager.waitForExit('sess-1', terminalId)
    expect(exitStatus.exitCode).toBe(0)

    const out = manager.getOutput('sess-1', terminalId)
    expect(out.truncated).toBe(true)
    expect(out.output.endsWith('-END')).toBe(true)
    expect(out.output.includes('START-')).toBe(false)
    expect(snapshots.length).toBeGreaterThanOrEqual(2)
  })

  it('kills a running background command and allows dismissing it after exit', async () => {
    const { terminalId } = manager.create({
      sessionId: 'sess-bg',
      projectRoot: projectDir,
      command: process.execPath,
      args: ['-e', 'console.log("alive"); setInterval(() => {}, 1000)'],
      source: 'direct-api'
    })

    expect(manager.list('sess-bg')[0]?.status).toBe('running')
    expect(() => manager.dismiss('sess-bg', terminalId)).toThrow(/Stop the command/)

    await manager.kill('sess-bg', terminalId)
    const listed = manager.list('sess-bg')
    expect(listed[0]?.status).toBe('killed')
    expect(supervisor.list()).toHaveLength(0)

    manager.dismiss('sess-bg', terminalId)
    expect(manager.list('sess-bg')).toHaveLength(0)
  })

  it('supports ACP client terminal/create -> output -> wait_for_exit -> release round-trip', async () => {
    const agentScript = path.join(tempRoot, 'term-agent.mjs')
    writeFileSync(
      agentScript,
      `
let buf = ''
let reqId = 1
const pending = new Map()
function send(m) { process.stdout.write(JSON.stringify(m) + '\\n') }
function req(method, params) {
  return new Promise((resolve, reject) => {
    const id = reqId++
    pending.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let idx
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
      continue
    }
    if (msg.method === 'initialize') {
      const hasTerm = msg.params?.clientCapabilities?.terminal === true
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'TermMock', version: '1.0.0' },
          agentCapabilities: {},
          authMethods: [],
          _meta: { hasTerm }
        }
      })
    } else if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-term' } })
    } else if (msg.method === 'session/prompt') {
      void (async () => {
        const created = await req('terminal/create', {
          sessionId: 's-term',
          command: process.execPath,
          args: ['-e', 'console.log("acp-term-ok")']
        })
        await req('terminal/wait_for_exit', {
          sessionId: 's-term',
          terminalId: created.terminalId
        })
        const out = await req('terminal/output', {
          sessionId: 's-term',
          terminalId: created.terminalId
        })
        await req('terminal/release', {
          sessionId: 's-term',
          terminalId: created.terminalId
        })
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 's-term',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: out.output.trim() } }
          }
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      })()
    }
  }
})
`
    )
    let launcher: string
    if (process.platform === 'win32') {
      launcher = path.join(tempRoot, 'term-agent.cmd')
      writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${agentScript}" %*\r\n`)
    } else {
      launcher = path.join(tempRoot, 'term-agent.sh')
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${agentScript}" "$@"\n`)
      chmodSync(launcher, 0o755)
    }

    const texts: string[] = []
    const client = new AcpClient({
      processId: 'acp-term-test',
      commandPath: launcher,
      cwd: projectDir,
      supervisor,
      terminalHandler: {
        create: async (params) =>
          manager.create({
            sessionId: 's-acp',
            projectRoot: projectDir,
            command: params.command,
            args: params.args,
            env: params.env,
            cwd: params.cwd,
            outputByteLimit: params.outputByteLimit,
            source: 'acp-terminal'
          }),
        output: async (params) => manager.getOutput('s-acp', params.terminalId),
        waitForExit: async (params, signal) =>
          manager.waitForExit('s-acp', params.terminalId, signal),
        kill: async (params) => {
          await manager.kill('s-acp', params.terminalId)
          return {}
        },
        release: async (params) => {
          await manager.release('s-acp', params.terminalId)
          return {}
        }
      },
      onSessionUpdate: (notification) => {
        const update = notification.update as { sessionUpdate?: string; content?: { text?: string } }
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
          texts.push(update.content.text)
        }
      }
    })

    try {
      const init = await client.initialize({ timeoutMs: 5000 })
      expect((init as { _meta?: { hasTerm?: boolean } })._meta?.hasTerm).toBe(true)
      await client.createSession(projectDir, [], { timeoutMs: 5000 })
      const res = await client.prompt('s-term', 'run', { timeoutMs: 5000 })
      expect(res.stopReason).toBe('end_turn')
      expect(texts.join('')).toBe('acp-term-ok')
      expect(manager.list('s-acp')).toHaveLength(0)
    } finally {
      await client.close()
    }
  })

})
