import { describe, expect, it } from 'vitest'
import type { ChatBackgroundCommandView, TimelinePart } from '@shared/contracts'
import {
  buildUnifiedBackgroundCommands,
  computeContextMeter,
  findSlashCommand,
  formatElapsedSeconds,
  mergeAndFilterSlashCommands,
  toWorkspaceMentionPath
} from '../../src/renderer/src/lib/chatCommands'

describe('chatCommands helpers', () => {
  it('matches slash commands only at the start of the draft', () => {
    expect(findSlashCommand('/', 1)).toEqual({ start: 0, end: 1, query: '' })
    expect(findSlashCommand('/dif', 4)).toEqual({ start: 0, end: 4, query: 'dif' })
    expect(findSlashCommand('  /exp', 6)).toEqual({ start: 2, end: 6, query: 'exp' })
    expect(findSlashCommand('open src/init.luau', 18)).toBeNull()
    expect(findSlashCommand('/explain foo', 12)).toBeNull()
    expect(findSlashCommand('hello /diff', 11)).toBeNull()
  })

  it('merges agent commands with built-ins, filters conditionally, and deduplicates', () => {
    const merged = mergeAndFilterSlashCommands(
      [
        { name: 'explain', description: 'Explain selected code', inputHint: 'symbol' },
        { name: '/diff', description: 'Agent custom diff summary', inputHint: null }
      ],
      '',
      { isRunning: false, hasQueue: false, hasTasks: true }
    )

    expect(merged.some((c) => c.name === 'stop')).toBe(false)
    expect(merged.some((c) => c.name === 'clear-queue')).toBe(false)
    expect(merged.some((c) => c.name === 'tasks')).toBe(true)
    expect(merged.find((c) => c.name === 'explain')).toEqual({
      name: 'explain',
      description: 'Explain selected code',
      inputHint: 'symbol',
      source: 'agent'
    })
    // Agent command overrides matching built-in name without duplicating.
    expect(merged.filter((c) => c.name === 'diff')).toHaveLength(1)
    expect(merged.find((c) => c.name === 'diff')?.source).toBe('agent')

    const filtered = mergeAndFilterSlashCommands(
      [{ name: 'explain', description: 'Explain code', inputHint: null }],
      'di',
      { isRunning: true, hasQueue: true, hasTasks: false }
    )
    expect(filtered[0]?.name).toBe('diff')
  })

  it('unifies managed background commands with unmanaged running execute tool calls', () => {
    const managed: ChatBackgroundCommandView[] = [
      {
        id: 'term-1',
        sessionId: 's1',
        command: 'rojo',
        args: ['serve'],
        cwd: 'C:/proj',
        source: 'acp-terminal',
        status: 'running',
        startedAt: '2027-01-01T00:00:05.000Z',
        finishedAt: null,
        exitCode: null,
        signal: null,
        output: 'Listening',
        truncated: false
      }
    ]
    const parts: TimelinePart[] = [
      {
        id: 'p1',
        sessionId: 's1',
        seq: 1,
        kind: 'tool_call',
        toolCallId: 'tc-1',
        title: 'Run shell',
        toolName: 'shell',
        toolKind: 'execute',
        status: 'in_progress',
        rawInputPreview: JSON.stringify({ command: 'npm test' }),
        rawOutputPreview: null,
        contentText: null,
        locations: [],
        createdAt: '2027-01-01T00:00:02.000Z',
        updatedAt: '2027-01-01T00:00:02.000Z'
      }
    ]

    // When a managed running command exists, don't duplicate an unmanaged execute tool call.
    const withManaged = buildUnifiedBackgroundCommands(managed, parts)
    expect(withManaged).toHaveLength(1)
    expect(withManaged[0]?.commandLine).toBe('rojo serve')
    expect(withManaged[0]?.killable).toBe(true)

    // When no managed running command exists, surface the running execute tool call.
    const fallback = buildUnifiedBackgroundCommands([], parts)
    expect(fallback).toHaveLength(1)
    expect(fallback[0]?.commandLine).toBe('npm test')
    expect(fallback[0]?.killable).toBe(false)
    expect(fallback[0]?.source).toBe('tool-call')
  })

  it('computes elapsed seconds, context meter tone, and relative mention paths', () => {
    const start = '2027-01-01T00:00:00.000Z'
    expect(formatElapsedSeconds(start, Date.parse('2027-01-01T00:00:09.000Z'))).toBe('9s')
    expect(formatElapsedSeconds(start, Date.parse('2027-01-01T00:02:05.000Z'))).toBe('2m 5s')

    expect(computeContextMeter(null)).toBeNull()
    expect(
      computeContextMeter({
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        contextUsed: 4000,
        contextSize: 10000
      })?.tone
    ).toBe('normal')
    expect(
      computeContextMeter({
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        contextUsed: 8000,
        contextSize: 10000
      })?.tone
    ).toBe('warning')
    expect(
      computeContextMeter({
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        contextUsed: 9500,
        contextSize: 10000
      })?.tone
    ).toBe('danger')

    expect(toWorkspaceMentionPath('C:\\proj\\src\\init.luau', 'C:\\proj')).toBe('src/init.luau')
    expect(toWorkspaceMentionPath('D:/other/file.luau', 'C:/proj')).toBe('D:/other/file.luau')
  })
})
