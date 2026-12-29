import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_IDS } from '@shared/contracts'
import { AgentService } from '../../src/main/agents/agentService'
import { DirectApiClient } from '../../src/main/agents/directApiClient'
import { discoverDirectApiModels } from '../../src/main/agents/directApiModels'

function sseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(encoder.encode(`${ev}\n\n`))
      }
      controller.close()
    }
  })
}

describe('DirectApiClient & Built-in API Agent', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-direct-api-'))
    writeFileSync(path.join(tempRoot, 'hello.luau'), 'print("hi")\n', 'utf8')
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('streams OpenAI-compatible reasoning/text, executes approved workspace tools, and blocks path traversal', async () => {
    let callIdx = 0
    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      callIdx += 1
      if (callIdx === 1) {
        return new Response(
          sseStream([
            'data: {"choices":[{"delta":{"reasoning_content":"Checking file..."}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc1","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.luau\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"tc2","function":{"name":"read_file","arguments":"{\\"path\\":\\"../secret.txt\\"}"}}]}}]}',
            'data: [DONE]'
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; tool_call_id?: string; content?: string }>
      }
      const tool1 = body.messages.find((m) => m.tool_call_id === 'tc1')
      const tool2 = body.messages.find((m) => m.tool_call_id === 'tc2')
      expect(tool1?.content).toContain('print("hi")')
      expect(tool2?.content).toMatch(/escapes workspace root/i)
      return new Response(
        sseStream([
          'data: {"choices":[{"delta":{"content":"Done reading hello.luau"}}]}',
          'data: [DONE]'
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    })

    const updates: Array<Record<string, unknown>> = []
    const client = new DirectApiClient({
      processId: 'test-openai',
      provider: 'openai',
      apiKey: 'sk-test-key',
      cwd: tempRoot,
      fetchFn: mockFetch,
      allowTools: true,
      onPermissionRequest: async () => ({
        outcome: { outcome: 'selected', optionId: 'allow_once' }
      }),
      onSessionUpdate: (n) => updates.push(n.update as unknown as Record<string, unknown>)
    })

    await client.initialize()
    const session = await client.createSession(tempRoot, [])
    const result = await client.prompt(session.sessionId, 'Read hello.luau')
    expect(result.stopReason).toBe('end_turn')
    expect(updates.some((u) => u.sessionUpdate === 'agent_thought_chunk')).toBe(true)
    expect(
      updates
        .filter((u) => u.sessionUpdate === 'agent_message_chunk')
        .map((u) => (u.content as { text?: string })?.text ?? '')
        .join('')
    ).toContain('Done reading hello.luau')
    await client.close()
  })

  it('denies tool execution when permission request is rejected', async () => {
    let callIdx = 0
    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      callIdx += 1
      if (callIdx === 1) {
        return new Response(
          sseStream([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tcw","function":{"name":"write_file","arguments":"{\\"path\\":\\"blocked.txt\\",\\"content\\":\\"nope\\"}"}}]}}]}',
            'data: [DONE]'
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ tool_call_id?: string; content?: string }>
      }
      expect(body.messages.find((m) => m.tool_call_id === 'tcw')?.content).toMatch(
        /rejected/i
      )
      return new Response(
        sseStream(['data: {"choices":[{"delta":{"content":"Cancelled write."}}]}', 'data: [DONE]']),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    })

    const client = new DirectApiClient({
      processId: 'test-reject',
      provider: 'deepseek',
      apiKey: 'sk-test',
      cwd: tempRoot,
      fetchFn: mockFetch,
      onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } })
    })
    const session = await client.createSession(tempRoot, [])
    await client.prompt(session.sessionId, 'Write blocked.txt')
    expect(existsSync(path.join(tempRoot, 'blocked.txt'))).toBe(false)
    expect(readFileSync(path.join(tempRoot, 'hello.luau'), 'utf8')).toContain('hi')
  })

  it('streams Anthropic SSE text and tool_use blocks', async () => {
    let callIdx = 0
    const mockFetch: typeof fetch = vi.fn(async () => {
      callIdx += 1
      if (callIdx === 1) {
        return new Response(
          sseStream([
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file"}}',
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.luau\\"}"}}'
          ]),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      return new Response(
        sseStream([
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Anthropic ok"}}'
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    })

    const chunks: string[] = []
    const client = new DirectApiClient({
      processId: 'test-anthropic',
      provider: 'anthropic',
      apiKey: 'sk-ant-test',
      cwd: tempRoot,
      fetchFn: mockFetch,
      onPermissionRequest: async () => ({
        outcome: { outcome: 'selected', optionId: 'allow_once' }
      }),
      onSessionUpdate: (n) => {
        const u = n.update as unknown as { sessionUpdate?: string; content?: { text?: string } }
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
          chunks.push(u.content.text)
        }
      }
    })
    const session = await client.createSession(tempRoot, [])
    await client.prompt(session.sessionId, 'Check hello.luau')
    expect(chunks.join('')).toBe('Anthropic ok')
  })

  it('discovers models from /models endpoint and falls back to curated list on error', async () => {
    const okFetch: typeof fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'deepseek-chat', name: 'DeepSeek Chat' },
            { id: 'deepseek-custom', name: 'DeepSeek Custom' }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    const discovered = await discoverDirectApiModels('deepseek', 'sk-x', undefined, undefined, okFetch)
    expect(discovered.models.map((m) => m.value)).toEqual(['deepseek-chat', 'deepseek-custom'])
    expect(discovered.defaultModel).toBe('deepseek-chat')

    const failFetch: typeof fetch = vi.fn(async () => {
      throw new Error('network down')
    })
    const fallback = await discoverDirectApiModels('openai', 'sk-x', undefined, 'my-model', failFetch)
    expect(fallback.defaultModel).toBe('my-model')
    expect(fallback.models.some((m) => m.value === 'my-model')).toBe(true)
    expect(fallback.models.some((m) => m.value === 'gpt-4.1')).toBe(true)
  })

  it('registers builtin:direct-api in AgentService detect() and detectAll() when status callback is provided', async () => {
    const service = new AgentService({
      detectors: {},
      getDirectApiStatus: () => ({
        ready: true,
        providerName: 'DeepSeek',
        model: 'deepseek-chat',
        message: null
      })
    })
    const single = await service.detect(AGENT_IDS.directApi, '')
    expect(single).toMatchObject({
      id: AGENT_IDS.directApi,
      status: 'ready',
      commandPath: 'builtin://direct-api',
      version: 'deepseek-chat'
    })
    const all = await service.detectAll({})
    expect(all.some((a) => a.id === AGENT_IDS.directApi && a.status === 'ready')).toBe(true)
    expect(service.listProviders().some((p) => p.id === AGENT_IDS.directApi)).toBe(true)
  })

  it('sends multimodal image_url blocks to OpenAI-compatible providers when images are supplied', async () => {
    let capturedBody: { messages?: Array<{ role: string; content: unknown }> } = {}
    const mockFetch: typeof fetch = vi.fn(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: unknown }>
      }
      return new Response(
        sseStream([
          'data: {"choices":[{"delta":{"content":"LOOKS_GOOD"}}]}',
          'data: [DONE]'
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    })

    const chunks: string[] = []
    const client = new DirectApiClient({
      processId: 'test-vision',
      provider: 'openai',
      apiKey: 'sk-test-key',
      cwd: tempRoot,
      fetchFn: mockFetch,
      allowTools: false,
      onSessionUpdate: (n) => {
        const update = n.update as unknown as {
          sessionUpdate?: string
          content?: { text?: string }
        }
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.text) {
          chunks.push(update.content.text)
        }
      }
    })

    await client.initialize()
    const session = await client.createSession(tempRoot, [])
    await client.prompt(session.sessionId, 'Inspect this asset', {
      images: [{ angle: 'iso', dataUrl: 'data:image/png;base64,AAAA' } as never]
    })

    expect(chunks.join('')).toBe('LOOKS_GOOD')
    const messages = (capturedBody?.messages ?? []) as Array<{
      role: string
      content: unknown
    }>
    const userMsg = messages.find((m) => m.role === 'user')
    expect(Array.isArray(userMsg?.content)).toBe(true)
    expect(userMsg?.content).toEqual([
      { type: 'text', text: 'Inspect this asset' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
    ])
  })
})
