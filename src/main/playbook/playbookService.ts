import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  PlaybookChapterDetail,
  PlaybookChapterSummary,
  ProjectMapPreview,
  ProjectPlaybookConfig,
  ProjectPlaybookConfigUpdate,
  RolePresetSummary
} from '@shared/contracts'
import type { SettingsRepository } from '../database/settingsRepository'
import type { Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import type { StudioService } from '../studio/studioService'
import {
  PLAYBOOK_CHAPTERS,
  estimateChapterTokens,
  findPlaybookChapter
} from './chapters'
import { ROLE_PRESETS, findRolePreset } from './rolePresets'

const CONFIG_KEY_PREFIX = 'playbook.project.'
const MAX_AUTO_CHAPTERS_PER_TURN = 4
const MAX_CONTEXT_CHARS = 12_000
const MAX_SCAN_FILES = 2_000
const MAX_AGENTS_MD_BYTES = 128 * 1024
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'Packages',
  'ServerPackages',
  'DevPackages',
  'build',
  'dist',
  'out',
  '.rokit'
])

export const PROJECT_MAP_START_MARKER = '<!-- roblue:project-map:start -->'
export const PROJECT_MAP_END_MARKER = '<!-- roblue:project-map:end -->'

export interface PlaybookServiceOptions {
  settingsRepository: SettingsRepository
  projectService: ProjectService
  studioService?: Pick<StudioService, 'getCockpitStatus'> & Partial<StudioService>
  logger: Logger
}

export interface TurnContextResult {
  promptPrefix: string | null
  roleId: string | null
  roleLabel: string | null
  appliedChapters: Array<{ id: string; title: string }>
}

function toChapterSummary(chapter: (typeof PLAYBOOK_CHAPTERS)[number]): PlaybookChapterSummary {
  return {
    id: chapter.id,
    title: chapter.title,
    category: chapter.category,
    summary: chapter.summary,
    tags: [...chapter.tags],
    tokenEstimate: estimateChapterTokens(chapter.content)
  }
}

function toRoleSummary(role: (typeof ROLE_PRESETS)[number]): RolePresetSummary {
  return {
    id: role.id,
    label: role.label,
    shortDescription: role.shortDescription,
    defaultChapters: [...role.defaultChapters],
    recommendedEffort: role.recommendedEffort
  }
}

function defaultProjectConfig(projectId: string): ProjectPlaybookConfig {
  return {
    projectId,
    enabledChapterIds: [],
    autoMatch: true,
    defaultRoleId: null
  }
}

function configKey(projectId: string): string {
  return `${CONFIG_KEY_PREFIX}${projectId}`
}

function validateChapterIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) {
    throw new Error('Chapter IDs must be an array.')
  }
  const seen = new Set<string>()
  const valid: string[] = []
  for (const item of ids) {
    if (typeof item !== 'string' || !findPlaybookChapter(item)) {
      throw new Error(`Unknown playbook chapter: "${String(item)}".`)
    }
    if (!seen.has(item)) {
      seen.add(item)
      valid.push(item)
    }
  }
  return valid
}

function validateRoleId(roleId: unknown): string | null {
  if (roleId === null || roleId === undefined || roleId === '') {
    return null
  }
  if (typeof roleId !== 'string' || !findRolePreset(roleId)) {
    throw new Error(`Unknown role preset: "${String(roleId)}".`)
  }
  return roleId
}

