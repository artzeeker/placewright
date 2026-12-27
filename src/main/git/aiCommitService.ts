import { randomUUID } from 'node:crypto'
import {
  AGENT_IDS,
  type AgentId,
  type AiCommitDraft,
  type AiCommitExecuteRequest,
  type DirectApiProviderId,
  type GitStatusResult
} from '@shared/contracts'
import { AcpClient } from '../acp/acpClient'
import { DirectApiClient } from '../agents/directApiClient'
import {
  pickAutoAuthenticateMethod,
  type AgentService
} from '../agents/agentService'
import {
  applyDesiredEffortToAcpSession,
  applyDesiredModelToAcpSession
} from '../agents/agentModelsService'
import { redactText, type Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { ProjectService } from '../projects/projectService'
import type { SettingsService } from '../settings/settingsService'
import type { GitService } from './gitService'

const MAX_DIFF_CHARS = 24_000
const MAX_FILES_FOR_DIFF = 15
const DRAFT_TIMEOUT_MS = 45_000

export interface AiCommitServiceOptions {
  projectService: ProjectService
  gitService: GitService
  agentService: AgentService
  settingsService: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  appVersion?: string
  getDirectApiAuth?: () => {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null
}

export function sanitizeCommitDraft(raw: string): {
  message: string
  subject: string
  body: string
} {
  let cleaned = redactText(raw).trim()
  const fenceMatch = /^```[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(cleaned)
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim()
  }
  cleaned = cleaned.replace(/^commit message\s*:\s*/i, '').trim()
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  const lines = cleaned.split(/\r?\n/)
  const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0)
  if (firstNonEmptyIdx < 0) {
    throw new Error('The AI agent returned an empty commit message.')
  }
  const subject = lines[firstNonEmptyIdx].trim().slice(0, 120)
  const body = lines
    .slice(firstNonEmptyIdx + 1)
    .join('\n')
    .trim()
  const message = body ? `${subject}\n\n${body}` : subject
  return { message, subject, body }
}

export class AiCommitService {
  private readonly projectService: ProjectService
  private readonly gitService: GitService
  private readonly agentService: AgentService
  private readonly settingsService: SettingsService
  private readonly supervisor: ProcessSupervisor
  private readonly logger: Logger
  private readonly appVersion: string
  private readonly getDirectApiAuth?: AiCommitServiceOptions['getDirectApiAuth']

  constructor(options: AiCommitServiceOptions) {
    this.projectService = options.projectService
    this.gitService = options.gitService
    this.agentService = options.agentService
    this.settingsService = options.settingsService
    this.supervisor = options.supervisor
    this.logger = options.logger
    this.appVersion = options.appVersion ?? '0.1.0'
    this.getDirectApiAuth = options.getDirectApiAuth
  }

  async draftCommitMessage(
    projectId: string,
    options: {
      stageAllIfUnstaged?: boolean
      agentId?: AgentId
      modelId?: string | null
      effort?: string | null
    } = {}
  ): Promise<AiCommitDraft> {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const statusResult = await this.gitService.getStatus(projectId)
    const status = statusResult.status
    if (!status.isRepo) {
      throw new Error('This project is not a Git repository.')
    }
    if (status.conflictedCount > 0) {
      throw new Error('Resolve merge conflicts before drafting an AI commit message.')
    }

    const stagedFiles = status.files.filter((entry) => entry.staged)
    const stagedOnly = stagedFiles.length > 0
    if (!stagedOnly && options.stageAllIfUnstaged === false) {
      throw new Error('No staged changes to draft a commit message for.')
    }
    const targetFiles = stagedOnly ? stagedFiles : status.files
    if (targetFiles.length === 0) {
      throw new Error('There are no changes to commit.')
    }

    const fileSummary = targetFiles
      .map((entry) => `${entry.status.toUpperCase()} ${entry.path}`)
      .join('\n')

    const diffChunks: string[] = []
    let remainingChars = MAX_DIFF_CHARS
    for (const entry of targetFiles.slice(0, MAX_FILES_FOR_DIFF)) {
      if (remainingChars <= 0) break
      try {
        const diffResult = await this.gitService.getWorkingTreeDiff(
          projectId,
          entry.path,
          stagedOnly
        )
        if (!diffResult.binary && diffResult.diff.trim()) {
          const snippet = diffResult.diff.slice(0, Math.min(remainingChars, 4000))
          diffChunks.push(`--- ${entry.path} ---\n${snippet}`)
          remainingChars -= snippet.length
        }
      } catch {
        // Ignore individual diff errors (e.g. deleted or untracked edge cases).
      }
    }

    const {
      agentId: selectedAgentId,
      modelId: selectedModelId,
      effort: selectedEffort
    } = this.settingsService.resolveAgentSelection('git', {
      agentId: options.agentId,
      modelId: options.modelId,
      effort: options.effort
    })
    const overridePath = this.settingsService.getAgentOverridePath(selectedAgentId)
    const provider = this.agentService.getProvider(selectedAgentId)
    const detection = await this.agentService.detect(selectedAgentId, overridePath)
    if (detection.status !== 'ready' || !detection.commandPath) {
      throw new Error(
        detection.message ??
          `${provider.name} is not ready. Configure an AI agent in Agent & Settings.`
      )
    }

    const promptText = [
      'Draft a concise Conventional Commit message for the following Git changes.',
      'Do NOT use any tools and do NOT explain your answer.',
      'Respond with ONLY the commit message in plain text (no markdown code fences or quotes).',
      'First line: type(scope): concise imperative summary (max 72 chars).',
      'Optional body: short bullet points separated by a blank line.',
      '',
      `Changed files (${stagedOnly ? 'staged' : 'all working tree'}):`,
      fileSummary,
      '',
      diffChunks.length > 0 ? `Diff excerpt:\n${diffChunks.join('\n\n')}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    const collected: string[] = []
    let client: AcpClient | DirectApiClient
    if (selectedAgentId === AGENT_IDS.directApi) {
      const auth = this.getDirectApiAuth?.()
      if (!auth?.apiKey) {
        throw new Error(
          'Built-in API Agent is not configured. Add an API key in Agent & Settings.'
        )
      }
      client = new DirectApiClient({
        processId: `ai-commit-${randomUUID()}`,
        provider: auth.provider,
        apiKey: auth.apiKey,
        baseUrl: auth.baseUrl || undefined,
        defaultModel: selectedModelId || auth.customModel || undefined,
        cwd: project.path,
        supervisor: this.supervisor,
        logger: this.logger,
        allowTools: false,
        onPermissionRequest: async () => ({
          outcome: { outcome: 'cancelled' }
        }),
        onSessionUpdate: (notification) => {
          const update = notification.update as unknown as {
            sessionUpdate?: string
            content?: { type?: string; text?: string }
          }
          if (
            update?.sessionUpdate === 'agent_message_chunk' &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          ) {
            collected.push(update.content.text)
          }
        }
      })
    } else {
      client = new AcpClient({
        processId: `ai-commit-${randomUUID()}`,
        commandPath: detection.commandPath,
        args: provider.args,
        cwd: project.path,
        supervisor: this.supervisor,
        logger: this.logger,
        appVersion: this.appVersion,
        // Drafting is strictly read-only; refuse any tool execution requests.
        onPermissionRequest: async () => ({
          outcome: { outcome: 'cancelled' }
        }),
        onSessionUpdate: (notification) => {
          const update = notification.update as unknown as {
            sessionUpdate?: string
            content?: { type?: string; text?: string }
          }
          if (
            update?.sessionUpdate === 'agent_message_chunk' &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          ) {
            collected.push(update.content.text)
          }
        }
      })
    }

    try {
      const init = await client.initialize({ timeoutMs: DRAFT_TIMEOUT_MS })
      const authMethod = pickAutoAuthenticateMethod(provider, init.authMethods)
      if (authMethod) {
        await client.authenticate(authMethod, { timeoutMs: DRAFT_TIMEOUT_MS })
      }
      const session = await client.createSession(project.path, [], {
        timeoutMs: DRAFT_TIMEOUT_MS
      })
      let activeOptions = session.configOptions
      if (selectedModelId && activeOptions?.length) {
        const updated = await applyDesiredModelToAcpSession(
          client,
          session.sessionId,
          activeOptions,
          selectedModelId,
          this.logger
        )
        if (updated) activeOptions = updated
      }
      if (selectedEffort && activeOptions?.length) {
        await applyDesiredEffortToAcpSession(
          client,
          session.sessionId,
          activeOptions,
          selectedEffort,
          this.logger
        )
      }
      await client.prompt(session.sessionId, promptText, {
        timeoutMs: DRAFT_TIMEOUT_MS
      })
    } finally {
      await client.close().catch(() => undefined)
    }

    const sanitized = sanitizeCommitDraft(collected.join(''))
    this.logger.info('AI commit message drafted', {
      projectId,
      agentId: selectedAgentId,
      modelId: selectedModelId,
      effort: selectedEffort,
      fileCount: targetFiles.length,
      stagedOnly
    })

    return {
      ...sanitized,
      filesIncluded: targetFiles.map((entry) => entry.path),
      stagedOnly,
      agentName: detection.name
    }
  }

  async executeAiCommit(
    projectId: string,
    request: AiCommitExecuteRequest
  ): Promise<GitStatusResult> {
    const trimmed = request.message.trim()
    if (!trimmed) {
      throw new Error('Commit message is required.')
    }
    if (request.stageAll) {
      const current = await this.gitService.getStatus(projectId)
      const pathsToStage = current.status.files
        .filter((entry) => entry.unstaged || entry.status === 'untracked')
        .map((entry) => entry.path)
      if (pathsToStage.length > 0) {
        await this.gitService.stagePaths(projectId, pathsToStage)
      }
    }
    return this.gitService.commit(
      projectId,
      trimmed,
      request.amend ? { amend: true } : undefined
    )
  }
}
