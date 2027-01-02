import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatService } from '../../src/main/chat/chatService'
import { AppDatabase } from '../../src/main/database/database'
import { ChatRepository } from '../../src/main/database/chatRepository'
import { Logger } from '../../src/main/logging/logger'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import type { Project } from '@shared/contracts'
import type { ProjectService } from '../../src/main/projects/projectService'
import type { SettingsService } from '../../src/main/settings/settingsService'
import type { AgentService } from '../../src/main/agents/agentService'

describe('ChatService media IPC & tool location inference', () => {
  let tempRoot: string
  let projectDir: string
  let outsideDir: string
  let snapshotRoot: string
  let database: AppDatabase
  let chatService: ChatService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-chat-media-'))
    projectDir = path.join(tempRoot, 'project')
    outsideDir = path.join(tempRoot, 'outside')
    snapshotRoot = path.join(tempRoot, 'snapshots')
    mkdirSync(path.join(projectDir, 'media'), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    mkdirSync(snapshotRoot, { recursive: true })

    writeFileSync(path.join(projectDir, 'media', 'shot.png'), Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]))
    writeFileSync(path.join(projectDir, 'media', 'clip.mp4'), Buffer.from('fake-mp4-bytes'))
    writeFileSync(path.join(projectDir, 'media', 'sfx.wav'), Buffer.from('fake-wav-bytes'))
    writeFileSync(path.join(projectDir, 'media', 'note.txt'), 'not media', 'utf8')
    writeFileSync(path.join(outsideDir, 'secret.png'), Buffer.from([137, 80, 78, 71]))

    database = new AppDatabase(path.join(tempRoot, 'roblue.db'))
    const repository = new ChatRepository(database.connection)
    const project: Project = {
      id: 'p1',
      name: 'Demo',
      path: projectDir,
      exists: true,
      isGitRepo: false,
      lastOpenedAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    } as Project
    const projectService = {
      findById: (id: string) => (id === 'p1' ? project : null)
    } as unknown as ProjectService

    chatService = new ChatService({
      repository,
      projectService,
      settingsService: {} as SettingsService,
      agents: {} as AgentService,
      supervisor: new ProcessSupervisor(),
      logger: new Logger(path.join(tempRoot, 'logs')),
      emitEvent: () => undefined,
      snapshotRoot
    })
  })

  afterEach(() => {
    database.close()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('reads allowed image, video, and audio files inside the project root and via file:// URL', async () => {
    const img = await chatService.readChatMedia('p1', 'media/shot.png')
    expect(img).toMatchObject({ kind: 'image', mimeType: 'image/png', fileName: 'shot.png', size: 8 })
    expect(img.bytes).toBeInstanceOf(Uint8Array)

    const vid = await chatService.readChatMedia('p1', 'media/clip.mp4?t=1#frag')
    expect(vid).toMatchObject({ kind: 'video', mimeType: 'video/mp4', fileName: 'clip.mp4' })

    const aud = await chatService.readChatMedia('p1', pathToFileURL(path.join(projectDir, 'media', 'sfx.wav')).href)
    expect(aud).toMatchObject({ kind: 'audio', mimeType: 'audio/wav', fileName: 'sfx.wav' })
  })

  it('blocks traversal, disallowed extensions, and symlinks pointing outside allowed roots', async () => {
    await expect(chatService.readChatMedia('p1', '../outside/secret.png')).rejects.toThrow(/outside/i)
    await expect(
      chatService.readChatMedia('p1', path.join(outsideDir, 'secret.png'))
    ).rejects.toThrow(/outside/i)
    await expect(chatService.readChatMedia('p1', 'media/note.txt')).rejects.toThrow(/unsupported/i)

    const linkPath = path.join(projectDir, 'media', 'escape.png')
    let symlinkCreated = false
    try {
      symlinkSync(path.join(outsideDir, 'secret.png'), linkPath)
      symlinkCreated = true
    } catch {
      // Windows without Developer Mode may disallow file symlinks.
    }
    if (symlinkCreated) {
      await expect(chatService.readChatMedia('p1', 'media/escape.png')).rejects.toThrow(/outside/i)
    }
  })

  it('infers tool locations and upgrades placeholder Tool call title on update', () => {
    const runtime = {
      record: { id: 's1' },
      parts: [],
      nextSeq: 1,
      toolParts: new Map(),
      dirtyParts: new Set(),
      flushTimer: null
    }
    const internals = chatService as unknown as {
      applyToolUpdate: (rt: unknown, update: Record<string, unknown>) => void
      appendPart: (rt: unknown, part: Record<string, unknown>) => void
      markPartDirty: () => void
      emit: () => void
    }
    const savedAppend = internals.appendPart
    internals.appendPart = (rt, part) => {
      ;(rt as { parts: unknown[] }).parts.push(part)
    }
    internals.markPartDirty = () => undefined
    internals.emit = () => undefined

    internals.applyToolUpdate(runtime, {
      toolCallId: 'tc-1',
      status: 'pending',
      rawInput: { file_path: 'src/init.luau', start_line: 12 }
    })
    expect(runtime.parts).toHaveLength(1)
    const first = runtime.parts[0] as { title: string; locations: string[] }
    expect(first.title).toBe('Tool call')
    expect(first.locations).toEqual(['src/init.luau:12'])

    internals.applyToolUpdate(runtime, {
      toolCallId: 'tc-1',
      name: 'read_file',
      status: 'completed'
    })
    expect(first.title).toBe('read_file')
    internals.appendPart = savedAppend
  })

  it('decodes percent-encoded local paths, fetches safe HTTPS raster images, and extracts native image blocks', async () => {
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
    writeFileSync(path.join(projectDir, 'media', 'my shot.png'), pngBytes)
    const encoded = await chatService.readChatMedia('p1', 'media/my%20shot.png')
    expect(encoded).toMatchObject({ kind: 'image', mimeType: 'image/png', fileName: 'my shot.png' })

    const remoteService = new ChatService({
      repository: new ChatRepository(database.connection),
      projectService: {
        findById: (id: string) =>
          id === 'p1'
            ? ({ id: 'p1', name: 'Demo', path: projectDir, exists: true, isGitRepo: false } as Project)
            : null
      } as unknown as ProjectService,
      settingsService: {} as SettingsService,
      agents: {} as AgentService,
      supervisor: new ProcessSupervisor(),
      logger: new Logger(path.join(tempRoot, 'logs')),
      emitEvent: () => undefined,
      snapshotRoot,
      dnsLookupFn: async (hostname: string) =>
        hostname === 'private.example'
          ? [{ address: '127.0.0.1', family: 4 }]
          : hostname === 'lan.example'
            ? [{ address: '192.168.1.10', family: 4 }]
            : [{ address: '93.184.216.34', family: 4 }],
      remoteMediaFetchFn: async (url) => {
        if (String(url).includes('html')) {
          return new Response('<html>not an image</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' }
          })
        }
        return new Response(pngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' }
        })
      }
    })

    const remote = await remoteService.readChatMedia('p1', 'https://cdn.example.com/pic.png')
    expect(remote).toMatchObject({ kind: 'image', mimeType: 'image/png', fileName: 'pic.png' })
    await expect(
      remoteService.readChatMedia('p1', 'https://localhost/a.png')
    ).rejects.toThrow(/not allowed/i)
    await expect(
      remoteService.readChatMedia('p1', 'https://private.example/a.png')
    ).rejects.toThrow(/private/i)
    await expect(
      remoteService.readChatMedia('p1', 'https://lan.example/a.png')
    ).rejects.toThrow(/private/i)
    await expect(
      remoteService.readChatMedia('p1', 'https://cdn.example.com/html.png')
    ).rejects.toThrow(/raster image/i)

    const rt = {
      record: { id: 's-img' },
      parts: [] as Array<{ kind: string; images?: Array<{ mimeType: string; dataUrl: string }> }>,
      nextSeq: 1,
      acpSessionId: 'acp-1',
      closed: false,
      toolParts: new Map(),
      dirtyParts: new Set(),
      flushTimer: null
    }
    const internals = remoteService as unknown as {
      handleSessionUpdate: (runtime: unknown, notification: unknown) => void
      appendPart: (runtime: unknown, part: { kind: string; images?: Array<{ mimeType: string; dataUrl: string }> }) => void
      markPartDirty: () => void
      emit: () => void
    }
    internals.appendPart = (runtime, part) => {
      ;(runtime as typeof rt).parts.push(part)
    }
    internals.markPartDirty = () => undefined
    internals.emit = () => undefined

    const base64Png = pngBytes.toString('base64')
    internals.handleSessionUpdate(rt, {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: base64Png, mimeType: 'image/png' }
      }
    })
    internals.handleSessionUpdate(rt, {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-shot',
        title: 'Screenshot',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'image', data: base64Png, mimeType: 'image/png' } }]
      }
    })
    expect(rt.parts[0]?.kind).toBe('agent_message')
    expect(rt.parts[0]?.images?.[0]?.mimeType).toBe('image/png')
    expect(rt.parts[1]?.kind).toBe('tool_call')
    expect(rt.parts[1]?.images?.[0]?.dataUrl).toContain('data:image/png;base64,')
  })
})