function scoreChapterMatch(chapter: (typeof PLAYBOOK_CHAPTERS)[number], messageLower: string): number {
  let score = 0
  for (const tag of chapter.tags) {
    if (tag.length <= 3) {
      const re = new RegExp(`\\b${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
      if (re.test(messageLower)) score += 2
    } else if (messageLower.includes(tag)) {
      score += 2
    }
  }
  if (messageLower.includes(chapter.category.toLowerCase())) {
    score += 1
  }
  return score
}

function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const absRoot = path.resolve(rootDir)
  const absTarget = path.resolve(targetPath)
  const normRoot = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot
  const normTarget = process.platform === 'win32' ? absTarget.toLowerCase() : absTarget
  const sep = process.platform === 'win32' ? '\\' : '/'
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${sep}`)
}

function summarizeRojoTree(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson) as { tree?: Record<string, unknown> }
    if (!parsed || typeof parsed !== 'object' || !parsed.tree || typeof parsed.tree !== 'object') {
      return []
    }
    const mappings: string[] = []
    const walk = (node: Record<string, unknown>, prefix: string): void => {
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith('$')) continue
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue
        const child = value as Record<string, unknown>
        const nextPath = prefix ? `${prefix}.${key}` : key
        if (typeof child.$path === 'string' && child.$path.trim()) {
          mappings.push(`\`${nextPath}\` <- \`${child.$path}\``)
        } else {
          walk(child, nextPath)
        }
      }
    }
    walk(parsed.tree, '')
    return mappings.slice(0, 30)
  } catch {
    return []
  }
}

export function mergeAgentsMdWithMap(
  existingAgentsMd: string | null,
  mapBlock: string
): string {
  const normalizedBlock = mapBlock.trim()
  if (!existingAgentsMd || !existingAgentsMd.trim()) {
    return `# AGENTS.md\n\n${normalizedBlock}\n`
  }

  const startIdx = existingAgentsMd.indexOf(PROJECT_MAP_START_MARKER)
  const endIdx = existingAgentsMd.indexOf(PROJECT_MAP_END_MARKER)

  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingAgentsMd.slice(0, startIdx).trimEnd()
    const after = existingAgentsMd.slice(endIdx + PROJECT_MAP_END_MARKER.length).trimStart()
    const parts = [before, normalizedBlock, after].filter((part) => part.length > 0)
    return `${parts.join('\n\n')}\n`
  }

  return `${existingAgentsMd.trimEnd()}\n\n${normalizedBlock}\n`
}

export class PlaybookService {
  private readonly settingsRepository: SettingsRepository
  private readonly projectService: ProjectService
  private readonly studioService?: PlaybookServiceOptions['studioService']
  private readonly logger: Logger

  constructor(options: PlaybookServiceOptions) {
    this.settingsRepository = options.settingsRepository
    this.projectService = options.projectService
    this.studioService = options.studioService
    this.logger = options.logger
  }

  list(): { chapters: PlaybookChapterSummary[]; roles: RolePresetSummary[] } {
    return {
      chapters: PLAYBOOK_CHAPTERS.map(toChapterSummary),
      roles: ROLE_PRESETS.map(toRoleSummary)
    }
  }

  getChapter(chapterId: string): PlaybookChapterDetail {
    const found = findPlaybookChapter(chapterId)
    if (!found) {
      throw new Error(`Unknown playbook chapter: "${chapterId}".`)
    }
    return {
      ...toChapterSummary(found),
      content: found.content
    }
  }

  getProjectConfig(projectId: string): ProjectPlaybookConfig {
    const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
    if (!trimmed) {
      throw new Error('Project id is required.')
    }
    const raw = this.settingsRepository.get(configKey(trimmed))
    if (!raw) {
      return defaultProjectConfig(trimmed)
    }
    try {
      const parsed = JSON.parse(raw) as Partial<ProjectPlaybookConfig>
      const enabledChapterIds = Array.isArray(parsed.enabledChapterIds)
        ? parsed.enabledChapterIds.filter(
            (id): id is string => typeof id === 'string' && Boolean(findPlaybookChapter(id))
          )
        : []
      const autoMatch =
        typeof parsed.autoMatch === 'boolean' ? parsed.autoMatch : true
      const defaultRoleId =
        typeof parsed.defaultRoleId === 'string' && findRolePreset(parsed.defaultRoleId)
          ? parsed.defaultRoleId
          : null
      return {
        projectId: trimmed,
        enabledChapterIds: Array.from(new Set(enabledChapterIds)),
        autoMatch,
        defaultRoleId
      }
    } catch {
      return defaultProjectConfig(trimmed)
    }
  }

