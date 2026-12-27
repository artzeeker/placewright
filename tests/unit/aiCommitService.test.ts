import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_IDS } from '@shared/contracts'
import { AgentService } from '../../src/main/agents/agentService'
import { AiCommitService, sanitizeCommitDraft } from '../../src/main/git/aiCommitService'
import { GitService } from '../../src/main/git/gitService'
import { Logger } from '../../src/main/logging/logger'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'
import type { ProjectService } from '../../src/main/projects/projectService'
import type { SettingsService } from '../../src/main/settings/settingsService'

describe('AiCommitService', () => {
  let tempRoot: string
  let repoDir: string
  let launcher: string
  let supervisor: ProcessSupervisor
  let logger: Logger

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-aicommit-'))
    repoDir = path.join(tempRoot, 'Repo')
    mkdirSync(repoDir, { recursive: true })
    execFileSync('git', ['init'], { cwd: repoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: repoDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: repoDir, windowsHide: true })
    writeFileSync(path.join(repoDir, 'README.md'), 'hello\n')
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, windowsHide: true })
    writeFileSync(path.join(repoDir, 'README.md'), 'hello world\n')

    const mockScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
    if (process.platform === 'win32') {
      launcher = path.join(tempRoot, 'mock-dsh.cmd')
      writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
    } else {
      launcher = path.join(tempRoot, 'mock-dsh.sh')
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`)
      chmodSync(launcher, 0o755)
    }

    supervisor = new ProcessSupervisor()
    logger = new Logger(path.join(tempRoot, 'ai.log'))
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('sanitizes markdown fences and extracts subject and body', () => {
    const out = sanitizeCommitDraft('```\nfeat(ui): add button\n\n- Wire click handler\n```')
    expect(out.subject).toBe('feat(ui): add button')
    expect(out.body).toBe('- Wire click handler')
    expect(out.message).toBe('feat(ui): add button\n\n- Wire click handler')
  })

  it('drafts a commit message with ACP agent and executes stage + commit', async () => {
    const project = {
      id: 'p1',
      name: 'Repo',
      path: repoDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: null,
      exists: true,
      isGitRepo: true
    }
    const projectService = { findById: () => project } as unknown as ProjectService
    const gitService = new GitService({ projectService })
    const agentService = new AgentService()
    const settingsService = {
      getActiveAgentId: () => AGENT_IDS.deepseekHarness,
      getAgentOverridePath: () => launcher,
      resolveAgentSelection: () => ({
        agentId: AGENT_IDS.deepseekHarness,
        modelId: null,
        effort: null
      })
    } as unknown as SettingsService

    const service = new AiCommitService({
      projectService,
      gitService,
      agentService,
      settingsService,
      supervisor,
      logger
    })

    const draft = await service.draftCommitMessage(project.id)
    expect(draft.subject).toBe('feat(scene): update starter layout and scripts')
    expect(draft.stagedOnly).toBe(false)
    expect(draft.filesIncluded).toContain('README.md')

    const status = await service.executeAiCommit(project.id, {
      message: draft.message,
      stageAll: true
    })
    expect(status.status.clean).toBe(true)
    const lastLog = execFileSync('git', ['log', '-1', '--pretty=%s'], {
      cwd: repoDir,
      encoding: 'utf8',
      windowsHide: true
    }).trim()
    expect(lastLog).toBe('feat(scene): update starter layout and scripts')
  }, 20_000)
})
