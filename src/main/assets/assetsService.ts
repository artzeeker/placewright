import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import type {
  AssetBinaryPayload,
  AssetCatalogSyncResult,
  AssetEditParams,
  AssetExportResult,
  AssetGenerateRequest,
  AssetGenerationEvent,
  AssetImportBufferInput,
  AssetLodReport,
  AssetMetaUpdateInput,
  AssetRefineRequest,
  AssetRevisionSummary,
  AssetRigPreset,
  AssetSessionMessage,
  AssetSourceFormat,
  AssetSplitResult,
  AssetStylePreset,
  AssetTemplateSummary,
  AssetUploadEvent,
  AssetUploadResult,
  AssetUploadRouteStatus,
  AssetVisualCritiqueRequest,
  AssetVisualCritiqueResult,
  AgentId,
  DirectApiProviderId,
  ProceduralParamDef,
  ProceduralParamValues,
  Project,
  ProjectAssetBudgetEntry,
  ProjectAssetBudgetSummary,
  ProjectAssetDetail,
  ProjectAssetSummary,
  RobloxAssetPreset,
  RobloxAssetProfile,
  RobloxOpenCloudStatus,
  RobloxValidationReport,
  StudioAssetInsertCapabilities,
  StudioAssetUploadCapabilities,
  StudioInsertAssetRequest,
  StudioInsertAssetResult,
  StudioPermissionRequestResult,
  AssetKind
} from '@shared/contracts'
import type { AssetRepository, StoredProjectAsset } from '../database/assetRepository'
import type { AgentService } from '../agents/agentService'
import type { Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { ProjectService } from '../projects/projectService'
import type { SettingsService } from '../settings/settingsService'
import {
  syncProjectAssetCatalog,
  writeAtomic,
  type CatalogAssetEntry
} from './assetCatalogSync'
import {
  DEFAULT_EDIT_PARAMS,
  applyAssetEdits,
  computeAutoFixEdits
} from './assetProcessor'
import { glbBufferToObj, objToGlbBuffer } from './objCodec'
import { isPng, unpackOrmChannelPng } from './pngCodec'
import { ProceduralAgentService } from './proceduralAgentService'
import { compileProceduralCode } from './proceduralCompiler'
import { findAssetTemplate, listAssetTemplates } from './proceduralTemplates'
import { validateGlbBuffer } from './robloxValidator'
import { generateAssetLods } from './assetLodService'
import { extractAllPartsGlb, extractPartGlb } from './assetSplitter'
import { glbBufferToRbxmx } from './rbxmxExporter'
import type { RobloxUploadService } from './robloxUploadService'
import type { StudioService } from '../studio/studioService'

export const LARGE_ASSET_WARNING_BYTES = 10 * 1024 * 1024
export const MAX_IMPORT_BYTES = 40 * 1024 * 1024

interface StoredAssetRevision extends AssetRevisionSummary {
  code: string
}

const MAX_STORED_REVISIONS = 20
const MAX_SESSION_MESSAGES = 80

interface StoredAssetMetaFile {
  schemaVersion: 1
  id: string
  slug: string
  name: string
  kind: AssetKind
  sourceFormat: AssetSourceFormat
  profile: RobloxAssetProfile
  robloxAssetId: string | null
  prompt: string | null
  style: AssetStylePreset | null
  paramsSchema: ProceduralParamDef[]
  paramValues: ProceduralParamValues
  editParams: AssetEditParams
  robloxPreset: RobloxAssetPreset
  rigPreset?: AssetRigPreset
  validation: RobloxValidationReport
  lastAgentId?: AgentId | null
  lastModelId?: string | null
  lastEffort?: string | null
  sessionMessages?: AssetSessionMessage[]
  revisions?: StoredAssetRevision[]
  createdAt: string
  updatedAt: string
}

export interface AssetsServiceOptions {
  repository: AssetRepository
  projectService: ProjectService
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
  robloxUploadService?: RobloxUploadService
  studioService?: StudioService
  emitGenerationEvent?: (event: AssetGenerationEvent) => void
  emitUploadEvent?: (event: AssetUploadEvent) => void
}

function defaultPreset(validation?: RobloxValidationReport): RobloxAssetPreset {
  return {
    collisionFidelity: validation?.recommendedCollision ?? 'Box',
    renderFidelity: 'Automatic',
    anchored: true,
    canCollide: true,
    castShadow: true,
    doubleSided: false
  }
}

export function slugifyAssetName(raw: string): string {
  const slug = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return slug || 'asset'
}

function assertSafeSlug(slug: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    throw new Error(`Invalid asset slug: "${slug}".`)
  }
  return slug
}

function defaultParamValues(schema: ProceduralParamDef[]): ProceduralParamValues {
  const out: ProceduralParamValues = {}
  for (const field of schema) {
    out[field.key] = field.default
  }
  return out
}

function mergeParamValues(
  schema: ProceduralParamDef[],
  existing: ProceduralParamValues,
  overrides: ProceduralParamValues
): ProceduralParamValues {
  const out = defaultParamValues(schema)
  for (const field of schema) {
    const candidate = overrides[field.key] ?? existing[field.key]
    if (field.type === 'number' && typeof candidate === 'number' && Number.isFinite(candidate)) {
      out[field.key] = Math.max(field.min, Math.min(field.max, candidate))
    } else if (field.type === 'color' && typeof candidate === 'string') {
      out[field.key] = candidate
    } else if (field.type === 'boolean' && typeof candidate === 'boolean') {
      out[field.key] = candidate
    } else if (
      field.type === 'select' &&
      typeof candidate === 'string' &&
      field.options.some((o) => o.value === candidate)
    ) {
      out[field.key] = candidate
    }
  }
  return out
}

function normalizeEditParams(raw: Partial<AssetEditParams> | undefined): AssetEditParams {
  return {
    ...DEFAULT_EDIT_PARAMS,
    ...(raw ?? {}),
    rotationDeg: {
      ...DEFAULT_EDIT_PARAMS.rotationDeg,
      ...(raw?.rotationDeg ?? {})
    },
    hiddenNodeNames: Array.isArray(raw?.hiddenNodeNames)
      ? raw.hiddenNodeNames.filter((x): x is string => typeof x === 'string')
      : []
  }
}

function parseMeta(raw: string): StoredAssetMetaFile | null {
  try {
    const parsed = JSON.parse(raw) as StoredAssetMetaFile
    if (!parsed || typeof parsed !== 'object' || !parsed.validation) return null
    return parsed
  } catch {
    return null
  }
}

function normalizeRobloxAssetId(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^rbxassetid:\/\/\d+$/i.test(trimmed)) {
    return `rbxassetid://${trimmed.split('://')[1]}`
  }
  if (/^\d+$/.test(trimmed)) {
    return `rbxassetid://${trimmed}`
  }
  throw new Error('Roblox Asset ID must be numeric or rbxassetid://<digits>.')
}

export class AssetsService {
  private readonly repository: AssetRepository
  private readonly projectService: ProjectService
  private readonly logger: Logger
  private readonly agent: ProceduralAgentService
  private readonly robloxUploadService?: RobloxUploadService
  private readonly studioService?: StudioService
  private readonly emitGenerationEvent?: (event: AssetGenerationEvent) => void
  private readonly emitUploadEvent?: (event: AssetUploadEvent) => void
  private readonly mcpUploadControllers = new Map<string, AbortController>()

  constructor(options: AssetsServiceOptions) {
    this.repository = options.repository
    this.projectService = options.projectService
    this.logger = options.logger
    this.robloxUploadService = options.robloxUploadService
    this.studioService = options.studioService
    this.emitGenerationEvent = options.emitGenerationEvent
    this.emitUploadEvent = options.emitUploadEvent
    this.agent = new ProceduralAgentService({
      agentService: options.agentService,
      settingsService: options.settingsService,
      supervisor: options.supervisor,
      logger: options.logger,
      appVersion: options.appVersion,
      getDirectApiAuth: options.getDirectApiAuth,
      emitEvent: options.emitGenerationEvent
    })
  }