  setProjectConfig(
    projectId: string,
    update: ProjectPlaybookConfigUpdate
  ): ProjectPlaybookConfig {
    const trimmed = typeof projectId === 'string' ? projectId.trim() : ''
    if (!trimmed) {
      throw new Error('Project id is required.')
    }
    if (!update || typeof update !== 'object' || Array.isArray(update)) {
      throw new Error('Playbook config update must be an object.')
    }
    const current = this.getProjectConfig(trimmed)
    const next: ProjectPlaybookConfig = {
      projectId: trimmed,
      enabledChapterIds:
        update.enabledChapterIds !== undefined
          ? validateChapterIds(update.enabledChapterIds)
          : current.enabledChapterIds,
      autoMatch:
        update.autoMatch !== undefined ? Boolean(update.autoMatch) : current.autoMatch,
      defaultRoleId:
        update.defaultRoleId !== undefined
          ? validateRoleId(update.defaultRoleId)
          : current.defaultRoleId
    }
    this.settingsRepository.set(configKey(trimmed), JSON.stringify(next))
    return next
  }

  buildTurnContext(options: {
    projectId: string
    roleId?: string | null
    explicitChapterIds?: string[]
    userMessage: string
    maxChars?: number
  }): TurnContextResult {
    const config = this.getProjectConfig(options.projectId)
    const maxChars =
      typeof options.maxChars === 'number' && options.maxChars > 200
        ? options.maxChars
        : MAX_CONTEXT_CHARS

    const effectiveRoleId =
      options.roleId !== undefined ? validateRoleId(options.roleId) : config.defaultRoleId
    const role = effectiveRoleId ? findRolePreset(effectiveRoleId) ?? null : null

    const orderedChapterIds: string[] = []
    const pushUnique = (id: string): void => {
      if (!orderedChapterIds.includes(id) && findPlaybookChapter(id)) {
        orderedChapterIds.push(id)
      }
    }

    if (Array.isArray(options.explicitChapterIds)) {
      for (const id of options.explicitChapterIds) {
        if (findPlaybookChapter(id)) {
          pushUnique(id)
        }
      }
    } else {
      for (const id of config.enabledChapterIds) {
        pushUnique(id)
      }
      if (role) {
        for (const id of role.defaultChapters) {
          pushUnique(id)
        }
      }
      if (config.autoMatch && orderedChapterIds.length < MAX_AUTO_CHAPTERS_PER_TURN) {
        const lower = options.userMessage.toLowerCase()
        const scored = PLAYBOOK_CHAPTERS.map((chapter) => ({
          id: chapter.id,
          score: scoreChapterMatch(chapter, lower)
        }))
          .filter((entry) => entry.score > 0 && !orderedChapterIds.includes(entry.id))
          .sort((a, b) => b.score - a.score)
        for (const entry of scored) {
          if (orderedChapterIds.length >= MAX_AUTO_CHAPTERS_PER_TURN) {
            break
          }
          pushUnique(entry.id)
        }
      }
    }

    if (!role && orderedChapterIds.length === 0) {
      return {
        promptPrefix: null,
        roleId: null,
        roleLabel: null,
        appliedChapters: []
      }
    }

    const sections: string[] = []
    let remaining = maxChars

    if (role) {
      const roleHeader = `[Roblue Specialist Role: ${role.label}]\n${role.systemInstruction}`
      if (roleHeader.length <= remaining) {
        sections.push(roleHeader)
        remaining -= roleHeader.length + 2
      } else {
        const clipped = roleHeader.slice(0, remaining)
        sections.push(clipped)
        remaining = 0
      }
    }

    const appliedChapters: Array<{ id: string; title: string }> = []
    if (orderedChapterIds.length > 0 && remaining > 80) {
      const intro = '[Roblue Roblox Playbook]'
      remaining -= intro.length + 2
      const chapterBlocks: string[] = []

      for (const id of orderedChapterIds) {
        const chapter = findPlaybookChapter(id)
        if (!chapter) continue
        if (chapter.content.length <= remaining) {
          chapterBlocks.push(chapter.content)
          appliedChapters.push({ id: chapter.id, title: chapter.title })
          remaining -= chapter.content.length + 2
        } else if (chapterBlocks.length === 0 && remaining > 120) {
          chapterBlocks.push(`${chapter.content.slice(0, remaining - 3).trimEnd()}...`)
          appliedChapters.push({ id: chapter.id, title: chapter.title })
          remaining = 0
          break
        }
      }

      if (chapterBlocks.length > 0) {
        sections.push(`${intro}\n\n${chapterBlocks.join('\n\n')}`)
      }
    }

    return {
      promptPrefix: sections.length > 0 ? sections.join('\n\n') : null,
      roleId: role?.id ?? null,
      roleLabel: role?.label ?? null,
      appliedChapters
    }
  }

