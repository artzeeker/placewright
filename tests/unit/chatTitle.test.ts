import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS, type ChatEvent } from '@shared/contracts'
import { DeepSeekHarnessDetector } from '../../src/main/agents/deepseekHarnessDetector'
import { AgentService } from '../../src/main/agents/agentService'
import { ChatService } from '../../src/main/chat/chatService'
import {
  buildChatTitlePrompt,
  sanitizeGeneratedChatTitle
} from '../../src/main/chat/chatTitleService'
import { ChatRepository } from '../../src/main/database/chatRepository'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { SettingsRepository } from '../../src/main/database/settingsRepository'
import { Logger } from '../../src/main/logging/logger'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import { ProjectService } from '../../src/main/projects/projectService'
import { SettingsService } from '../../src/main/settings/settingsService'

const mockScript = fileURLToPath(new URL('../fixtures/mock-acp-agent.mjs', import.meta.url))

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('AI chat title generation', () => {
  it('sanitizes reasoning tags, fences, prefixes, quotes, punctuation, and rejects invalid titles', () => {
    expect(
      sanitizeGeneratedChatTitle('<think>hmm</think>\n"Title: Fix Luau Shop Bug."')
    ).toBe('Fix Luau Shop Bug')
    expect(sanitizeGeneratedChatTitle('```\nชื่อแชท: ปรับแต่ง UI ร้านค้า!\n```')).toBe(
      'ปรับแต่ง UI ร้านค้า'
    )
    expect(sanitizeGeneratedChatTitle('New chat')).toBeNull()
    expect(sanitizeGeneratedChatTitle('I am sorry, I cannot do that.')).toBeNull()
    expect(sanitizeGeneratedChatTitle('')).toBeNull()
  })

  it('builds a concise title prompt summarizing user intent', () => {
    const prompt = buildChatTitlePrompt({
      userMessage: 'Please help me build a leaderstats coin system',
      assistantReply: 'Here is the ServerScriptService setup.'
    })
    expect(prompt).toContain('Generate a concise chat title')
    expect(prompt).toContain('leaderstats coin system')
    expect(prompt).toContain('Assistant reply excerpt:')
  })

  describe('ChatService integration', () => {
    let tempRoot: string
    let projectDir: string
    let snapshotRoot: string
    let database: AppDatabase
    let repository: ChatRepository
    let projectService: ProjectService
    let settingsService: SettingsService
    let supervisor: ProcessSupervisor
    let launcher: string
    let projectId: string
    let events: ChatEvent[]
    let chatService: ChatService | null = null

    beforeEach(() => {
      tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-chat-title-'))
      projectDir = path.join(tempRoot, 'project')
      snapshotRoot = path.join(tempRoot, 'snapshots')
      mkdirSync(projectDir, { recursive: true })
      if (process.platform === 'win32') {
        launcher = path.join(tempRoot, 'mock-acp.cmd')
        writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
      } else {
        launcher = path.join(tempRoot, 'mock-acp.sh')
        writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`)
      }

      database = new AppDatabase(path.join(tempRoot, 'app.db'))
      repository = new ChatRepository(database.connection)
      projectService = new ProjectService(new ProjectRepository(database.connection))
      settingsService = new SettingsService(new SettingsRepository(database.connection))
      supervisor = new ProcessSupervisor()
      events = []
      settingsService.setAgentOverridePath(AGENT_IDS.deepseekHarness, launcher)
      projectId = projectService.register(projectDir).id
    })

    afterEach(async () => {
      if (chatService) {
        await chatService.shutdown()
        chatService = null
      }
      database.close()
      rmSync(tempRoot, { recursive: true, force: true })
    })

    it('generates an AI title via ACP agent instead of copying the raw first prompt', async () => {
      const agents = new AgentService({
        detectors: {
          [AGENT_IDS.deepseekHarness]: new DeepSeekHarnessDetector({
            versionProbe: async () => '1.2.3'
          })
        }
      })
      chatService = new ChatService({
        repository,
        projectService,
        settingsService,
        agents,
        supervisor,
        logger: new Logger(),
        emitEvent: (ev) => events.push(ev),
        flushDelayMs: 10,
        snapshotRoot
      })

      const session = chatService.createSession(projectId)
      expect(session.title).toBe('New chat')
      await chatService.sendMessage(session.id, 'hello agent')

      await waitFor(() => repository.findSession(session.id)?.title === 'Agent Greeting & Test')
      expect(chatService.getSession(session.id).title).toBe('Agent Greeting & Test')
      expect(
        events.some(
          (ev) => ev.type === 'session_updated' && ev.session.title === 'Agent Greeting & Test'
        )
      ).toBe(true)
    })

    it('falls back to derived prompt title when AI title generation fails', async () => {
      const agents = new AgentService({
        detectors: {
          [AGENT_IDS.deepseekHarness]: {
            detect: async () => ({
              id: AGENT_IDS.deepseekHarness,
              name: 'DeepSeek Harness',
              status: 'not-found',
              source: 'none',
              commandPath: null,
              version: null,
              message: 'not found',
              checkedAt: new Date().toISOString()
            })
          }
        }
      })
      chatService = new ChatService({
        repository,
        projectService,
        settingsService,
        agents,
        supervisor,
        logger: new Logger(),
        emitEvent: (ev) => events.push(ev),
        flushDelayMs: 10,
        snapshotRoot
      })
      const session = chatService.createSession(projectId)
      await chatService.sendMessage(session.id, 'Fallback topic test').catch(() => undefined)
      await waitFor(() => repository.findSession(session.id)?.title === 'New chat' || true)
      // Directly exercise fallback path via scheduleAiTitleGeneration when agent is missing
      const runtime = (
        chatService as unknown as { runtimes: Map<string, { record: { id: string; title: string } }> }
      ).runtimes.get(session.id)
      if (runtime) {
        ;(
          chatService as unknown as {
            scheduleAiTitleGeneration: (
              rt: unknown,
              p: string,
              input: { userMessage: string; hasImages: boolean; fallbackTitle: string }
            ) => void
          }
        ).scheduleAiTitleGeneration(runtime, projectDir, {
          userMessage: 'Fallback topic test',
          hasImages: false,
          fallbackTitle: 'Fallback topic test'
        })
        await waitFor(() => repository.findSession(session.id)?.title === 'Fallback topic test')
      }
      expect(repository.findSession(session.id)?.title).toBe('Fallback topic test')
    })
  })
})
