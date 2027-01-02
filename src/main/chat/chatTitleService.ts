import { randomUUID } from 'node:crypto'
import type { AgentId } from '@shared/contracts'
import { AcpClient } from '../acp/acpClient'
import { applyDesiredModelToAcpSession } from '../agents/agentModelsService'
import { pickAutoAuthenticateMethod, type AgentService } from '../agents/agentService'
import { redactText, type Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { SettingsService } from '../settings/settingsService'

const ACP_TITLE_TIMEOUT_MS = 20_000
const MAX_TITLE_LENGTH = 52
const MAX_USER_EXCERPT = 800
const MAX_ASSISTANT_EXCERPT = 400

export interface BuildChatTitlePromptInput {
  userMessage: string
  assistantReply?: string
  hasImages?: boolean
}

export function buildChatTitlePrompt(input: BuildChatTitlePromptInput): string {
  const userExcerpt = input.userMessage.trim().slice(0, MAX_USER_EXCERPT)
  const assistantExcerpt = input.assistantReply?.trim().slice(0, MAX_ASSISTANT_EXCERPT)
  const lines = [
    'Generate a concise chat title (3 to 6 words, max 48 characters) that summarizes the topic of this conversation.',
    'Rules:',
    '- Match the user language (use Thai if the message is in Thai, English if English).',
    '- Summarize the core intent or task; do NOT copy the user message verbatim.',
    '- Do NOT use tools, quotes, markdown, numbering, prefixes, or trailing punctuation.',
    '- Respond with ONLY the short title on a single line.',
    '',
    userExcerpt
      ? `User message:\n${userExcerpt}`
      : input.hasImages
        ? 'User message: [Attached image(s) with no text]'
        : 'User message: [Empty]'
  ]
  if (assistantExcerpt) {
    lines.push('', `Assistant reply excerpt:\n${assistantExcerpt}`)
  }
  return lines.join('\n')
}

export function sanitizeGeneratedChatTitle(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  let cleaned = redactText(raw)
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .trim()
  const fenceMatch = /^```[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(cleaned)
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim()
  }
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!firstLine) {
    return null
  }

  let title = firstLine
    .replace(/^["'“”`]+|["'“”`]+$/g, '')
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/^[-*•]\s*/, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/^(?:chat\s+title|title|ชื่อแชท)\s*:\s*/i, '')
    .trim()

  title = title.replace(/^["'“”`]+|["'“”`]+$/g, '').trim()
  title = title.replace(/[.!:\s]+$/g, '').replace(/\s+/g, ' ').trim()

  if (title.length < 2) {
    return null
  }
  if (/^new chat$/i.test(title)) {
    return null
  }
  if (/^(?:i(?:'m| am) sorry\b|i cannot\b|error:|permission\b)/i.test(title)) {
    return null
  }
  if (title.length > MAX_TITLE_LENGTH) {
    title = `${title.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
  }
  return title
}

export interface GenerateAiChatTitleParams {
  projectPath: string
  agentId: AgentId
  modelId: string | null
  userMessage: string
  assistantReply?: string
  hasImages?: boolean
  agents: AgentService
  settingsService: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  appVersion?: string
  onClientCreated?: (client: AcpClient) => void
}

export async function generateAiChatTitle(
  params: GenerateAiChatTitleParams
): Promise<string | null> {
  const promptText = buildChatTitlePrompt({
    userMessage: params.userMessage,
    assistantReply: params.assistantReply,
    hasImages: params.hasImages
  })

  const collected: string[] = []
  const collectChunk = (notification: {
    update?: unknown
  }): void => {
    const update = notification.update as
      | { sessionUpdate?: string; content?: { type?: string; text?: string } }
      | undefined
    if (
      update?.sessionUpdate === 'agent_message_chunk' &&
      update.content?.type === 'text' &&
      typeof update.content.text === 'string'
    ) {
      collected.push(update.content.text)
    }
  }

  const timeoutMs = ACP_TITLE_TIMEOUT_MS
  const overridePath = params.settingsService.getAgentOverridePath(params.agentId)
  const detection = await params.agents.detect(params.agentId, overridePath)
  if (detection.status !== 'ready' || !detection.commandPath) {
    return null
  }
  const provider = params.agents.getProvider(params.agentId)
  const client = new AcpClient({
    processId: `chat-title-${randomUUID()}`,
    commandPath: detection.commandPath,
    args: provider.args,
    cwd: params.projectPath,
    supervisor: params.supervisor,
    logger: params.logger,
    appVersion: params.appVersion ?? '0.1.0',
    onPermissionRequest: async () => ({
      outcome: { outcome: 'cancelled' }
    }),
    onSessionUpdate: collectChunk
  })

  params.onClientCreated?.(client)

  try {
    const init = await client.initialize({ timeoutMs })
    const authMethod = pickAutoAuthenticateMethod(provider, init.authMethods)
    if (authMethod) {
      await client.authenticate(authMethod, { timeoutMs })
    }
    const session = await client.createSession(params.projectPath, [], { timeoutMs })
    if (params.modelId && session.configOptions?.length) {
      await applyDesiredModelToAcpSession(
        client,
        session.sessionId,
        session.configOptions,
        params.modelId,
        params.logger
      )
    }
    await client.prompt(session.sessionId, promptText, { timeoutMs })
    return sanitizeGeneratedChatTitle(collected.join(''))
  } finally {
    await client.close().catch(() => undefined)
  }
}
