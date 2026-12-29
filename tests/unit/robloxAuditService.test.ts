import { describe, expect, it, vi } from 'vitest'
import { RobloxAuditService } from '../../src/main/audit/robloxAuditService'

describe('RobloxAuditService', () => {
  it('scans project Luau files via FilesService and supports path filtering', async () => {
    const files: Record<string, string> = {
      'src/server/Data.server.luau': 'local d = ds:GetAsync("k")\n',
      'src/client/Hud.client.luau': 'local x = gui:WaitForChild("Bar")\n'
    }
    const service = new RobloxAuditService({
      projectService: {
        findById: () => ({
          id: 'p1',
          name: 'Test',
          path: '/tmp/test',
          exists: true,
          createdAt: '',
          lastOpenedAt: '',
          isGitRepo: false
        })
      },
      filesService: {
        list: vi.fn(async () => ({
          projectId: 'p1',
          projectName: 'Test',
          truncated: false,
          nodes: [
            { name: 'src/server/Data.server.luau', path: 'src/server/Data.server.luau', kind: 'file' as const },
            { name: 'src/client/Hud.client.luau', path: 'src/client/Hud.client.luau', kind: 'file' as const }
          ]
        })),
        read: vi.fn(async (_pid, relPath) => ({
          path: relPath,
          content: files[relPath] ?? '',
          size: 100,
          modifiedAt: ''
        }))
      }
    })

    const full = await service.scanProject({ projectId: 'p1' })
    expect(full.scannedFiles).toBe(2)
    expect(full.counts.critical).toBe(1)
    expect(full.counts.warning).toBe(1)
    expect(full.durationMs).toBeLessThan(1000)

    const scoped = await service.scanProject({
      projectId: 'p1',
      paths: ['src/client/Hud.client.luau']
    })
    expect(scoped.scannedFiles).toBe(1)
    expect(scoped.counts.critical).toBe(0)
    expect(scoped.counts.warning).toBe(1)
  })

  it('redacts secrets when building opt-in AI deep review prompts', async () => {
    const secret = 'sk-' + '1234567890abcdef1234567890abcdef'
    const service = new RobloxAuditService({
      projectService: {
        findById: () => ({
          id: 'p1',
          name: 'Test',
          path: '/tmp/test',
          exists: true,
          createdAt: '',
          lastOpenedAt: '',
          isGitRepo: false
        })
      },
      filesService: {
        list: vi.fn(),
        read: vi.fn(async (_pid, relPath) => ({
          path: relPath,
          content: `local apiKey = "${secret}"\nds:GetAsync("k")\n`,
          size: 100,
          modifiedAt: ''
        }))
      }
    })

    const result = await service.buildAiReviewPrompt({
      projectId: 'p1',
      findings: [
        {
          id: 'f1',
          ruleId: 'datastore-unsafe',
          severity: 'critical',
          category: 'persistence',
          filePath: 'src/server/Data.luau',
          line: 2,
          column: 1,
          snippet: 'ds:GetAsync("k")',
          message: 'Not wrapped in pcall.',
          remediation: 'Wrap in pcall.'
        }
      ]
    })
    expect(result.includedFiles).toEqual(['src/server/Data.luau'])
    expect(result.prompt).not.toContain(secret)
    expect(result.prompt).toContain('datastore-unsafe')
  })
})