  async mapProject(projectId: string): Promise<ProjectMapPreview> {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const rootDir = path.resolve(project.path)
    const serverScripts: string[] = []
    const clientScripts: string[] = []
    const modules: string[] = []
    const placeFiles: string[] = []
    let scannedCount = 0

    const walk = (dir: string): void => {
      if (scannedCount >= MAX_SCAN_FILES) return
      let entries: string[] = []
      try {
        entries = readdirSync(dir)
      } catch {
        return
      }
      entries.sort((a, b) => a.localeCompare(b))
      for (const name of entries) {
        if (scannedCount >= MAX_SCAN_FILES) return
        if (IGNORED_DIRS.has(name)) continue
        const full = path.join(dir, name)
        let stats
        try {
          stats = lstatSync(full)
        } catch {
          continue
        }
        if (stats.isSymbolicLink()) continue
        if (stats.isDirectory()) {
          walk(full)
          continue
        }
        if (!stats.isFile()) continue
        scannedCount += 1
        const rel = path.relative(rootDir, full).replace(/\\/g, '/')
        const lower = name.toLowerCase()
        if (lower.endsWith('.rbxlx') || lower.endsWith('.rbxl')) {
          placeFiles.push(rel)
        } else if (lower.endsWith('.server.luau') || lower.endsWith('.server.lua')) {
          serverScripts.push(rel)
        } else if (lower.endsWith('.client.luau') || lower.endsWith('.client.lua')) {
          clientScripts.push(rel)
        } else if (lower.endsWith('.luau') || lower.endsWith('.lua')) {
          modules.push(rel)
        }
      }
    }

    walk(rootDir)

    const projectJsonPath = path.join(rootDir, 'default.project.json')
    const rojoMappings = existsSync(projectJsonPath)
      ? summarizeRojoTree(readFileSync(projectJsonPath, 'utf8'))
      : []

    let assetCount: number | null = null
    const catalogPath = path.join(rootDir, 'assets', 'catalog.json')
    if (existsSync(catalogPath)) {
      try {
        const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as { assets?: unknown[] }
        if (Array.isArray(catalog.assets)) {
          assetCount = catalog.assets.length
        }
      } catch {
        assetCount = null
      }
    }

    const hasRokit = existsSync(path.join(rootDir, 'rokit.toml'))
    const hasWally = existsSync(path.join(rootDir, 'wally.toml'))
    const hasSelene = existsSync(path.join(rootDir, 'selene.toml'))
    const hasStylua = existsSync(path.join(rootDir, 'stylua.toml'))

    let studioSummaryLine: string | null = null
    let includedStudioSummary = false
    if (this.studioService?.getCockpitStatus) {
      try {
        const status = await this.studioService.getCockpitStatus(projectId, false)
        if (status.mcp.state === 'connected' && status.studios.length > 0) {
          const names = status.studios.slice(0, 3).map((s) => `${s.name}${s.isPlaying ? ' (playing)' : ''}`)
          studioSummaryLine = `- Connected Studio instance(s): ${names.join(', ')}`
          includedStudioSummary = true
        }
      } catch (error) {
        this.logger.warn('Skipping live Studio summary during project mapping', {
          projectId,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }

    const listPreview = (items: string[], max = 12): string[] => {
      if (items.length === 0) return ['  - (none found)']
      const shown = items.slice(0, max).map((item) => `  - \`${item}\``)
      if (items.length > max) {
        shown.push(`  - ... (+${items.length - max} more)`)
      }
      return shown
    }

    const lines: string[] = [
      PROJECT_MAP_START_MARKER,
      '## Project Architecture Map',
      '',
      `Generated from local files on ${new Date().toISOString().slice(0, 10)} for **${project.name}**.`,
      '',
      '### Toolchain & Files',
      `- Rojo mappings: ${rojoMappings.length > 0 ? rojoMappings.length : 'not detected'}`,
      `- Toolchain configs: ${[
        hasRokit ? 'rokit.toml' : null,
        hasWally ? 'wally.toml' : null,
        hasSelene ? 'selene.toml' : null,
        hasStylua ? 'stylua.toml' : null
      ]
        .filter(Boolean)
        .join(', ') || 'none detected'}`,
      `- Place file(s): ${placeFiles.length > 0 ? placeFiles.map((f) => `\`${f}\``).join(', ') : 'none detected'}`,
      ...(assetCount !== null ? [`- 3D Asset Catalog entries: ${assetCount}`] : []),
      ...(studioSummaryLine ? [studioSummaryLine] : []),
      ...(rojoMappings.length > 0
        ? ['', '### Rojo Tree Mappings', ...rojoMappings.map((m) => `- ${m}`)]
        : []),
      '',
      `### Scripts & Modules (${serverScripts.length + clientScripts.length} scripts, ${modules.length} modules)`,
      `- Server scripts (${serverScripts.length}):`,
      ...listPreview(serverScripts),
      `- Client scripts (${clientScripts.length}):`,
      ...listPreview(clientScripts),
      `- Shared/other modules (${modules.length}):`,
      ...listPreview(modules),
      PROJECT_MAP_END_MARKER
    ]

    const markdown = lines.join('\n')
    const agentsPath = path.join(rootDir, 'AGENTS.md')
    let existingAgentsMd: string | null = null
    if (existsSync(agentsPath)) {
      try {
        const info = lstatSync(agentsPath)
        if (info.isFile() && !info.isSymbolicLink() && info.size <= MAX_AGENTS_MD_BYTES) {
          existingAgentsMd = readFileSync(agentsPath, 'utf8')
        }
      } catch {
        existingAgentsMd = null
      }
    }

    return {
      projectId,
      markdown,
      existingAgentsMd,
      mergedAgentsMd: mergeAgentsMdWithMap(existingAgentsMd, markdown),
      includedStudioSummary,
      scriptCount: serverScripts.length + clientScripts.length,
      moduleCount: modules.length
    }
  }

  async applyProjectMap(
    projectId: string,
    mergedAgentsMd: string
  ): Promise<{ saved: boolean; path: string }> {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    if (typeof mergedAgentsMd !== 'string' || !mergedAgentsMd.trim()) {
      throw new Error('AGENTS.md content cannot be empty.')
    }
    if (Buffer.byteLength(mergedAgentsMd, 'utf8') > MAX_AGENTS_MD_BYTES) {
      throw new Error('AGENTS.md content exceeds the 128 KB limit.')
    }

    const rootDir = path.resolve(project.path)
    const agentsPath = path.join(rootDir, 'AGENTS.md')
    if (!isPathInsideRoot(rootDir, agentsPath)) {
      throw new Error('Refusing to write AGENTS.md outside the project folder.')
    }
    if (existsSync(agentsPath)) {
      const info = lstatSync(agentsPath)
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error('Refusing to overwrite a symlink or non-file AGENTS.md.')
      }
    }
    // Verify parent directory is real and inside project root.
    if (!statSync(rootDir).isDirectory()) {
      throw new Error('Project folder is not a directory.')
    }

    await mkdir(rootDir, { recursive: true })
    const tempPath = path.join(rootDir, `.AGENTS.md.tmp-${process.pid}-${Date.now()}`)
    try {
      await writeFile(tempPath, mergedAgentsMd, 'utf8')
      await rename(tempPath, agentsPath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined)
      throw error
    }

    return { saved: true, path: 'AGENTS.md' }
  }
}