  listTemplates(): AssetTemplateSummary[] {
    return listAssetTemplates()
  }

  cancelGenerate(jobId?: string): void {
    this.agent.cancel(jobId)
  }

  cancelUpload(jobId?: string): void {
    this.robloxUploadService?.cancel(jobId)
    if (jobId) {
      this.mcpUploadControllers.get(jobId)?.abort()
      return
    }
    for (const controller of this.mcpUploadControllers.values()) {
      controller.abort()
    }
  }

  async shutdown(): Promise<void> {
    this.robloxUploadService?.cancel()
    await this.agent.shutdown()
  }

  private requireProject(projectId: string): Project {
    const project = this.projectService.findById(projectId)
    if (!project) throw new Error('Project not found.')
    if (!project.exists) throw new Error(`Project folder not found: ${project.path}`)
    return project
  }

  private assetDir(project: Project, slug: string): string {
    const safeSlug = assertSafeSlug(slug)
    const root = path.resolve(project.path, 'assets', 'models')
    const full = path.resolve(root, safeSlug)
    if (!full.startsWith(`${root}${path.sep}`)) {
      throw new Error('Asset path escaped project directory.')
    }
    return full
  }

  private readThumbnailDataUrl(project: Project, slug: string): string | null {
    try {
      const thumbPath = path.join(this.assetDir(project, slug), 'thumbnail.png')
      if (!existsSync(thumbPath)) return null
      // Read synchronously? Wait, better to stay helper sync or make async. Let's use async wrapper.
      return thumbPath
    } catch {
      return null
    }
  }

  private async loadThumbnailDataUrl(project: Project, slug: string): Promise<string | null> {
    const thumbPath = this.readThumbnailDataUrl(project, slug)
    if (!thumbPath) return null
    try {
      const data = await readFile(thumbPath)
      if (!isPng(data) || data.byteLength > 2 * 1024 * 1024) return null
      return `data:image/png;base64,${data.toString('base64')}`
    } catch {
      return null
    }
  }

  private async toSummary(
    project: Project,
    record: StoredProjectAsset
  ): Promise<ProjectAssetSummary> {
    const thumbnailDataUrl = await this.loadThumbnailDataUrl(project, record.slug)
    return {
      id: record.id,
      projectId: record.projectId,
      slug: record.slug,
      name: record.name,
      kind: record.kind,
      sourceFormat: record.sourceFormat,
      profile: record.profile,
      status: record.status,
      score: record.score,
      totalTriangles: record.totalTriangles,
      meshCount: record.meshCount,
      fileSizeBytes: record.fileSizeBytes,
      dimensionsStuds: record.dimensionsStuds,
      robloxAssetId: record.robloxAssetId,
      prompt: record.prompt,
      style: record.style,
      relativeDir: `assets/models/${record.slug}`,
      modelRelativePath: `assets/models/${record.slug}/model.glb`,
      thumbnailDataUrl,
      largeFileWarning: record.fileSizeBytes >= LARGE_ASSET_WARNING_BYTES,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    }
  }

  private async toDetail(
    project: Project,
    record: StoredProjectAsset
  ): Promise<ProjectAssetDetail> {
    const summary = await this.toSummary(project, record)
    const dir = this.assetDir(project, record.slug)
    const meta = parseMeta(record.metaJson)
    const modelPath = path.join(dir, 'model.glb')
    const sourcePath = path.join(dir, 'source.glb')
    const genPath = path.join(dir, 'generator.js')

    let validation = meta?.validation
    if (!validation && existsSync(modelPath)) {
      const glb = await readFile(modelPath)
      validation = await validateGlbBuffer(glb, record.profile)
    }
    if (!validation) {
      throw new Error(`Asset metadata and model file are missing for "${record.slug}".`)
    }

    let generatorCode: string | null = null
    if (existsSync(genPath)) {
      generatorCode = await readFile(genPath, 'utf8')
    }

    return {
      ...summary,
      generatorCode,
      paramsSchema: meta?.paramsSchema ?? [],
      paramValues: meta?.paramValues ?? {},
      editParams: normalizeEditParams(meta?.editParams),
      hasSourceBackup: existsSync(sourcePath),
      validation,
      robloxPreset: meta?.robloxPreset ?? defaultPreset(validation),
      rigPreset: meta?.rigPreset ?? 'none',
      sessionMessages: Array.isArray(meta?.sessionMessages) ? meta.sessionMessages : [],
      revisions: Array.isArray(meta?.revisions)
        ? meta.revisions.map((rev) => ({
            id: rev.id,
            number: rev.number,
            summary: rev.summary,
            agentName: rev.agentName,
            modelId: rev.modelId,
            triangles: rev.triangles,
            score: rev.score,
            status: rev.status,
            createdAt: rev.createdAt
          }))
        : [],
      lastAgentId: meta?.lastAgentId ?? null,
      lastModelId: meta?.lastModelId ?? null,
      lastEffort: meta?.lastEffort ?? null
    }
  }

  private uniqueSlug(project: Project, desiredName: string): string {
    const base = slugifyAssetName(desiredName)
    let candidate = base
    let counter = 2
    while (
      this.repository.findBySlug(project.id, candidate) ||
      existsSync(path.join(project.path, 'assets', 'models', candidate))
    ) {
      candidate = `${base}-${counter}`
      counter += 1
    }
    return candidate
  }

  private async reconcileFromDisk(project: Project): Promise<void> {
    const modelsDir = path.join(project.path, 'assets', 'models')
    if (!existsSync(modelsDir)) return
    let entries: string[] = []
    try {
      entries = readdirSync(modelsDir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry)) continue
      const dir = path.join(modelsDir, entry)
      try {
        if (!statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      const metaPath = path.join(dir, 'asset.meta.json')
      const modelPath = path.join(dir, 'model.glb')
      if (!existsSync(metaPath) || !existsSync(modelPath)) continue
      if (this.repository.findBySlug(project.id, entry)) continue
      try {
        const rawMeta = await readFile(metaPath, 'utf8')
        const meta = parseMeta(rawMeta)
        if (!meta) continue
        const modelStat = statSync(modelPath)
        this.repository.upsert({
          id: meta.id || randomUUID(),
          projectId: project.id,
          slug: entry,
          name: meta.name || entry,
          kind: meta.kind,
          sourceFormat: meta.sourceFormat,
          profile: meta.profile,
          status: meta.validation.status,
          score: meta.validation.score,
          totalTriangles: meta.validation.totalTriangles,
          meshCount: meta.validation.meshCount,
          fileSizeBytes: modelStat.size,
          dimensionsStuds: meta.validation.dimensionsStuds,
          robloxAssetId: meta.robloxAssetId ?? null,
          prompt: meta.prompt ?? null,
          style: meta.style ?? null,
          metaJson: rawMeta,
          createdAt: meta.createdAt || new Date().toISOString(),
          updatedAt: meta.updatedAt || new Date().toISOString()
        })
      } catch {
        // Skip unreadable entries gracefully.
      }
    }
  }

  async list(projectId: string): Promise<ProjectAssetSummary[]> {
    const project = this.requireProject(projectId)
    await this.reconcileFromDisk(project)
    const rows = this.repository.listByProject(project.id)
    const result: ProjectAssetSummary[] = []
    for (const row of rows) {
      if (!existsSync(path.join(this.assetDir(project, row.slug), 'model.glb'))) {
        continue
      }
      result.push(await this.toSummary(project, row))
    }
    return result
  }

  async get(projectId: string, assetId: string): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    return this.toDetail(project, row)
  }

