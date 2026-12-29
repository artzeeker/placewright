import type {
  AuditAiPromptRequest,
  AuditAiPromptResult,
  AuditFinding,
  AuditScanRequest,
  AuditScanResult,
  FileNode
} from '@shared/contracts'
import type { FilesService } from '../files/filesService'
import { redactText, type Logger } from '../logging/logger'
import type { PlaybookService } from '../playbook/playbookService'
import type { ProjectService } from '../projects/projectService'
import { auditLuauSource } from './robloxStaticAuditor'

const MAX_SCAN_FILES = 500
const DEFAULT_MAX_AI_FILES = 5
const MAX_AI_FILES_CAP = 8
const MAX_AI_FILE_CHARS = 12_000

export interface RobloxAuditServiceDeps {
  projectService: Pick<ProjectService, 'findById'>
  filesService: Pick<FilesService, 'list' | 'read'>
  playbookService?: Pick<PlaybookService, 'list'>
  logger?: Logger
}

function collectLuauPaths(nodes: FileNode[], out: string[]): void {
  for (const node of nodes) {
    if (out.length >= MAX_SCAN_FILES) return
    if (node.kind === 'directory' && node.children) {
      collectLuauPaths(node.children, out)
    } else if (
      node.kind === 'file' &&
      /\.(?:luau|lua)$/i.test(node.path)
    ) {
      out.push(node.path)
    }
  }
}

export class RobloxAuditService {
  constructor(private readonly deps: RobloxAuditServiceDeps) {}

  async scanProject(request: AuditScanRequest): Promise<AuditScanResult> {
    const startedAt = Date.now()
    const project = this.deps.projectService.findById(request.projectId)
    if (!project) {
      throw new Error('Project not found.')
    }

    let targetPaths: string[]
    if (request.paths && request.paths.length > 0) {
      targetPaths = [...new Set(request.paths)]
        .filter((p) => typeof p === 'string' && /\.(?:luau|lua)$/i.test(p))
        .slice(0, MAX_SCAN_FILES)
    } else {
      const tree = await this.deps.filesService.list(request.projectId)
      const collected: string[] = []
      collectLuauPaths(tree.nodes, collected)
      targetPaths = collected
    }

    const findings: AuditFinding[] = []
    let scannedFiles = 0

    for (const filePath of targetPaths) {
      try {
        const file = await this.deps.filesService.read(request.projectId, filePath)
        scannedFiles += 1
        findings.push(
          ...auditLuauSource(file.path, file.content, request.rules)
        )
      } catch (error) {
        this.deps.logger?.debug('Skipped unreadable file during Roblox audit', {
          filePath,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }

    findings.sort((a, b) => {
      const rank = (s: AuditFinding['severity']): number =>
        s === 'critical' ? 0 : s === 'warning' ? 1 : 2
      const diff = rank(a.severity) - rank(b.severity)
      if (diff !== 0) return diff
      const fp = a.filePath.localeCompare(b.filePath)
      if (fp !== 0) return fp
      return a.line - b.line
    })

    let critical = 0
    let warning = 0
    let info = 0
    for (const finding of findings) {
      if (finding.severity === 'critical') critical += 1
      else if (finding.severity === 'warning') warning += 1
      else info += 1
    }

    return {
      projectId: request.projectId,
      scannedFiles,
      durationMs: Math.max(0, Date.now() - startedAt),
      counts: {
        critical,
        warning,
        info,
        total: findings.length
      },
      findings
    }
  }

  async buildAiReviewPrompt(
    request: AuditAiPromptRequest
  ): Promise<AuditAiPromptResult> {
    const project = this.deps.projectService.findById(request.projectId)
    if (!project) {
      throw new Error('Project not found.')
    }

    const maxFiles = Math.min(
      MAX_AI_FILES_CAP,
      Math.max(1, Math.floor(request.maxFiles ?? DEFAULT_MAX_AI_FILES))
    )

    const idFilter = request.findingIds ? new Set(request.findingIds) : null
    const selectedFindings = idFilter
      ? request.findings.filter((finding) => idFilter.has(finding.id))
      : request.findings

    const uniqueFiles = [...new Set(selectedFindings.map((finding) => finding.filePath))]
    const includedFiles = uniqueFiles.slice(0, maxFiles)
    let truncated = uniqueFiles.length > maxFiles

    const lines: string[] = [
      'Perform a prioritized Roblox Luau security, DataStore, memory-leak, and mobile-UI code review on the flagged files below.',
      'For each confirmed issue, propose minimal, safe diffs with exact line references and explain any false positives.',
      ''
    ]

    if (this.deps.playbookService) {
      const chapters = this.deps.playbookService.list().chapters.slice(0, 4)
      if (chapters.length > 0) {
        lines.push('Relevant Roblox Playbook rules:')
        for (const chapter of chapters) {
          lines.push(`- ${chapter.title}: ${chapter.summary}`)
        }
        lines.push('')
      }
    }

    lines.push('Static auditor findings:')
    for (const finding of selectedFindings.slice(0, 40)) {
      lines.push(
        `- [${finding.severity.toUpperCase()}] ${finding.ruleId} at \`${finding.filePath}:${finding.line}\` — ${finding.message}`
      )
    }
    lines.push('')

    for (const filePath of includedFiles) {
      try {
        const file = await this.deps.filesService.read(request.projectId, filePath)
        let content = redactText(file.content)
        if (content.length > MAX_AI_FILE_CHARS) {
          content = `${content.slice(0, MAX_AI_FILE_CHARS)}\n-- (truncated)`
          truncated = true
        }
        lines.push(`### File: ${filePath}`, '```luau', content, '```', '')
      } catch {
        lines.push(`### File: ${filePath}`, '(Could not read file contents.)', '')
      }
    }

    return {
      prompt: lines.join('\n').trim(),
      includedFiles,
      truncated
    }
  }
}
