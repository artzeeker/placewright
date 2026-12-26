import type { DatabaseSync } from 'node:sqlite'
import {
  isRobloxAssetProfile,
  type AssetDimensionsStuds,
  type AssetKind,
  type AssetReadinessStatus,
  type AssetSourceFormat,
  type AssetStylePreset,
  type RobloxAssetProfile
} from '@shared/contracts'

export interface StoredProjectAsset {
  id: string
  projectId: string
  slug: string
  name: string
  kind: AssetKind
  sourceFormat: AssetSourceFormat
  profile: RobloxAssetProfile
  status: AssetReadinessStatus
  score: number
  totalTriangles: number
  meshCount: number
  fileSizeBytes: number
  dimensionsStuds: AssetDimensionsStuds
  robloxAssetId: string | null
  prompt: string | null
  style: AssetStylePreset | null
  metaJson: string
  createdAt: string
  updatedAt: string
}

interface ProjectAssetRow {
  id: string
  project_id: string
  slug: string
  name: string
  kind: string
  source_format: string
  profile: string
  status: string
  score: number
  total_triangles: number
  mesh_count: number
  file_size_bytes: number
  dimensions_json: string
  roblox_asset_id: string | null
  prompt: string | null
  style: string | null
  meta_json: string
  created_at: string
  updated_at: string
}

function parseDimensions(raw: string): AssetDimensionsStuds {
  try {
    const parsed = JSON.parse(raw) as Partial<AssetDimensionsStuds>
    return {
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      z: typeof parsed.z === 'number' && Number.isFinite(parsed.z) ? parsed.z : 0
    }
  } catch {
    return { x: 0, y: 0, z: 0 }
  }
}

function parseKind(raw: string): AssetKind {
  return raw === 'procedural' ? 'procedural' : 'imported'
}

function parseSourceFormat(raw: string): AssetSourceFormat {
  switch (raw) {
    case 'procedural':
    case 'glb':
    case 'gltf':
    case 'obj':
    case 'fbx':
      return raw
    default:
      return 'glb'
  }
}

function parseStatus(raw: string): AssetReadinessStatus {
  if (raw === 'ready' || raw === 'warning' || raw === 'blocked') {
    return raw
  }
  return 'warning'
}

function parseStyle(raw: string | null): AssetStylePreset | null {
  switch (raw) {
    case 'low-poly':
    case 'pbr-stylized':
    case 'voxel':
    case 'realistic':
      return raw
    default:
      return null
  }
}

function mapRow(row: ProjectAssetRow): StoredProjectAsset {
  return {
    id: row.id,
    projectId: row.project_id,
    slug: row.slug,
    name: row.name,
    kind: parseKind(row.kind),
    sourceFormat: parseSourceFormat(row.source_format),
    profile: isRobloxAssetProfile(row.profile) ? row.profile : 'prop',
    status: parseStatus(row.status),
    score: Number(row.score ?? 0),
    totalTriangles: Number(row.total_triangles ?? 0),
    meshCount: Number(row.mesh_count ?? 0),
    fileSizeBytes: Number(row.file_size_bytes ?? 0),
    dimensionsStuds: parseDimensions(row.dimensions_json),
    robloxAssetId: row.roblox_asset_id ?? null,
    prompt: row.prompt ?? null,
    style: parseStyle(row.style),
    metaJson: row.meta_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export class AssetRepository {
  constructor(private readonly db: DatabaseSync) {}

  listByProject(projectId: string): StoredProjectAsset[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, slug, name, kind, source_format, profile, status, score,
                total_triangles, mesh_count, file_size_bytes, dimensions_json,
                roblox_asset_id, prompt, style, meta_json, created_at, updated_at
         FROM project_assets
         WHERE project_id = ?
         ORDER BY updated_at DESC, name ASC`
      )
      .all(projectId) as unknown as ProjectAssetRow[]
    return rows.map(mapRow)
  }

  findById(id: string): StoredProjectAsset | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, slug, name, kind, source_format, profile, status, score,
                total_triangles, mesh_count, file_size_bytes, dimensions_json,
                roblox_asset_id, prompt, style, meta_json, created_at, updated_at
         FROM project_assets
         WHERE id = ?`
      )
      .get(id) as ProjectAssetRow | undefined
    return row ? mapRow(row) : null
  }

  findBySlug(projectId: string, slug: string): StoredProjectAsset | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, slug, name, kind, source_format, profile, status, score,
                total_triangles, mesh_count, file_size_bytes, dimensions_json,
                roblox_asset_id, prompt, style, meta_json, created_at, updated_at
         FROM project_assets
         WHERE project_id = ? AND slug = ?`
      )
      .get(projectId, slug) as ProjectAssetRow | undefined
    return row ? mapRow(row) : null
  }

  upsert(record: StoredProjectAsset): void {
    this.db
      .prepare(
        `INSERT INTO project_assets
           (id, project_id, slug, name, kind, source_format, profile, status, score,
            total_triangles, mesh_count, file_size_bytes, dimensions_json,
            roblox_asset_id, prompt, style, meta_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           slug = excluded.slug,
           name = excluded.name,
           kind = excluded.kind,
           source_format = excluded.source_format,
           profile = excluded.profile,
           status = excluded.status,
           score = excluded.score,
           total_triangles = excluded.total_triangles,
           mesh_count = excluded.mesh_count,
           file_size_bytes = excluded.file_size_bytes,
           dimensions_json = excluded.dimensions_json,
           roblox_asset_id = excluded.roblox_asset_id,
           prompt = excluded.prompt,
           style = excluded.style,
           meta_json = excluded.meta_json,
           updated_at = excluded.updated_at`
      )
      .run(
        record.id,
        record.projectId,
        record.slug,
        record.name,
        record.kind,
        record.sourceFormat,
        record.profile,
        record.status,
        record.score,
        record.totalTriangles,
        record.meshCount,
        record.fileSizeBytes,
        JSON.stringify(record.dimensionsStuds),
        record.robloxAssetId,
        record.prompt,
        record.style,
        record.metaJson,
        record.createdAt,
        record.updatedAt
      )
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM project_assets WHERE id = ?').run(id)
  }
}
