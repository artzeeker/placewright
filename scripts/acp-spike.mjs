#!/usr/bin/env node
/**
 * Placewright P0 ACP feasibility spike.
 *
 * Launches the installed DeepSeek Harness ACP profile over stdio, performs the
 * initialize handshake and creates a session. Optionally sends a prompt
 * (--prompt) to observe streaming updates and permission requests.
 *
 * Usage:
 *   node scripts/acp-spike.mjs
 *   node scripts/acp-spike.mjs --prompt "Reply with OK" --permission allow
 *   node scripts/acp-spike.mjs --cwd C:\path\to\project --json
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
    timeoutMs: 20_000,
    permission: 'reject',
    model: null,
    json: false,
    verbose: false
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case '--cwd':
        options.cwd = path.resolve(argv[++index] ?? '')
        break
      case '--prompt':
        options.prompt = argv[++index] ?? ''
        break
      case '--timeout':
        options.timeoutMs = Number(argv[++index] ?? options.timeoutMs)
        break
      case '--permission':
        options.permission = argv[++index] === 'allow' ? 'allow' : 'reject'
        break
      case '--model':
        options.model = argv[++index] ?? null
        break
      case '--json':
        options.json = true
        break
      case '--verbose':
        options.verbose = true
        break
      case '--help':
      case '-h':
        printHelp()
        process.exit(0)
      default:
        if (arg.startsWith('--')) {
          console.error(`Unknown option: ${arg}`)
          process.exit(2)
        }
    }
  }

  return options
}

function printHelp() {
  console.log(`Placewright ACP spike

Options:
  --cwd <dir>           Working directory for the ACP session (default: current directory)
  --prompt <text>       Send a prompt after creating the session (uses model quota)
  --permission <mode>   allow | reject for permission requests (default: reject)
  --model <value>       Optional ACP model config value for session/new
  --timeout <ms>        Request timeout in milliseconds (default: 20000)
  --json                Print JSON only
  --verbose             Print agent stderr lines
  --help                Show this help`)
}

function redact(text) {
  return String(text)
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+/gi, '$1 [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
}

function findOnPath(env) {
  const pathValue = env.PATH ?? env.Path ?? ''
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const names =
    process.platform === 'win32' ? ['dsh.cmd', 'dsh.exe', 'dsh.bat', 'dsh'] : ['dsh']
  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) continue
    for (const name of names) {
      const candidate = path.join(entry, name)
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate
      }
    }
  }
  return null
}

function findLauncher() {
  if (process.env.DSH_ACP_COMMAND) {
    const configured = path.resolve(process.env.DSH_ACP_COMMAND)
    if (existsSync(configured)) {
      return configured
    }
    return null
  }

  const fromPath = findOnPath(process.env)
  if (fromPath) {
    return path.resolve(fromPath)
  }

  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) {
    const fallback = path.join(
      localAppData,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'cli',
      'bin',
      'dsh.cmd'
    )
    if (existsSync(fallback)) {
      return fallback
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
  if (!child || child.exitCode !== null) {
    return
  }
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
  } else {
    child.kill('SIGKILL')
  }
}

function waitForSpawn(child) {
  return new Promise((resolve, reject) => {
    if (child.pid) {
      resolve()
      return
    }
    child.once('spawn', resolve)
    child.once('error', reject)
  })
}

async function run(options) {
  const commandPath = findLauncher()
  if (!commandPath) {
    throw new Error(
      'DeepSeek Harness launcher not found. Set DSH_ACP_COMMAND or install DeepSeek Harness.'
    )
  }
  if (!existsSync(options.cwd) || !statSync(options.cwd).isDirectory()) {
    throw new Error(`Session cwd is not a directory: ${options.cwd}`)
  }

  const invocation = invocationFor(commandPath, ['--profile', 'acp'])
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
    throw new Error('Agent process did not expose stdio pipes.')
  }

  let stderr = ''
  const updateKinds = {}
  let permissionRequests = 0
  let selectedPermission = null
  let stderrLineHandler = null

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    const text = String(chunk)
    stderr = redact(`${stderr}${text}`).slice(-4000)
    if (options.verbose && stderrLineHandler) {
      stderrLineHandler(text)
    }
  })

  const permissionMode = options.permission
  const app = client({ name: 'Placewright ACP spike' })
    .onRequest(methods.client.session.requestPermission, async ({ params }) => {
      permissionRequests += 1
      const wanted =
        permissionMode === 'allow'
          ? ['allow_once', 'allow_always']
          : ['reject_once', 'reject_always']
      const picked = wanted
        .map((kind) => (params.options ?? []).find((option) => option.kind === kind))
        .find(Boolean)
      selectedPermission = picked?.kind ?? 'cancelled'
      if (picked) {
        return { outcome: { outcome: 'selected', optionId: picked.optionId } }
      }
      return { outcome: { outcome: 'cancelled' } }
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      const kind = params?.update?.sessionUpdate ?? 'unknown'
      updateKinds[kind] = (updateKinds[kind] ?? 0) + 1
    })

  stderrLineHandler = (text) => {
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) {
        console.error(`[dsh] ${redact(line.trim())}`)
      }
    }
  }

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout)
  )
  const connection = app.connect(stream)

  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${options.timeoutMs}ms`))
    }, options.timeoutMs)
  })

  const requestOptions = {
    cancellationSignal: AbortSignal.timeout(options.timeoutMs),
    stopWaitingOnCancel: true
  }

  let initialize = null
  let session = null
  let promptResult = null
  let error = null

  try {
    await waitForSpawn(child)
    initialize = await Promise.race([
      connection.agent.request(
        methods.agent.initialize,
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'placewright-acp-spike', version: '0.1.0' }
        },
        requestOptions
      ),
      timeout
    ])

    const sessionRequest = { cwd: options.cwd, mcpServers: [] }
    if (options.model) {
      sessionRequest.configOptions = [{ configId: 'model', value: options.model }]
    }

    session = await Promise.race([
      connection.agent.request(methods.agent.session.new, sessionRequest, requestOptions),
      timeout
    ])

    if (options.prompt) {
      promptResult = await Promise.race([
        connection.agent.request(
          methods.agent.session.prompt,
          {
            sessionId: session.sessionId,
            prompt: [{ type: 'text', text: options.prompt }]
          },
          requestOptions
        ),
        timeout
      ])
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
    try {
      connection.close()
    } catch {
      // Connection may already be closed by the agent exiting.
    }
    killTree(child)
  }

  const modelOption = (session?.configOptions ?? []).find((option) => option.id === 'model')

  return {
    ok: error === null,
    command: commandPath,
    cwd: options.cwd,
    protocolVersion: initialize?.protocolVersion ?? null,
    agentInfo: initialize?.agentInfo ?? null,
    authMethodCount: initialize?.authMethods?.length ?? 0,
    capabilities: initialize?.agentCapabilities ?? null,
    session: session
      ? {
          id: session.sessionId ?? null,
          configOptionIds: (session.configOptions ?? []).map((option) => option.id),
          modelCurrentValue: modelOption?.currentValue ?? null
        }
      : null,
    prompt: options.prompt
      ? {
          attempted: true,
          stopReason: promptResult?.stopReason ?? null,
          permissionRequests,
          selectedPermission,
          updateKinds
        }
      : null,
    error,
    stderrTail: error ? stderr.split(/\r?\n/).filter(Boolean).slice(-4) : []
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
