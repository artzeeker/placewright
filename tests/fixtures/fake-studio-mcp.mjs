import fs from 'node:fs'
import process from 'node:process'

if (process.env.FAKE_STUDIO_CRASH === '1') {
  console.error('fake mcp crash: simulated startup failure')
  process.exit(1)
}

const stateFile = process.env.FAKE_STUDIO_STATE_FILE
const minimal = process.env.FAKE_STUDIO_TOOL_SET === 'minimal'
const toolNames = minimal
  ? ['list_roblox_studios']
  : [
      'list_roblox_studios',
      'get_studio_state',
      'start_stop_play',
      'get_console_output',
      'screen_capture'
    ]
const tools = toolNames.map((name) => ({
  name,
  description: `Fake Studio tool ${name}`,
  inputSchema: { type: 'object', properties: {} }
}))

const TINY_PNG =
  process.env.FAKE_STUDIO_PNG ??
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  } catch {
    return {}
  }
}

function writeState(state) {
  try {
    fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8')
  } catch {
    // Ignore state write errors in the fixture.
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

function toolResult(id, text) {
  send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } })
}

function toolError(id, text) {
  send({
    jsonrpc: '2.0',
    id,
    result: { isError: true, content: [{ type: 'text', text }] }
  })
}

function studioFromState(state) {
  if (!state.studioOpen) return null
  const playing = Boolean(state.playing)
  return {
    id: 'studio-1',
    name: state.name ?? 'Neon Runners - Place1',
    mode: playing ? 'Play' : 'Edit',
    state: playing ? 'Running' : 'Stopped',
    persistedToCloud: false,
    placeId: '1234567',
    universeId: '7654321',
    file: state.file ?? 'C:\\fake\\place.rbxl'
  }
}

function handle(message) {
  if (!message || typeof message !== 'object') return

  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'FakeStudioMCP', version: '1.0.0' }
      }
    })
    return
  }
  if (message.method === 'notifications/initialized') {
    return
  }
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools } })
    return
  }
  if (message.method === 'tools/call') {
    const { name, arguments: args = {} } = message.params ?? {}
    const state = readState()
    if (name === 'list_roblox_studios') {
      const studio = studioFromState(state)
      toolResult(message.id, JSON.stringify({ studios: studio ? [studio] : [] }))
      return
    }
    if (!toolNames.includes(name)) {
      send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Unknown tool: ${String(name)}` }
      })
      return
    }
    const studio = studioFromState(state)
    if (!studio) {
      toolError(message.id, 'No active Roblox Studio instance is connected.')
      return
    }
    if (args.studio_id !== studio.id) {
      toolError(message.id, `Unknown studio_id: ${String(args.studio_id)}`)
      return
    }
    if (name === 'get_studio_state') {
      toolResult(
        message.id,
        JSON.stringify({
          studioId: studio.id,
          mode: studio.mode,
          state: studio.state,
          isPlaying: state.playing === true,
          datamodelTypes: state.playing ? ['Client', 'Server'] : []
        })
      )
      return
    }
    if (name === 'start_stop_play') {
      const next = { ...state, playing: Boolean(args.is_start) }
      writeState(next)
      toolResult(message.id, JSON.stringify({ ok: true, isPlaying: next.playing }))
      return
    }
    if (name === 'get_console_output') {
      toolResult(message.id, typeof state.consoleText === 'string' ? state.consoleText : '')
      return
    }
    if (name === 'screen_capture') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [
            { type: 'text', text: 'Captured screenshot' },
            { type: 'image', data: TINY_PNG, mimeType: 'image/png' }
          ]
        }
      })
    }
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += String(chunk)
  let newlineIndex
  while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newlineIndex).trim()
    buffer = buffer.slice(newlineIndex + 1)
    if (!line) continue
    try {
      handle(JSON.parse(line))
    } catch {
      // Ignore malformed input lines from malformed clients in tests.
    }
  }
})
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
