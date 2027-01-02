import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

let buffer = ''
let nextRequestId = 1000
let activeCancelledPrompt = null
const pendingRequests = new Map()
const isOmp = process.argv.includes('acp') && !process.argv.includes('--profile')
let authenticated = !isOmp
let lastSessionMcpServers = []

if (process.argv.includes('--version')) {
  console.log('1.2.3')
  process.exit(0)
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendUpdate(sessionId, update) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update }
  })
}

function sendRequest(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++
    pendingRequests.set(id, (msg) => {
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

async function handlePrompt(message) {
  const { sessionId, prompt } = message.params
  const text = prompt?.[0]?.text ?? ''

  if (text.startsWith('tasks-and-bg')) {
    sendUpdate(sessionId, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read workspace files', status: 'completed', priority: 'low' },
        { content: 'Apply code patch', status: 'completed', priority: 'medium' },
        { content: 'Wait for watcher', status: 'in_progress', priority: 'high' }
      ]
    })
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Running background watcher.' }
    })
    const created = await sendRequest('terminal/create', {
      sessionId,
      command: process.execPath,
      args: ['-e', 'console.log("bg-ready"); setInterval(() => {}, 1000)']
    })
    await sendRequest('terminal/wait_for_exit', {
      sessionId,
      terminalId: created.terminalId
    })
    await sendRequest('terminal/release', {
      sessionId,
      terminalId: created.terminalId
    })
    sendUpdate(sessionId, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'Read workspace files', status: 'completed', priority: 'low' },
        { content: 'Apply code patch', status: 'completed', priority: 'medium' },
        { content: 'Wait for watcher', status: 'completed', priority: 'high' }
      ]
    })
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ' Watcher stopped.' }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.startsWith('echo-mcp')) {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: JSON.stringify(lastSessionMcpServers) }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.startsWith('fail-auth')) {
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: {
        code: -32603,
        message:
          'Internal error: turn failed: Authentication Fails, Your api key: ****1234 is invalid'
      }
    })
    return
  }

  if (text.includes('Generate a concise chat title')) {
    const userExcerpt = text.split('User message:')[1] ?? ''
    const title = userExcerpt.includes('hello agent')
      ? 'Agent Greeting & Test'
      : userExcerpt.includes('markdown')
        ? 'Markdown Formatting Guide'
        : userExcerpt.includes('rich-media')
          ? 'Rich Media Preview'
          : userExcerpt.includes('tasks-and-bg')
            ? 'Tasks & Background Test'
            : userExcerpt.includes('run command')
            ? 'Command Permission Check'
            : userExcerpt.includes('slow task')
              ? 'Background Task Test'
              : 'Project Assistant Chat'
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: title }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.startsWith('rich-media')) {
    const samplePngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const previewFileUrl = pathToFileURL(path.join(process.cwd(), 'preview.png')).toString()
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-rm-1',
      title: 'Inspect preview',
      name: 'read_file',
      kind: 'read',
      status: 'completed',
      rawInput: { path: 'src/init.luau' }
    })
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-rm-2',
      title: 'Check asset',
      name: 'read_file',
      kind: 'read',
      status: 'completed',
      rawInput: { path: 'preview.png' },
      content: [{ type: 'content', content: { type: 'image', data: samplePngBase64, mimeType: 'image/png' } }]
    })
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: [
          'Here is the preview:',
          '',
          '![Preview](preview.png)',
          '',
          `![AbsPreview](${previewFileUrl})`,
          '',
          `![InlinePreview](data:image/png;base64,${samplePngBase64})`,
          '',
          '> [!TIP] Press Edit to inspect',
          '',
          'See [init.luau](src/init.luau#L2) for details.'
        ].join('\n')
      }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.startsWith('markdown')) {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: '**Bold** answer with `inline` code:\n\n- one\n- two\n\n```lua\nprint("hi")\n```'
      }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.includes('Draft a concise Conventional Commit message')) {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: '```\nfeat(scene): update starter layout and scripts\n\n- Sync latest workspace changes\n```'
      }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.includes('ROBLUE_PROCEDURAL_3D_REQUEST') && text.includes('REPAIR_TEST')) {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: '```js\nfunction build(ctx, p) { throw new Error("intentional syntax fault"); }\n```'
      }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (
    text.includes('ROBLUE_PROCEDURAL_3D_REQUEST') ||
    text.includes('ROBLUE_PROCEDURAL_3D_REPAIR') ||
    text.includes('ROBLUE_PROCEDURAL_3D_REFINE')
  ) {
    const heightDefault = text.includes('REFINE') ? 4.5 : 3.2
    const code = [
      'const params = [',
      `  { key: 'height', label: 'Height (studs)', type: 'number', default: ${heightDefault}, min: 1.5, max: 8, step: 0.25 },`,
      "  { key: 'color', label: 'Body Color', type: 'color', default: '#b8763e' },",
      "  { key: 'metalCap', label: 'Metal Cap', type: 'boolean', default: true }",
      '];',
      'function build(ctx, p) {',
      "  const woodMat = ctx.material({ texture: ctx.texture('woodPlanks', { color: p.color, scale: 4, roughness: 0.72 }) });",
      "  const metalMat = ctx.material({ color: '#c4cdd6', roughness: 0.28, metalness: 0.9 });",
      "  ctx.part('BarrelBody', ctx.lathe([[0.8, 0], [1.05, p.height * 0.5], [0.8, p.height]], 14), woodMat);",
      '  if (p.metalCap) {',
      "    ctx.part('TopRim', ctx.torus(0.84, 0.09, 8, 16), metalMat, { pos: [0, p.height * 0.85, 0] });",
      '  }',
      '}'
    ].join('\n')
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '```js\n' + code + '\n```' }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  if (text.startsWith('edit-files')) {
    const cwd = process.cwd()
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true })
    fs.writeFileSync(
      path.join(cwd, 'src', 'init.luau'),
      'local version = 2\nprint(version)\n'
    )
    fs.writeFileSync(
      path.join(cwd, 'local-edit.luau'),
      '-- agent overwrote\nlocal value = 20\n'
    )
    fs.writeFileSync(path.join(cwd, 'notes.luau'), '-- added by agent\n')
    fs.rmSync(path.join(cwd, 'obsolete.luau'), { force: true })
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Files updated.' }
    })
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { stopReason: 'end_turn' }
    })
    return
  }

  sendUpdate(sessionId, {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Checking the request.' }
  })

  sendUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Reading...' }
  })

  if (text.startsWith('slow')) {
    activeCancelledPrompt = message.id
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Working' }
    })
    return
  }

  const requestId = nextRequestId++

  sendUpdate(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: 'tool-1',
    title: 'Run test command',
    name: 'shell',
    kind: 'execute',
    status: 'pending',
    rawInput: { command: 'echo hello' }
  })

  const answer = new Promise((resolve) => {
    pendingRequests.set(requestId, resolve)
  })

  send({
    jsonrpc: '2.0',
    id: requestId,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { toolCallId: 'tool-1' },
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
      ]
    }
  })

  const response = await answer
  const allowed =
    response.result?.outcome?.outcome === 'selected' &&
    response.result?.outcome?.optionId === 'allow'

  sendUpdate(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool-1',
    status: 'in_progress'
  })

  if (allowed) {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'completed',
      rawOutput: { ok: true, output: 'hello' },
      content: [{ type: 'content', content: { type: 'text', text: 'hello from tool' } }]
    })
  } else {
    sendUpdate(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-1',
      status: 'failed',
      rawOutput: { ok: false, error: 'Permission denied' }
    })
  }

  sendUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: allowed ? ' Allowed' : ' Rejected' }
  })
  sendUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: allowed ? '!' : '.' }
  })

  send({
    jsonrpc: '2.0',
    id: message.id,
    result: { stopReason: 'end_turn' }
  })
}