  private requireAssetRecord(projectId: string, assetId: string): StoredProjectAsset {
    const record = this.repository.findById(assetId)
    if (!record || record.projectId !== projectId) {
      throw new Error('Asset not found.')
    }
    return record
  }

  async readBinary(
    projectId: string,
    assetId: string,
    variant: 'model' | 'source' | 'lod1' | 'lod2' = 'model'
  ): Promise<AssetBinaryPayload> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    let fullPath: string
    if (variant === 'source') {
      fullPath = path.join(dir, 'source.glb')
      if (!existsSync(fullPath)) fullPath = path.join(dir, 'model.glb')
    } else if (variant === 'lod1' || variant === 'lod2') {
      fullPath = path.join(dir, 'lods', `${variant}.glb`)
      if (!existsSync(fullPath)) {
        throw new Error(`${variant.toUpperCase()} has not been generated yet. Click "Generate LODs" first.`)
      }
    } else {
      fullPath = path.join(dir, 'model.glb')
    }
    const buf = await readFile(fullPath)
    return {
      bytes: new Uint8Array(buf),
      mimeType: 'model/gltf-binary',
      fileName: variant === 'model' ? `${row.slug}.glb` : `${row.slug}_${variant}.glb`,
      fileSizeBytes: buf.byteLength
    }
  }

  private async persistAsset(
    project: Project,
    meta: StoredAssetMetaFile,
    files: {
      modelGlb: Uint8Array
      sourceGlb?: Uint8Array
      generatorCode?: string | null
      preserveLods?: boolean
    }
  ): Promise<ProjectAssetDetail> {
    const dir = this.assetDir(project, meta.slug)
    await mkdir(dir, { recursive: true })
    if (files.sourceGlb) {
      await writeAtomic(path.join(dir, 'source.glb'), files.sourceGlb)
    }
    await writeAtomic(path.join(dir, 'model.glb'), files.modelGlb)
    if (!files.preserveLods) {
      await rm(path.join(dir, 'lods'), { recursive: true, force: true }).catch(() => undefined)
    }
    if (typeof files.generatorCode === 'string') {
      await writeAtomic(path.join(dir, 'generator.js'), files.generatorCode)
    }
    const metaJson = `${JSON.stringify(meta, null, 2)}\n`
    await writeAtomic(path.join(dir, 'asset.meta.json'), metaJson)

    const stored: StoredProjectAsset = {
      id: meta.id,
      projectId: project.id,
      slug: meta.slug,
      name: meta.name,
      kind: meta.kind,
      sourceFormat: meta.sourceFormat,
      profile: meta.profile,
      status: meta.validation.status,
      score: meta.validation.score,
      totalTriangles: meta.validation.totalTriangles,
      meshCount: meta.validation.meshCount,
      fileSizeBytes: files.modelGlb.byteLength,
      dimensionsStuds: meta.validation.dimensionsStuds,
      robloxAssetId: meta.robloxAssetId,
      prompt: meta.prompt,
      style: meta.style,
      metaJson,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    }
    this.repository.upsert(stored)
    await this.syncCatalog(project.id)
    return this.toDetail(project, stored)
  }

  async syncCatalog(projectId: string): Promise<AssetCatalogSyncResult> {
    const project = this.requireProject(projectId)
    const rows = this.repository.listByProject(project.id)
    const entries: CatalogAssetEntry[] = []
    for (const row of rows) {
      const meta = parseMeta(row.metaJson)
      entries.push({
        slug: row.slug,
        name: row.name,
        kind: row.kind,
        profile: row.profile,
        status: row.status,
        score: row.score,
        totalTriangles: row.totalTriangles,
        fileSizeBytes: row.fileSizeBytes,
        dimensionsStuds: row.dimensionsStuds,
        modelPath: `assets/models/${row.slug}/model.glb`,
        robloxAssetId: row.robloxAssetId,
        preset: meta?.robloxPreset ?? defaultPreset(),
        updatedAt: row.updatedAt
      })
    }
    return syncProjectAssetCatalog(project.path, entries)
  }

  async createFromTemplate(
    projectId: string,
    templateId: string,
    customName?: string
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const tpl = findAssetTemplate(templateId)
    if (!tpl) {
      throw new Error(`Unknown starter template: "${templateId}".`)
    }
    const compiled = await compileProceduralCode(tpl.code, {})
    const validation = await validateGlbBuffer(compiled.glb, tpl.profile)
    const name = customName?.trim() || tpl.name
    const slug = this.uniqueSlug(project, name)
    const now = new Date().toISOString()

    const meta: StoredAssetMetaFile = {
      schemaVersion: 1,
      id: randomUUID(),
      slug,
      name,
      kind: 'procedural',
      sourceFormat: 'procedural',
      profile: tpl.profile,
      robloxAssetId: null,
      prompt: tpl.description,
      style: tpl.style,
      paramsSchema: compiled.paramsSchema,
      paramValues: defaultParamValues(compiled.paramsSchema),
      editParams: { ...DEFAULT_EDIT_PARAMS },
      robloxPreset: defaultPreset(validation),
      validation,
      createdAt: now,
      updatedAt: now
    }

    return this.persistAsset(project, meta, {
      modelGlb: compiled.glb,
      sourceGlb: compiled.glb,
      generatorCode: tpl.code
    })
  }

  async importFile(
    projectId: string,
    filePath: string,
    profile: RobloxAssetProfile = 'prop'
  ): Promise<ProjectAssetDetail> {
    this.requireProject(projectId)
    const resolved = path.resolve(filePath)
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new Error(`File not found: ${resolved}`)
    }
    const info = statSync(resolved)
    if (info.size > MAX_IMPORT_BYTES) {
      throw new Error('Model file exceeds maximum import size (40 MB).')
    }
    const ext = path.extname(resolved).toLowerCase()
    const baseName = path.basename(resolved, ext)
    const raw = await readFile(resolved)

    if (ext === '.glb') {
      return this.importBuffer({
        projectId,
        fileName: path.basename(resolved),
        bytes: new Uint8Array(raw),
        sourceFormat: 'glb',
        name: baseName,
        profile
      })
    }

    if (ext === '.obj') {
      const objText = raw.toString('utf8')
      let mtlText: string | undefined
      const mtlMatch = /^mtllib\s+(.+)$/im.exec(objText)
      if (mtlMatch?.[1]) {
        const mtlCandidate = path.resolve(path.dirname(resolved), mtlMatch[1].trim())
        if (mtlCandidate.startsWith(path.dirname(resolved)) && existsSync(mtlCandidate)) {
          mtlText = await readFile(mtlCandidate, 'utf8')
        }
      }
      const glb = await objToGlbBuffer(objText, mtlText)
      return this.importBuffer({
        projectId,
        fileName: `${baseName}.glb`,
        bytes: glb,
        sourceFormat: 'obj',
        name: baseName,
        profile
      })
    }

    if (ext === '.gltf') {
      const io = new NodeIO()
      const doc = await io.read(resolved)
      const glb = await io.writeBinary(doc)
      return this.importBuffer({
        projectId,
        fileName: `${baseName}.glb`,
        bytes: glb,
        sourceFormat: 'gltf',
        name: baseName,
        profile
      })
    }

    if (ext === '.fbx') {
      throw new Error(
        'FBX conversion runs in the renderer viewport. Use the "Import 3D File" button or drop the FBX into the Assets view.'
      )
    }

    throw new Error(`Unsupported 3D format "${ext}". Use .glb, .gltf, .obj, or .fbx.`)
  }

  async importBuffer(input: AssetImportBufferInput): Promise<ProjectAssetDetail> {
    const project = this.requireProject(input.projectId)
    if (input.bytes.byteLength === 0) {
      throw new Error('Imported file is empty.')
    }
    if (input.bytes.byteLength > MAX_IMPORT_BYTES) {
      throw new Error('Imported file exceeds maximum import size (40 MB).')
    }
    const profile: RobloxAssetProfile = input.profile ?? 'prop'
    let glbBytes = new Uint8Array(input.bytes)
    const format: AssetSourceFormat = input.sourceFormat ?? 'glb'
    const ext = path.extname(input.fileName).toLowerCase()

    if (ext === '.obj' && format === 'obj') {
      glbBytes = new Uint8Array(await objToGlbBuffer(Buffer.from(input.bytes).toString('utf8')))
    } else if (ext === '.gltf' && format === 'gltf') {
      const io = new NodeIO()
      const json = JSON.parse(Buffer.from(input.bytes).toString('utf8'))
      const doc = await io.readJSON({ json, resources: {} })
      glbBytes = new Uint8Array(await io.writeBinary(doc))
    }

    const validation = await validateGlbBuffer(glbBytes, profile)
    const cleanName = (input.name?.trim() || path.basename(input.fileName, ext)).slice(0, 80)
    const slug = this.uniqueSlug(project, cleanName)
    const now = new Date().toISOString()

    const meta: StoredAssetMetaFile = {
      schemaVersion: 1,
      id: randomUUID(),
      slug,
      name: cleanName,
      kind: 'imported',
      sourceFormat: format,
      profile,
      robloxAssetId: null,
      prompt: null,
      style: null,
      paramsSchema: [],
      paramValues: {},
      editParams: { ...DEFAULT_EDIT_PARAMS, pivotMode: 'original' },
      robloxPreset: defaultPreset(validation),
      validation,
      createdAt: now,
      updatedAt: now
    }

    return this.persistAsset(project, meta, {
      modelGlb: glbBytes,
      sourceGlb: glbBytes
    })
  }

  async generate(request: AssetGenerateRequest): Promise<ProjectAssetDetail> {
    const project = this.requireProject(request.projectId)
    const prompt = request.prompt.trim()
    if (!prompt) throw new Error('Describe the 3D asset you want to generate.')
    const jobId = randomUUID()

    try {
      const generated = await this.agent.generate(project, request, jobId)
      const displayName =
        request.name?.trim() ||
        prompt
          .split(/\s+/)
          .slice(0, 4)
          .join(' ')
          .slice(0, 48) ||
        'Generated Asset'
      const slug = this.uniqueSlug(project, displayName)
      const now = new Date().toISOString()
      const revId = randomUUID()
      const initialRevision: StoredAssetRevision = {
        id: revId,
        number: 1,
        summary: prompt.slice(0, 120),
        agentName: generated.agentName,
        modelId: generated.modelId,
        effort: generated.effort,
        triangles: generated.validation.totalTriangles,
        score: generated.validation.score,
        status: generated.validation.status,
        createdAt: now,
        code: generated.code
      }
      const initialMessages: AssetSessionMessage[] = [
        {
          id: randomUUID(),
          role: 'user',
          text: prompt,
          agentId: generated.agentId,
          agentName: generated.agentName,
          modelId: generated.modelId,
          effort: generated.effort,
          createdAt: now
        },
        {
          id: randomUUID(),
          role: 'assistant',
          text: `Generated v1 (${generated.validation.totalTriangles.toLocaleString()} tris, score ${generated.validation.score}/100) using ${generated.agentName}.`,
          agentId: generated.agentId,
          agentName: generated.agentName,
          modelId: generated.modelId,
          effort: generated.effort,
          revisionId: revId,
          revisionNumber: 1,
          triangles: generated.validation.totalTriangles,
          score: generated.validation.score,
          status: generated.validation.status,
          createdAt: now
        }
      ]
      const meta: StoredAssetMetaFile = {
        schemaVersion: 1,
        id: randomUUID(),
        slug,
        name: displayName,
        kind: 'procedural',
        sourceFormat: 'procedural',
        profile: request.profile,
        robloxAssetId: null,
        prompt,
        style: request.style,
        paramsSchema: generated.compiled.paramsSchema,
        paramValues: defaultParamValues(generated.compiled.paramsSchema),
        editParams: { ...DEFAULT_EDIT_PARAMS },
        robloxPreset: defaultPreset(generated.validation),
        validation: generated.validation,
        lastAgentId: generated.agentId,
        lastModelId: generated.modelId,
        lastEffort: generated.effort,
        sessionMessages: initialMessages,
        revisions: [initialRevision],
        createdAt: now,
        updatedAt: now
      }
      const saved = await this.persistAsset(project, meta, {
        modelGlb: generated.compiled.glb,
        sourceGlb: generated.compiled.glb,
        generatorCode: generated.code
      })
      this.emitGenerationEvent?.({
        jobId,
        projectId: project.id,
        phase: 'done',
        message: `Generated "${saved.name}" (${saved.totalTriangles.toLocaleString()} tris) in ${generated.attempts} attempt(s).`,
        attempt: generated.attempts,
        assetId: saved.id
      })
      return saved
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitGenerationEvent?.({
        jobId,
        projectId: project.id,
        phase: /cancelled/i.test(msg) ? 'cancelled' : 'error',
        message: msg,
        attempt: 1,
        error: msg
      })
      throw error
    }
  }

  async refine(request: AssetRefineRequest): Promise<ProjectAssetDetail> {
    const project = this.requireProject(request.projectId)
    const row = this.requireAssetRecord(project.id, request.assetId)
    const detail = await this.toDetail(project, row)
    if (detail.kind !== 'procedural' || !detail.generatorCode) {
      throw new Error('Only procedural code-based assets can be refined with AI.')
    }
    const jobId = randomUUID()
    try {
      const prevMeta = parseMeta(row.metaJson)!
      const prevMessages = Array.isArray(prevMeta.sessionMessages)
        ? prevMeta.sessionMessages
        : []
      const prevRevisions: StoredAssetRevision[] = Array.isArray(prevMeta.revisions)
        ? [...prevMeta.revisions]
        : []
      // Preserve starter template / pre-session code as v1 so users can always restore it.
      if (prevRevisions.length === 0 && detail.generatorCode) {
        prevRevisions.push({
          id: randomUUID(),
          number: 1,
          summary: 'Original starter version',
          agentName: null,
          modelId: null,
          triangles: detail.validation.totalTriangles,
          score: detail.validation.score,
          status: detail.validation.status,
          createdAt: detail.createdAt,
          code: detail.generatorCode
        })
      }

      const generated = await this.agent.refine(
        project,
        detail.profile,
        detail.generatorCode,
        detail.paramValues,
        detail.validation,
        request.instruction,
        jobId,
        {
          agentId: request.agentId,
          modelId: request.modelId,
          effort: request.effort,
          history: prevMessages
        }
      )
      const nextParams = mergeParamValues(
        generated.compiled.paramsSchema,
        detail.paramValues,
        {}
      )
      const editedGlb = await applyAssetEdits(generated.compiled.glb, detail.editParams)
      const validation = await validateGlbBuffer(editedGlb, detail.profile)
      const now = new Date().toISOString()
      const nextNumber =
        prevRevisions.reduce((max, rev) => Math.max(max, rev.number), 0) + 1
      const revId = randomUUID()
      const newRevision: StoredAssetRevision = {
        id: revId,
        number: nextNumber,
        summary: request.instruction.trim().slice(0, 120),
        agentName: generated.agentName,
        modelId: generated.modelId,
        effort: generated.effort,
        triangles: validation.totalTriangles,
        score: validation.score,
        status: validation.status,
        createdAt: now,
        code: generated.code
      }
      const nextRevisions = [...prevRevisions, newRevision].slice(-MAX_STORED_REVISIONS)
      const nextMessages: AssetSessionMessage[] = [
        ...prevMessages,
        {
          id: randomUUID(),
          role: 'user' as const,
          text: request.instruction.trim(),
          agentId: generated.agentId,
          agentName: generated.agentName,
          modelId: generated.modelId,
          effort: generated.effort,
          createdAt: now
        },
        {
          id: randomUUID(),
          role: 'assistant' as const,
          text: `Updated to v${nextNumber} (${validation.totalTriangles.toLocaleString()} tris, score ${validation.score}/100) using ${generated.agentName}.`,
          agentId: generated.agentId,
          agentName: generated.agentName,
          modelId: generated.modelId,
          effort: generated.effort,
          revisionId: revId,
          revisionNumber: nextNumber,
          triangles: validation.totalTriangles,
          score: validation.score,
          status: validation.status,
          createdAt: now
        }
      ].slice(-MAX_SESSION_MESSAGES)

      const nextMeta: StoredAssetMetaFile = {
        ...prevMeta,
        paramsSchema: generated.compiled.paramsSchema,
        paramValues: nextParams,
        validation,
        lastAgentId: generated.agentId,
        lastModelId: generated.modelId,
        lastEffort: generated.effort,
        sessionMessages: nextMessages,
        revisions: nextRevisions,
        updatedAt: now
      }
      const saved = await this.persistAsset(project, nextMeta, {
        modelGlb: editedGlb,
        sourceGlb: generated.compiled.glb,
        generatorCode: generated.code
      })
      this.emitGenerationEvent?.({
        jobId,
        projectId: project.id,
        phase: 'done',
        message: `Refined "${saved.name}" to v${nextNumber} (${saved.totalTriangles.toLocaleString()} tris).`,
        attempt: generated.attempts,
        assetId: saved.id
      })
      return saved
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitGenerationEvent?.({
        jobId,
        projectId: project.id,
        phase: /cancelled/i.test(msg) ? 'cancelled' : 'error',
        message: msg,
        attempt: 1,
        error: msg
      })
      throw error
    }
  }

  async restoreRevision(
    projectId: string,
    assetId: string,
    revisionId: string
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const detail = await this.toDetail(project, row)
    const prevMeta = parseMeta(row.metaJson)!
    const revisions = Array.isArray(prevMeta.revisions) ? prevMeta.revisions : []
    const target = revisions.find((rev) => rev.id === revisionId)
    if (!target || typeof target.code !== 'string') {
      throw new Error('Selected asset revision was not found.')
    }
    const compiled = await compileProceduralCode(target.code, detail.paramValues)
    const merged = mergeParamValues(compiled.paramsSchema, detail.paramValues, {})
    const editedGlb = await applyAssetEdits(compiled.glb, detail.editParams)
    const validation = await validateGlbBuffer(editedGlb, detail.profile)
    const now = new Date().toISOString()
    const prevMessages = Array.isArray(prevMeta.sessionMessages)
      ? prevMeta.sessionMessages
      : []
    const nextMessages: AssetSessionMessage[] = [
      ...prevMessages,
      {
        id: randomUUID(),
        role: 'assistant' as const,
        text: `Restored v${target.number} ("${target.summary}") — ${validation.totalTriangles.toLocaleString()} tris, score ${validation.score}/100.`,
        revisionId: target.id,
        revisionNumber: target.number,
        triangles: validation.totalTriangles,
        score: validation.score,
        status: validation.status,
        createdAt: now
      }
    ].slice(-MAX_SESSION_MESSAGES)

    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      kind: 'procedural',
      sourceFormat: 'procedural',
      paramsSchema: compiled.paramsSchema,
      paramValues: merged,
      validation,
      sessionMessages: nextMessages,
      updatedAt: now
    }
    return this.persistAsset(project, nextMeta, {
      modelGlb: editedGlb,
      sourceGlb: compiled.glb,
      generatorCode: target.code
    })
  }

  async updateParams(
    projectId: string,
    assetId: string,
    paramValues: ProceduralParamValues
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const detail = await this.toDetail(project, row)
    if (!detail.generatorCode) {
      throw new Error('This asset does not have procedural source code.')
    }
    const merged = mergeParamValues(detail.paramsSchema, detail.paramValues, paramValues)
    const compiled = await compileProceduralCode(detail.generatorCode, merged)
    const editedGlb = await applyAssetEdits(compiled.glb, detail.editParams)
    const validation = await validateGlbBuffer(editedGlb, detail.profile)
    const prevMeta = parseMeta(row.metaJson)!
    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      paramsSchema: compiled.paramsSchema,
      paramValues: merged,
      validation,
      updatedAt: new Date().toISOString()
    }
    return this.persistAsset(project, nextMeta, {
      modelGlb: editedGlb,
      sourceGlb: compiled.glb
    })
  }

  async updateCode(
    projectId: string,
    assetId: string,
    code: string
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const detail = await this.toDetail(project, row)
    const compiled = await compileProceduralCode(code, detail.paramValues)
    const merged = mergeParamValues(compiled.paramsSchema, detail.paramValues, {})
    const editedGlb = await applyAssetEdits(compiled.glb, detail.editParams)
    const validation = await validateGlbBuffer(editedGlb, detail.profile)
    const prevMeta = parseMeta(row.metaJson)!
    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      kind: 'procedural',
      sourceFormat: 'procedural',
      paramsSchema: compiled.paramsSchema,
      paramValues: merged,
      validation,
      updatedAt: new Date().toISOString()
    }
    return this.persistAsset(project, nextMeta, {
      modelGlb: editedGlb,
      sourceGlb: compiled.glb,
      generatorCode: code
    })
  }

  async applyEdits(
    projectId: string,
    assetId: string,
    editParams: AssetEditParams
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const sourcePath = path.join(dir, 'source.glb')
    const modelPath = path.join(dir, 'model.glb')
    const sourceBuf = new Uint8Array(
      await readFile(existsSync(sourcePath) ? sourcePath : modelPath)
    )
    const normalized = normalizeEditParams(editParams)
    const editedGlb = await applyAssetEdits(sourceBuf, normalized)
    const validation = await validateGlbBuffer(editedGlb, row.profile)
    const prevMeta = parseMeta(row.metaJson)!
    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      editParams: normalized,
      validation,
      updatedAt: new Date().toISOString()
    }
    return this.persistAsset(project, nextMeta, { modelGlb: editedGlb })
  }

  async autoFix(projectId: string, assetId: string): Promise<ProjectAssetDetail> {
    const detail = await this.get(projectId, assetId)
    const fixedParams = computeAutoFixEdits(detail.editParams, detail.validation)
    return this.applyEdits(projectId, assetId, fixedParams)
  }

  async resetEdits(projectId: string, assetId: string): Promise<ProjectAssetDetail> {
    const detail = await this.get(projectId, assetId)
    const resetParams: AssetEditParams = {
      ...DEFAULT_EDIT_PARAMS,
      pivotMode: detail.kind === 'procedural' ? 'bottom-center' : 'original'
    }
    return this.applyEdits(projectId, assetId, resetParams)
  }

  async updateMeta(
    projectId: string,
    assetId: string,
    patch: AssetMetaUpdateInput
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const prevMeta = parseMeta(row.metaJson)!
    const nextProfile = patch.profile ?? row.profile
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) || row.name : row.name
    const nextAssetId =
      patch.robloxAssetId !== undefined
        ? normalizeRobloxAssetId(patch.robloxAssetId)
        : row.robloxAssetId
    const modelGlb = new Uint8Array(await readFile(path.join(dir, 'model.glb')))
    const validation =
      nextProfile !== row.profile
        ? await validateGlbBuffer(modelGlb, nextProfile)
        : prevMeta.validation
    const nextPreset: RobloxAssetPreset = {
      ...prevMeta.robloxPreset,
      ...(patch.robloxPreset ?? {})
    }
    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      name: nextName,
      profile: nextProfile,
      robloxAssetId: nextAssetId,
      robloxPreset: nextPreset,
      ...(patch.rigPreset !== undefined ? { rigPreset: patch.rigPreset } : {}),
      validation,
      updatedAt: new Date().toISOString()
    }
    return this.persistAsset(project, nextMeta, { modelGlb, preserveLods: true })
  }

  async saveThumbnail(
    projectId: string,
    assetId: string,
    dataUrl: string
  ): Promise<ProjectAssetDetail> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl)
    if (!match) throw new Error('Thumbnail must be a base64 PNG image.')
    const buffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64')
    if (!isPng(buffer) || buffer.byteLength > 2 * 1024 * 1024) {
      throw new Error('Invalid PNG thumbnail payload.')
    }
    await writeAtomic(path.join(this.assetDir(project, row.slug), 'thumbnail.png'), buffer)
    return this.toDetail(project, row)
  }

  async delete(projectId: string, assetId: string): Promise<void> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    await rm(dir, { recursive: true, force: true })
    this.repository.delete(row.id)
    await this.syncCatalog(project.id)
    this.logger.info('Deleted project 3D asset', { projectId, assetId, slug: row.slug })
  }

  async exportGlbToPath(
    projectId: string,
    assetId: string,
    targetPath: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const data = await readFile(path.join(this.assetDir(project, row.slug), 'model.glb'))
    await writeAtomic(targetPath, data)
    return {
      exported: true,
      paths: [targetPath],
      message: `Exported ${path.basename(targetPath)} for Roblox Studio 3D Importer.`
    }
  }

  async exportObjToDir(
    projectId: string,
    assetId: string,
    targetDir: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const data = await readFile(path.join(this.assetDir(project, row.slug), 'model.glb'))
    const { objText, mtlText } = await glbBufferToObj(new Uint8Array(data), row.slug)
    await mkdir(targetDir, { recursive: true })
    const objPath = path.join(targetDir, `${row.slug}.obj`)
    const mtlPath = path.join(targetDir, `${row.slug}.mtl`)
    await writeFile(objPath, objText, 'utf8')
    await writeFile(mtlPath, mtlText, 'utf8')
    return {
      exported: true,
      paths: [objPath, mtlPath],
      message: `Exported ${row.slug}.obj and ${row.slug}.mtl.`
    }
  }

  async exportRbxmxToPath(
    projectId: string,
    assetId: string,
    targetPath: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const detail = await this.toDetail(project, row)
    const data = await readFile(path.join(this.assetDir(project, row.slug), 'model.glb'))
    const xml = await glbBufferToRbxmx(new Uint8Array(data), {
      name: detail.name,
      preset: detail.robloxPreset,
      rigPreset: detail.rigPreset ?? 'none'
    })
    await writeAtomic(targetPath, Buffer.from(xml, 'utf8'))
    return {
      exported: true,
      paths: [targetPath],
      message: `Exported ${path.basename(targetPath)} (Roblox XML Model).`
    }
  }

  async visualCritique(
    request: AssetVisualCritiqueRequest
  ): Promise<AssetVisualCritiqueResult> {
    const project = this.requireProject(request.projectId)
    const row = this.requireAssetRecord(project.id, request.assetId)
    const detail = await this.toDetail(project, row)
    if (!detail.generatorCode) {
      return {
        status: 'unsupported',
        message: 'Visual Self-Critique is available for procedural 3D assets.',
        asset: null
      }
    }
    const prevMeta = parseMeta(row.metaJson)!
    const prevRevisions: StoredAssetRevision[] = Array.isArray(prevMeta.revisions)
      ? prevMeta.revisions
      : []
    const prevMessages: AssetSessionMessage[] = Array.isArray(prevMeta.sessionMessages)
      ? prevMeta.sessionMessages
      : []
    const jobId = randomUUID()
    const outcome = await this.agent.visualCritique(
      project,
      detail.profile,
      detail.generatorCode,
      detail.paramValues,
      detail.validation,
      request.images,
      jobId,
      {
        agentId: request.agentId,
        modelId: request.modelId,
        effort: request.effort
      }
    )

    if (outcome.outcome !== 'refined') {
      return {
        status: outcome.outcome,
        message: outcome.message,
        asset: null
      }
    }

    const generated = outcome.output
    const nextParams = mergeParamValues(
      generated.compiled.paramsSchema,
      detail.paramValues,
      {}
    )
    const editedGlb = await applyAssetEdits(generated.compiled.glb, detail.editParams)
    const validation = await validateGlbBuffer(editedGlb, detail.profile)
    const now = new Date().toISOString()
    const nextNumber =
      prevRevisions.reduce((max, rev) => Math.max(max, rev.number), 0) + 1
    const revId = randomUUID()
    const newRevision: StoredAssetRevision = {
      id: revId,
      number: nextNumber,
      summary: 'Visual self-critique refinement',
      agentName: generated.agentName,
      modelId: generated.modelId,
      effort: generated.effort,
      triangles: validation.totalTriangles,
      score: validation.score,
      status: validation.status,
      createdAt: now,
      code: generated.code
    }
    const nextRevisions = [...prevRevisions, newRevision].slice(-MAX_STORED_REVISIONS)
    const nextMessages: AssetSessionMessage[] = [
      ...prevMessages,
      {
        id: randomUUID(),
        role: 'assistant' as const,
        text: `Visual QA refined to v${nextNumber} (${validation.totalTriangles.toLocaleString()} tris, score ${validation.score}/100) using ${generated.agentName}.`,
        agentId: generated.agentId,
        agentName: generated.agentName,
        modelId: generated.modelId,
        effort: generated.effort,
        revisionId: revId,
        revisionNumber: nextNumber,
        triangles: validation.totalTriangles,
        score: validation.score,
        status: validation.status,
        createdAt: now
      }
    ].slice(-MAX_SESSION_MESSAGES)

    const nextMeta: StoredAssetMetaFile = {
      ...prevMeta,
      paramsSchema: generated.compiled.paramsSchema,
      paramValues: nextParams,
      validation,
      lastAgentId: generated.agentId,
      lastModelId: generated.modelId,
      lastEffort: generated.effort,
      sessionMessages: nextMessages,
      revisions: nextRevisions,
      updatedAt: now
    }
    const saved = await this.persistAsset(project, nextMeta, {
      modelGlb: editedGlb,
      sourceGlb: generated.compiled.glb,
      generatorCode: generated.code
    })
    return {
      status: 'refined',
      message: outcome.message,
      asset: saved
    }
  }

  async exportPbrPackToDir(
    projectId: string,
    assetId: string,
    targetDir: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const data = await readFile(path.join(this.assetDir(project, row.slug), 'model.glb'))
    const io = new NodeIO()
    const doc = await io.readBinary(new Uint8Array(data))
    await mkdir(targetDir, { recursive: true })
    const written: string[] = []

    const materials = doc.getRoot().listMaterials()
    for (let i = 0; i < materials.length; i += 1) {
      const mat = materials[i]
      const matLabel = slugifyAssetName(mat.getName() || `mat-${i + 1}`)
      const baseTex = mat.getBaseColorTexture()
      if (baseTex?.getImage()) {
        const p = path.join(targetDir, `${row.slug}_${matLabel}_ColorMap.png`)
        await writeAtomic(p, baseTex.getImage()!)
        written.push(p)
      }
      const normTex = mat.getNormalTexture()
      if (normTex?.getImage()) {
        const p = path.join(targetDir, `${row.slug}_${matLabel}_NormalMap.png`)
        await writeAtomic(p, normTex.getImage()!)
        written.push(p)
      }
      const mrTex = mat.getMetallicRoughnessTexture()
      if (mrTex?.getImage() && mrTex.getMimeType() === 'image/png') {
        const mrBytes = mrTex.getImage()!
        const roughPng = unpackOrmChannelPng(mrBytes, 'roughness')
        const metalPng = unpackOrmChannelPng(mrBytes, 'metalness')
        const rp = path.join(targetDir, `${row.slug}_${matLabel}_RoughnessMap.png`)
        const mp = path.join(targetDir, `${row.slug}_${matLabel}_MetalnessMap.png`)
        await writeAtomic(rp, roughPng)
        await writeAtomic(mp, metalPng)
        written.push(rp, mp)
      }
    }

    if (written.length === 0) {
      return {
        exported: false,
        paths: [],
        message: 'This model uses flat PBR material factors and has no embedded texture maps to unpack.'
      }
    }

    return {
      exported: true,
      paths: written,
      message: `Unpacked ${written.length} Roblox SurfaceAppearance PNG map(s) to ${targetDir}.`
    }
  }

  getAssetFolderPath(projectId: string, assetId: string): string {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    return this.assetDir(project, row.slug)
  }

  async getUploadRouteStatus(
    projectId: string,
    assetId?: string
  ): Promise<AssetUploadRouteStatus> {
    const project = this.requireProject(projectId)
    let modelPath: string | undefined
    if (assetId) {
      const row = this.repository.findById(assetId)
      if (row && row.projectId === project.id) {
        modelPath = path.join(this.assetDir(project, row.slug), 'model.glb')
      }
    }

    const mcp: StudioAssetUploadCapabilities = this.studioService
      ? await this.studioService.getAssetUploadCapabilities(project.id, modelPath)
      : {
          mcpReady: false,
          studioId: null,
          studioName: null,
          hasOpenCloudInvoke: false,
          hasAssetRead: false,
          hasAssetWrite: false,
          requestsEnabled: false,
          uploadDirectories: [],
          pathApproved: false,
          creatorType: 'user',
          creatorId: null,
          reason: 'Studio service is not available.'
        }

    const openCloudFallback: RobloxOpenCloudStatus = this.robloxUploadService
      ? this.robloxUploadService.getConfigStatus()
      : {
          configured: false,
          encryptionAvailable: false,
          hasApiKey: false,
          maskedKeyHint: null,
          creatorType: 'user',
          creatorId: ''
        }

    if (mcp.mcpReady) {
      return {
        activeRoute: 'studio-mcp',
        mcp,
        openCloudFallback,
        summary: `Using Studio MCP (${mcp.studioName ?? 'Roblox Studio'}) — no API key required.`
      }
    }
    if (openCloudFallback.configured) {
      return {
        activeRoute: 'open-cloud-api',
        mcp,
        openCloudFallback,
        summary: `Using Open Cloud API fallback (${mcp.reason ?? 'Studio MCP unavailable'}).`
      }
    }
    return {
      activeRoute: 'none',
      mcp,
      openCloudFallback,
      summary:
        mcp.reason ??
        'Open Roblox Studio with Local file access approved, or configure Open Cloud API fallback in Settings.'
    }
  }

  async requestStudioUploadPermissions(
    projectId: string,
    studioId: string
  ): Promise<StudioPermissionRequestResult> {
    if (!this.studioService) {
      return { granted: false, message: 'Studio service is not available.' }
    }
    return this.studioService.requestAssetUploadPermissions(projectId, studioId)
  }

  async uploadToRoblox(projectId: string, assetId: string): Promise<AssetUploadResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const detail = await this.toDetail(project, row)
    const dir = this.assetDir(project, row.slug)
    const modelPath = path.join(dir, 'model.glb')
    const glbBytes = new Uint8Array(await readFile(modelPath))

    if (glbBytes.byteLength > 20 * 1024 * 1024) {
      throw new Error('Asset exceeds Roblox 20 MB upload limit. Run Auto-Fix first.')
    }
    if (detail.validation.totalTriangles === 0) {
      throw new Error('Asset contains no geometry to upload.')
    }
    if (detail.validation.hasNegativeScale) {
      throw new Error('Asset has negative scale. Run Auto-Fix before uploading to Roblox.')
    }

    const route = await this.getUploadRouteStatus(project.id, detail.id)

    // Primary path: MCP-first (zero API key, uses Studio logged-in session)
    if (route.activeRoute === 'studio-mcp' && this.studioService && route.mcp.studioId && route.mcp.creatorId) {
      const jobId = randomUUID()
      const controller = new AbortController()
      this.mcpUploadControllers.set(jobId, controller)
      try {
        const uploaded = await this.studioService.uploadAssetViaMcp(project.id, {
          studioId: route.mcp.studioId,
          filePath: modelPath,
          displayName: detail.name,
          description: detail.prompt ?? `${detail.name} (Roblue 3D Asset Forge)`,
          creatorType: route.mcp.creatorType,
          creatorId: route.mcp.creatorId,
          pollIntervalMs: Number(process.env.ROBLUE_ROBLOX_POLL_INTERVAL_MS) || undefined,
          signal: controller.signal,
          onPhase: (phase, message) => {
            this.emitUploadEvent?.({
              jobId,
              projectId: project.id,
              assetId: detail.id,
              phase,
              message
            })
          }
        })
        const updated = await this.updateMeta(project.id, detail.id, {
          robloxAssetId: uploaded.robloxAssetId
        })
        this.emitUploadEvent?.({
          jobId,
          projectId: project.id,
          assetId: detail.id,
          phase: 'done',
          message: `Uploaded via Studio MCP: ${uploaded.robloxAssetId}`,
          robloxAssetId: uploaded.robloxAssetId
        })
        return {
          asset: updated,
          robloxAssetId: uploaded.robloxAssetId,
          operationId: uploaded.operationId,
          transport: 'studio-mcp'
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        const phase = /abort|cancel/i.test(msg) ? 'cancelled' : 'error'
        this.emitUploadEvent?.({
          jobId,
          projectId: project.id,
          assetId: detail.id,
          phase,
          message: phase === 'cancelled' ? 'Upload cancelled.' : msg,
          error: msg
        })
        throw error
      } finally {
        this.mcpUploadControllers.delete(jobId)
      }
    }

    // Fallback path: Direct Roblox Open Cloud API (when Studio is closed or directory unapproved)
    if (route.activeRoute === 'open-cloud-api' && this.robloxUploadService) {
      const uploaded = await this.robloxUploadService.uploadModel({
        projectId: project.id,
        assetId: detail.id,
        slug: detail.slug,
        displayName: detail.name,
        description: detail.prompt ?? `${detail.name} (Roblue 3D Asset Forge)`,
        glbBytes,
        validation: detail.validation
      })
      const updated = await this.updateMeta(project.id, detail.id, {
        robloxAssetId: uploaded.robloxAssetId
      })
      return {
        asset: updated,
        robloxAssetId: uploaded.robloxAssetId,
        operationId: uploaded.operationId,
        transport: 'open-cloud-api'
      }
    }

    throw new Error(
      `${route.summary} Alternatively, configure a Direct Open Cloud API key fallback in Agent & Settings.`
    )
  }

  async getStudioInsertCapabilities(
    projectId: string
  ): Promise<StudioAssetInsertCapabilities> {
    if (!this.studioService) {
      return {
        ready: false,
        studios: [],
        supportsInsertAsset: false,
        supportsExecuteLuau: false,
        message: 'Studio service is not available.'
      }
    }
    return this.studioService.getAssetInsertCapabilities(projectId)
  }

  async insertIntoStudio(
    request: StudioInsertAssetRequest
  ): Promise<StudioInsertAssetResult> {
    if (!this.studioService) {
      throw new Error('Studio service is not available.')
    }
    const project = this.requireProject(request.projectId)
    const row = this.requireAssetRecord(project.id, request.assetId)
    const detail = await this.toDetail(project, row)
    if (!detail.robloxAssetId) {
      throw new Error(
        'This asset does not have a rbxassetid:// yet. Upload to Roblox Cloud or enter the Asset ID first.'
      )
    }
    const match = /rbxassetid:\/\/(\d+)/i.exec(detail.robloxAssetId)
    if (!match?.[1]) {
      throw new Error(`Invalid Roblox Asset ID: ${detail.robloxAssetId}`)
    }
    return this.studioService.insertAssetIntoStudio(project.id, {
      studioId: request.studioId,
      numericAssetId: match[1],
      assetName: detail.name,
      parentPath: request.parentPath ?? 'game.Workspace',
      applyPreset: request.applyPreset !== false,
      preset: detail.robloxPreset
    })
  }

  async generateLods(projectId: string, assetId: string): Promise<AssetLodReport> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const modelGlb = new Uint8Array(await readFile(path.join(dir, 'model.glb')))
    const result = await generateAssetLods(modelGlb)
    const lodsDir = path.join(dir, 'lods')
    await mkdir(lodsDir, { recursive: true })
    await writeAtomic(path.join(lodsDir, 'lod1.glb'), result.lod1Glb)
    await writeAtomic(path.join(lodsDir, 'lod2.glb'), result.lod2Glb)
    return {
      assetId: row.id,
      generatedAt: new Date().toISOString(),
      levels: result.levels
    }
  }

  async exportLodPackToDir(
    projectId: string,
    assetId: string,
    targetDir: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const lodsDir = path.join(dir, 'lods')
    if (!existsSync(path.join(lodsDir, 'lod1.glb')) || !existsSync(path.join(lodsDir, 'lod2.glb'))) {
      await this.generateLods(projectId, assetId)
    }
    await mkdir(targetDir, { recursive: true })
    const lod0Path = path.join(targetDir, `${row.slug}_LOD0.glb`)
    const lod1Path = path.join(targetDir, `${row.slug}_LOD1.glb`)
    const lod2Path = path.join(targetDir, `${row.slug}_LOD2.glb`)
    await writeAtomic(lod0Path, await readFile(path.join(dir, 'model.glb')))
    await writeAtomic(lod1Path, await readFile(path.join(lodsDir, 'lod1.glb')))
    await writeAtomic(lod2Path, await readFile(path.join(lodsDir, 'lod2.glb')))
    return {
      exported: true,
      paths: [lod0Path, lod1Path, lod2Path],
      message: `Exported LOD0, LOD1, and LOD2 GLBs for "${row.name}".`
    }
  }

  async splitPartToAsset(
    projectId: string,
    assetId: string,
    partName: string
  ): Promise<AssetSplitResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const modelGlb = new Uint8Array(await readFile(path.join(dir, 'model.glb')))
    const partGlb = await extractPartGlb(modelGlb, partName)
    const created = await this.importBuffer({
      projectId,
      fileName: `${row.slug}-${slugifyAssetName(partName)}.glb`,
      bytes: partGlb,
      sourceFormat: 'glb',
      name: `${row.name} - ${partName}`,
      profile: row.profile
    })
    return {
      createdAssets: [created],
      message: `Split sub-mesh "${partName}" into standalone asset "${created.name}".`
    }
  }

  async splitAllPartsToAssets(
    projectId: string,
    assetId: string
  ): Promise<AssetSplitResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const modelGlb = new Uint8Array(await readFile(path.join(dir, 'model.glb')))
    const parts = await extractAllPartsGlb(modelGlb)
    if (parts.length <= 1) {
      throw new Error('This asset only contains a single mesh; nothing to split.')
    }
    const created: ProjectAssetDetail[] = []
    for (const part of parts) {
      created.push(
        await this.importBuffer({
          projectId,
          fileName: `${row.slug}-${slugifyAssetName(part.name)}.glb`,
          bytes: part.glb,
          sourceFormat: 'glb',
          name: `${row.name} - ${part.name}`,
          profile: row.profile
        })
      )
    }
    return {
      createdAssets: created,
      message: `Split "${row.name}" into ${created.length} standalone assets.`
    }
  }

  async exportSplitPartsToDir(
    projectId: string,
    assetId: string,
    targetDir: string
  ): Promise<AssetExportResult> {
    const project = this.requireProject(projectId)
    const row = this.requireAssetRecord(project.id, assetId)
    const dir = this.assetDir(project, row.slug)
    const modelGlb = new Uint8Array(await readFile(path.join(dir, 'model.glb')))
    const parts = await extractAllPartsGlb(modelGlb)
    await mkdir(targetDir, { recursive: true })
    const paths: string[] = []
    for (const part of parts) {
      const target = path.join(targetDir, `${row.slug}_${slugifyAssetName(part.name)}.glb`)
      await writeAtomic(target, part.glb)
      paths.push(target)
    }
    return {
      exported: true,
      paths,
      message: `Exported ${paths.length} split MeshPart GLB file(s) to ${targetDir}.`
    }
  }

  async getProjectBudget(projectId: string): Promise<ProjectAssetBudgetSummary> {
    const project = this.requireProject(projectId)
    await this.reconcileFromDisk(project)
    const rows = this.repository.listByProject(project.id)
    const entries: ProjectAssetBudgetEntry[] = []

    let readyCount = 0
    let warningCount = 0
    let blockedCount = 0
    let uploadedCount = 0
    let totalTriangles = 0
    let totalFileBytes = 0
    let totalEstimatedVramBytes = 0

    for (const row of rows) {
      const meta = parseMeta(row.metaJson)
      const vram = meta?.validation.estimatedVramBytes ?? 0
      const hasId = Boolean(row.robloxAssetId)
      if (row.status === 'ready') readyCount += 1
      else if (row.status === 'blocked') blockedCount += 1
      else warningCount += 1
      if (hasId) uploadedCount += 1
      totalTriangles += row.totalTriangles
      totalFileBytes += row.fileSizeBytes
      totalEstimatedVramBytes += vram
      entries.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        profile: row.profile,
        status: row.status,
        score: row.score,
        triangles: row.totalTriangles,
        fileSizeBytes: row.fileSizeBytes,
        estimatedVramBytes: vram,
        hasRobloxAssetId: hasId
      })
    }

    const totalAssets = entries.length
    const vramMb = totalEstimatedVramBytes / (1024 * 1024)
    const mobileRating: ProjectAssetBudgetSummary['mobileRating'] =
      blockedCount > 0 || totalTriangles > 150_000 || vramMb > 128
        ? 'heavy'
        : warningCount > 0 || totalTriangles > 60_000 || vramMb > 48
          ? 'moderate'
          : 'great'

    const guidance =
      mobileRating === 'heavy'
        ? 'Heavy 3D budget for mobile devices. Auto-Fix blocked assets, generate LODs, or downscale textures.'
        : mobileRating === 'moderate'
          ? 'Moderate budget. Consider keeping props under 5k tris and textures ≤ 1024px for smooth mobile FPS.'
          : totalAssets === 0
            ? 'No 3D assets registered in this project yet.'
            : 'Healthy Roblox mobile 3D asset budget.'

    return {
      projectId: project.id,
      totalAssets,
      readyCount,
      warningCount,
      blockedCount,
      uploadedCount,
      missingUploadCount: totalAssets - uploadedCount,
      totalTriangles,
      averageTriangles: totalAssets > 0 ? Math.round(totalTriangles / totalAssets) : 0,
      totalFileBytes,
      totalEstimatedVramBytes,
      mobileRating,
      guidance,
      assets: entries
    }
  }
}
