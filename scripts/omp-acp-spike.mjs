#!/usr/bin/env node
/**
 * Placewright ACP feasibility spike for omp (Oh My Pi).
 *
 * Launches the installed omp CLI as `omp acp`, performs ACP initialize,
 * uses omp's local "agent" authentication method when offered, creates a
 * session, and optionally sends a prompt. No model call happens without
 * --prompt.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { Readable, Writable } from 'node:stream'
import {
  PROTOCOL_VERSION,
  client,
  methods,
  ndJsonStream
} from '@agentclientprotocol/sdk'

function parseArgs(argv) {
  const options = {
    cwd: process.cwd(),
    prompt: null,
    timeoutMs: 30_000,
    verbose: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--cwd') options.cwd = path.resolve(argv[++index] ?? '')
    else if (arg === '--prompt') options.prompt = argv[++index] ?? ''
    else if (arg === '--timeout') options.timeoutMs = Number(argv[++index] ?? options.timeoutMs)
    else if (arg === '--verbose') options.verbose = true
    else if (arg === '--help' || arg === '-h') {
      console.log(`Placewright omp ACP spike

Options:
  --cwd <dir>       Session working directory (default: current directory)
  --prompt <text>   Send a prompt after the session is created (uses omp model config)
  --timeout <ms>    Request timeout in milliseconds (default: 30000)
  --verbose         Print omp stderr lines
  --help            Show this help`)
      process.exit(0)
    } else if (arg.startsWith('--')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(2)
    }
  }
  return options
}

function redact(text) {
  return String(text)
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+/gi, '$1 [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
}

function findOmp() {
  if (process.env.OMP_ACP_COMMAND) {
    const configured = path.resolve(process.env.OMP_ACP_COMMAND)
    return existsSync(configured) ? configured : null
  }

  const isWindows = process.platform === 'win32'
  const names = isWindows ? ['omp.exe', 'omp.cmd', 'omp.bat', 'omp'] : ['omp']
  const pathValue = process.env.PATH ?? process.env.Path ?? ''
  for (const rawEntry of pathValue.split(path.delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) continue
    for (const name of names) {
      const candidate = path.join(entry, name)
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return path.resolve(candidate)
      }
    }
  }

  if (isWindows && process.env.LOCALAPPDATA) {
    for (const name of ['omp.exe', 'omp.cmd', 'omp.bat']) {
      const candidate = path.join(process.env.LOCALAPPDATA, 'omp', name)
      if (existsSync(candidate)) {
        return path.resolve(candidate)
      }
    }
  }
  return null
}

function invocationFor(commandPath, args) {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(commandPath)) {
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `""${commandPath}" ${args.join(' ')}"`],
      windowsVerbatimArguments: true
    }
  }
  return { file: commandPath, args, windowsVerbatimArguments: false }
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
  } else {
    child.kill('SIGKILL')
  }
}

async function run(options) {
  const commandPath = findOmp()
  if (!commandPath) {
    throw new Error('omp launcher not found. Install omp or set OMP_ACP_COMMAND.')
  }
  if (!existsSync(options.cwd) || !statSync(options.cwd).isDirectory()) {
    throw new Error(`Session cwd is not a directory: ${options.cwd}`)
  }

  const invocation = invocationFor(commandPath, ['acp'])
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(invocation.file, invocation.args, {
    cwd: options.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments
  })
  if (!child.stdin || !child.stdout) {
    killTree(child)
    throw new Error('omp process did not expose stdio pipes.')
  }

  let stderr = ''
  const updateKinds = {}
  let assistantText = ''
  let permissionRequests = 0

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    const text = redact(String(chunk))
    stderr = `${stderr}${text}`.slice(-4000)
    if (options.verbose) {
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) console.error(`[omp] ${line.trim()}`)
      }
    }
  })

  const app = client({ name: 'Placewright omp spike' })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      permissionRequests += 1
      const allow = (params.options ?? []).find(
        (option) => option.kind === 'allow_once' || option.kind === 'allow_always'
      )
      return allow
        ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
        : { outcome: { outcome: 'cancelled' } }
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      const kind = params?.update?.sessionUpdate ?? 'unknown'
      updateKinds[kind] = (updateKinds[kind] ?? 0) + 1
      if (kind === 'agent_message_chunk') {
        const content = params.update.content
        if (content?.type === 'text' && typeof content.text === 'string') {
          assistantText += content.text
        }
      }
    })

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout)
  )
  const connection = app.connect(stream)
  const requestOptions = {
    cancellationSignal: AbortSignal.timeout(options.timeoutMs),
    stopWaitingOnCancel: true
  }

  let initialize = null
  let selectedAuthMethod = null
  let session = null
  let promptResult = null
  let error = null
  const startedAt = Date.now()

  try {
    initialize = await connection.agent.request(
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'placewright-omp-spike', version: '0.1.0' }
      },
      requestOptions
    )

    const authMethod = initialize.authMethods?.find((method) => method.id === 'agent')
    if (authMethod) {
      await connection.agent.request(
        methods.agent.authenticate,
        { methodId: authMethod.id },
        requestOptions
      )
      selectedAuthMethod = authMethod.id
    }

    session = await connection.agent.request(
      methods.agent.session.new,
      { cwd: options.cwd, mcpServers: [] },
      requestOptions
    )

    if (options.prompt) {
      promptResult = await connection.agent.request(
        methods.agent.session.prompt,
        {
          sessionId: session.sessionId,
          prompt: [{ type: 'text', text: options.prompt }]
        },
        { ...requestOptions, cancellationSignal: AbortSignal.timeout(120_000) }
      )
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  } finally {
    try {
      connection.close()
    } catch {
      // Already closed.
    }
    killTree(child)
  }

  return {
    ok: error === null,
    command: commandPath,
    cwd: options.cwd,
    durationMs: Date.now() - startedAt,
    protocolVersion: initialize?.protocolVersion ?? null,
    agentInfo: initialize?.agentInfo ?? null,
    authMethodIds: (initialize?.authMethods ?? []).map((method) => method.id),
    selectedAuthMethod,
    capabilities: initialize?.agentCapabilities ?? null,
    session: session
      ? {
          id: session.sessionId,
          configOptionIds: (session.configOptions ?? []).map((option) => option.id),
          modes: session.modes ?? null
        }
      : null,
    prompt: options.prompt
      ? {
          attempted: true,
          stopReason: promptResult?.stopReason ?? null,
          assistantText: assistantText.slice(0, 500),
          permissionRequests,
          updateKinds
        }
      : null,
    error,
    stderrTail: error ? stderr.split(/\r?\n/).filter(Boolean).slice(-3) : []
  }
}

const options = parseArgs(process.argv.slice(2))
try {
  const report = await run(options)
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.ok ? 0 : 1
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