async function handleMessage(message) {
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Mock Agent', version: '1.2.3' },
        agentCapabilities: {
          sessionCapabilities: { resume: {}, close: {}, list: {} },
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          mcpCapabilities: { http: true }
        },
        authMethods: [
          {
            id: 'agent',
            name: 'Use existing local credentials',
            description: 'Mock local credentials'
          }
        ]
      }
    })
    return
  }

  if (message.method === 'authenticate') {
    authenticated = true
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }

  if (
    (message.method === 'session/new' || message.method === 'session/prompt') &&
    !authenticated
  ) {
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32000, message: 'Authentication required' }
    })
    return
  }

  if (message.method === 'session/new') {
    lastSessionMcpServers = Array.isArray(message.params?.mcpServers)
      ? message.params.mcpServers
      : []
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        sessionId: 'mock-session',
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            currentValue: 'mock-model',
            options: [{ value: 'mock-model', name: 'Mock Model' }]
          }
        ]
      }
    })
    setTimeout(() => {
      sendUpdate('mock-session', {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          {
            name: 'explain',
            description: 'Explain selected code',
            input: { hint: 'file or symbol' }
          }
        ]
      })
    }, 0)
    return
  }

  if (message.method === 'session/load' || message.method === 'session/resume') {
    lastSessionMcpServers = Array.isArray(message.params?.mcpServers)
      ? message.params.mcpServers
      : []
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { configOptions: [] }
    })
    return
  }

  if (message.method === 'session/set_config_option') {
    const value = String(message.params?.value ?? 'mock-model')
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            type: 'select',
            currentValue: value,
            options: [
              { value: 'mock-model', name: 'Mock Model' },
              ...(value !== 'mock-model' ? [{ value, name: value }] : [])
            ]
          }
        ]
      }
    })
    return
  }

  if (message.method === 'session/prompt') {
    await handlePrompt(message)
    return
  }

  if (message.method === 'session/cancel') {
    if (activeCancelledPrompt !== null) {
      send({
        jsonrpc: '2.0',
        id: activeCancelledPrompt,
        result: { stopReason: 'cancelled' }
      })
      activeCancelledPrompt = null
    }
    return
  }

  if (message.id !== undefined && pendingRequests.has(message.id)) {
    const resolve = pendingRequests.get(message.id)
    pendingRequests.delete(message.id)
    resolve(message)
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newlineIndex
  while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newlineIndex).trim()
    buffer = buffer.slice(newlineIndex + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    void handleMessage(message)
  }
})

process.stdin.on('end', () => {
  process.exit(0)
})
