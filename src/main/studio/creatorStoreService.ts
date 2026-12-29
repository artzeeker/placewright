import type {
  CreatorStoreCategory,
  CreatorStoreInsertRequest,
  CreatorStoreInspectResult,
  CreatorStoreItem,
  CreatorStoreSearchRequest,
  CreatorStoreSearchResult,
  ScriptSafetyBadge,
  StudioInsertAssetResult
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import {
  extractScriptsFromRbxmxXml,
  scanScriptsForSafety
} from './scriptSafetyScanner'
import type { StudioService } from './studioService'

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8_000
const MAX_CACHE_ENTRIES = 64
const MAX_THUMBNAIL_BYTES = 512 * 1024
const MAX_ASSET_INSPECT_BYTES = 4 * 1024 * 1024
const USER_AGENT = 'Roblue-Desktop/1.0'

const CATEGORY_TO_ASSET_TYPE_ID: Record<CreatorStoreCategory, number> = {
  models: 10,
  audio: 3,
  vfx: 40
}

export interface CreatorStoreServiceOptions {
  studioService: Pick<StudioService, 'insertAssetIntoStudio'>
  fetchImpl?: typeof fetch
  logger?: Logger
  cacheTtlMs?: number
  timeoutMs?: number
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

interface RawSearchItem {
  id?: number | string
  asset?: { id?: number | string; name?: string }
  fiatProduct?: { purchasable?: boolean; purchasePrice?: { quantity?: { significand?: number } } }
}

interface RawDetailItem {
  asset?: {
    id?: number | string
    name?: string
    description?: string
    typeId?: number
    hasScripts?: boolean
    isEndorsed?: boolean
    scriptCount?: number
  }
  creator?: {
    id?: number | string
    name?: string
    isVerifiedCreator?: boolean
    verified?: boolean
  }
  voting?: {
    upVotes?: number
    downVotes?: number
  }
  fiatProduct?: {
    purchasePrice?: { quantity?: { significand?: number } }
  }
  product?: {
    price?: number
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function detectAllowedImageMime(buffer: Buffer): string | null {
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png'
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

export function isAllowedThumbnailUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const hostname = parsed.hostname.toLowerCase()
    return hostname === 'rbxcdn.com' || hostname.endsWith('.rbxcdn.com')
  } catch {
    return false
  }
}

function isFreeAsset(detail: RawDetailItem, searchItem?: RawSearchItem): boolean {
  const detailFiat = detail.fiatProduct?.purchasePrice?.quantity?.significand
  if (typeof detailFiat === 'number' && detailFiat > 0) return false
  const productPrice = detail.product?.price
  if (typeof productPrice === 'number' && productPrice > 0) return false
  const searchFiat = searchItem?.fiatProduct?.purchasePrice?.quantity?.significand
  if (typeof searchFiat === 'number' && searchFiat > 0) return false
  return true
}

function computePreviewBadge(
  hasScripts: boolean,
  isVerifiedCreator: boolean
): ScriptSafetyBadge {
  if (!hasScripts) return 'no-scripts'
  return isVerifiedCreator ? 'scripts-verified' : 'scripts-inspect'
}

export class CreatorStoreService {
  private readonly fetchImpl: typeof fetch
  private readonly cacheTtlMs: number
  private readonly timeoutMs: number
  private readonly searchCache = new Map<string, CacheEntry<CreatorStoreSearchResult>>()
  private readonly itemCache = new Map<string, CacheEntry<CreatorStoreItem>>()

  constructor(private readonly options: CreatorStoreServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  private getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
    const entry = map.get(key)
    if (!entry) return null
    if (Date.now() >= entry.expiresAt) {
      map.delete(key)
      return null
    }
    return entry.value
  }

  private setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T): void {
    if (map.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value
      if (oldestKey !== undefined) {
        map.delete(oldestKey)
      }
    }
    map.set(key, { value, expiresAt: Date.now() + this.cacheTtlMs })
  }

  private async fetchWithTimeout(
    url: string,
    timeoutMs: number = this.timeoutMs
  ): Promise<Response> {
    return this.fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, image/*, */*'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
  }

  private async fetchThumbnailDataUrl(rawUrl: string): Promise<string | null> {
    if (!isAllowedThumbnailUrl(rawUrl)) {
      return null
    }
    try {
      const response = await this.fetchWithTimeout(rawUrl, Math.min(this.timeoutMs, 5_000))
      if (!response.ok) return null
      const arrayBuf = await response.arrayBuffer()
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_THUMBNAIL_BYTES) {
        return null
      }
      const buffer = Buffer.from(arrayBuf)
      const mime = detectAllowedImageMime(buffer)
      if (!mime) return null
      return `data:${mime};base64,${buffer.toString('base64')}`
    } catch {
      return null
    }
  }

  private async fetchThumbnailsMap(assetIds: string[]): Promise<Map<string, string | null>> {
    const map = new Map<string, string | null>()
    if (assetIds.length === 0) return map
    try {
      const url = `https://thumbnails.roblox.com/v1/assets?assetIds=${encodeURIComponent(
        assetIds.join(',')
      )}&size=150x150&format=Png&isCircular=false`
      const response = await this.fetchWithTimeout(url, Math.min(this.timeoutMs, 6_000))
      if (!response.ok) return map
      const json = asRecord(await response.json())
      const rows = Array.isArray(json?.data) ? json.data : []
      await Promise.all(
        rows.map(async (rawRow) => {
          const row = asRecord(rawRow)
          const targetId = row?.targetId !== undefined ? String(row.targetId) : null
          const imageUrl = typeof row?.imageUrl === 'string' ? row.imageUrl : null
          if (!targetId || !imageUrl) return
          const dataUrl = await this.fetchThumbnailDataUrl(imageUrl)
          map.set(targetId, dataUrl)
        })
      )
    } catch {
      // Missing thumbnails are non-fatal; cards render a local icon placeholder.
    }
    return map
  }

  async search(request: CreatorStoreSearchRequest): Promise<CreatorStoreSearchResult> {
    const category = request.category
    const assetTypeId = CATEGORY_TO_ASSET_TYPE_ID[category]
    if (!assetTypeId) {
      throw new Error(`Unsupported Creator Store category: ${String(category)}`)
    }
    const page = Math.max(0, Math.floor(request.page ?? 0))
    const limit = Math.min(30, Math.max(1, Math.floor(request.limit ?? 12)))
    const rawQuery = (request.query ?? '').trim()
    const effectiveQuery =
      rawQuery || (category === 'vfx' ? 'vfx effect' : '')
    const verifiedOnly = Boolean(request.verifiedOnly)

    const cacheKey = `${category}|${effectiveQuery.toLowerCase()}|${page}|${limit}|${verifiedOnly ? '1' : '0'}`
    const cached = this.getCached(this.searchCache, cacheKey)
    if (cached) {
      return cached
    }

    const params = new URLSearchParams({
      limit: String(limit),
      pageNumber: String(page),
      onlyFree: 'true',
      includeOnlyVerifiedCreators: verifiedOnly ? 'true' : 'false'
    })
    if (effectiveQuery) {
      params.set('keyword', effectiveQuery)
    }
    const searchUrl = `https://apis.roblox.com/toolbox-service/v1/marketplace/${assetTypeId}?${params.toString()}`

    let searchResponse: Response
    try {
      searchResponse = await this.fetchWithTimeout(searchUrl)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.options.logger?.warn('Creator Store search failed (network)', { detail })
      return {
        items: [],
        page,
        totalResults: 0,
        hasMore: false,
        warning: `Could not reach Roblox Creator Store (offline or timed out): ${detail}`
      }
    }

    if (searchResponse.status === 429) {
      return {
        items: [],
        page,
        totalResults: 0,
        hasMore: false,
        rateLimited: true,
        warning:
          'Roblox Creator Store rate-limited this request (HTTP 429). Wait a few seconds and try again.'
      }
    }

    if (!searchResponse.ok) {
      return {
        items: [],
        page,
        totalResults: 0,
        hasMore: false,
        warning: `Roblox Creator Store returned HTTP ${searchResponse.status}.`
      }
    }

    const searchJson = asRecord(await searchResponse.json())
    const rawItems = (Array.isArray(searchJson?.data)
      ? searchJson.data
      : []) as RawSearchItem[]
    const totalResults =
      typeof searchJson?.totalResults === 'number'
        ? searchJson.totalResults
        : rawItems.length

    const searchById = new Map<string, RawSearchItem>()
    const assetIds: string[] = []
    for (const raw of rawItems) {
      const candidateId = raw?.id ?? raw?.asset?.id
      const id = candidateId !== undefined ? String(candidateId).trim() : ''
      if (!/^\d+$/.test(id) || searchById.has(id)) continue
      searchById.set(id, raw)
      assetIds.push(id)
    }

    if (assetIds.length === 0) {
      const emptyResult: CreatorStoreSearchResult = {
        items: [],
        page,
        totalResults,
        hasMore: false,
        warning: null
      }
      this.setCached(this.searchCache, cacheKey, emptyResult)
      return emptyResult
    }

    const detailsUrl = `https://apis.roblox.com/toolbox-service/v1/items/details?assetIds=${encodeURIComponent(
      assetIds.join(',')
    )}`
    let detailRows: RawDetailItem[] = []
    try {
      const detailsResponse = await this.fetchWithTimeout(detailsUrl)
      if (detailsResponse.status === 429) {
        return {
          items: [],
          page,
          totalResults: 0,
          hasMore: false,
          rateLimited: true,
          warning:
            'Roblox Creator Store rate-limited item details (HTTP 429). Wait a few seconds and try again.'
        }
      }
      if (detailsResponse.ok) {
        const detailsJson = asRecord(await detailsResponse.json())
        detailRows = (Array.isArray(detailsJson?.data)
          ? detailsJson.data
          : []) as RawDetailItem[]
      }
    } catch {
      // Proceed with minimal metadata if details endpoint fails temporarily.
    }

    const detailById = new Map<string, RawDetailItem>()
    for (const row of detailRows) {
      const id = row?.asset?.id !== undefined ? String(row.asset.id).trim() : ''
      if (/^\d+$/.test(id)) {
        detailById.set(id, row)
      }
    }

    const freeIds = assetIds.filter((id) => {
      const detail = detailById.get(id) ?? {}
      return isFreeAsset(detail, searchById.get(id))
    })

    const thumbnails = await this.fetchThumbnailsMap(freeIds)

    const items: CreatorStoreItem[] = []
    for (const id of freeIds) {
      const detail = detailById.get(id)
      const searchItem = searchById.get(id)
      const isVerifiedCreator = Boolean(
        detail?.creator?.isVerifiedCreator ?? detail?.creator?.verified
      )
      if (verifiedOnly && !isVerifiedCreator) continue
      const hasScripts = Boolean(
        detail?.asset?.hasScripts || (detail?.asset?.scriptCount ?? 0) > 0
      )
      const item: CreatorStoreItem = {
        assetId: id,
        name:
          (typeof detail?.asset?.name === 'string' && detail.asset.name.trim()) ||
          (typeof searchItem?.asset?.name === 'string' && searchItem.asset.name.trim()) ||
          `Asset ${id}`,
        description:
          typeof detail?.asset?.description === 'string'
            ? detail.asset.description.slice(0, 600)
            : '',
        category,
        assetTypeId:
          typeof detail?.asset?.typeId === 'number'
            ? detail.asset.typeId
            : assetTypeId,
        creatorName:
          typeof detail?.creator?.name === 'string' && detail.creator.name.trim()
            ? detail.creator.name.trim()
            : 'Unknown creator',
        creatorId:
          detail?.creator?.id !== undefined ? String(detail.creator.id) : null,
        isVerifiedCreator,
        isEndorsed: Boolean(detail?.asset?.isEndorsed),
        hasScripts,
        upVotes:
          typeof detail?.voting?.upVotes === 'number' ? detail.voting.upVotes : 0,
        downVotes:
          typeof detail?.voting?.downVotes === 'number' ? detail.voting.downVotes : 0,
        thumbnailDataUrl: thumbnails.get(id) ?? null,
        previewBadge: computePreviewBadge(hasScripts, isVerifiedCreator)
      }
      items.push(item)
      this.setCached(this.itemCache, id, item)
    }

    const result: CreatorStoreSearchResult = {
      items,
      page,
      totalResults,
      hasMore: (page + 1) * limit < totalResults && rawItems.length >= limit,
      warning: null
    }
    this.setCached(this.searchCache, cacheKey, result)
    return result
  }

  private async resolveItemForInspect(
    assetId: string,
    knownItem?: CreatorStoreItem
  ): Promise<CreatorStoreItem> {
    if (knownItem && knownItem.assetId === assetId) {
      this.setCached(this.itemCache, assetId, knownItem)
      return knownItem
    }
    const cached = this.getCached(this.itemCache, assetId)
    if (cached) {
      return cached
    }

    const detailsUrl = `https://apis.roblox.com/toolbox-service/v1/items/details?assetIds=${encodeURIComponent(
      assetId
    )}`
    try {
      const response = await this.fetchWithTimeout(detailsUrl)
      if (response.ok) {
        const json = asRecord(await response.json())
        const first = (Array.isArray(json?.data) ? json.data[0] : null) as
          | RawDetailItem
          | null
        if (first) {
          const isVerifiedCreator = Boolean(
            first.creator?.isVerifiedCreator ?? first.creator?.verified
          )
          const hasScripts = Boolean(
            first.asset?.hasScripts || (first.asset?.scriptCount ?? 0) > 0
          )
          const assetTypeId = first.asset?.typeId ?? 10
          const category: CreatorStoreCategory =
            assetTypeId === 3 ? 'audio' : assetTypeId === 40 ? 'vfx' : 'models'
          const item: CreatorStoreItem = {
            assetId,
            name: first.asset?.name?.trim() || `Asset ${assetId}`,
            description: (first.asset?.description ?? '').slice(0, 600),
            category,
            assetTypeId,
            creatorName: first.creator?.name?.trim() || 'Unknown creator',
            creatorId:
              first.creator?.id !== undefined ? String(first.creator.id) : null,
            isVerifiedCreator,
            isEndorsed: Boolean(first.asset?.isEndorsed),
            hasScripts,
            upVotes: first.voting?.upVotes ?? 0,
            downVotes: first.voting?.downVotes ?? 0,
            thumbnailDataUrl: null,
            previewBadge: computePreviewBadge(hasScripts, isVerifiedCreator)
          }
          this.setCached(this.itemCache, assetId, item)
          return item
        }
      }
    } catch {
      // Fallback below.
    }

    return {
      assetId,
      name: `Asset ${assetId}`,
      description: '',
      category: 'models',
      assetTypeId: 10,
      creatorName: 'Unknown creator',
      creatorId: null,
      isVerifiedCreator: false,
      isEndorsed: false,
      hasScripts: true,
      upVotes: 0,
      downVotes: 0,
      thumbnailDataUrl: null,
      previewBadge: 'scripts-inspect'
    }
  }

  async inspectAsset(
    assetId: string,
    knownItem?: CreatorStoreItem
  ): Promise<CreatorStoreInspectResult> {
    const cleanId = assetId.trim()
    if (!/^\d+$/.test(cleanId)) {
      throw new Error('Roblox Asset ID must contain digits only.')
    }

    const item = await this.resolveItemForInspect(cleanId, knownItem)
    const shouldInspectPayload =
      item.category !== 'audio' && (item.hasScripts || item.category === 'models')

    let scripts: Array<{ path: string; source: string }> = []
    let sourceUnavailableNote: string | null = null

    if (shouldInspectPayload) {
      const deliveryUrl = `https://assetdelivery.roblox.com/v1/asset/?id=${encodeURIComponent(
        cleanId
      )}`
      try {
        const response = await this.fetchWithTimeout(
          deliveryUrl,
          Math.min(this.timeoutMs, 5_000)
        )
        if (!response.ok) {
          sourceUnavailableNote =
            response.status === 401 || response.status === 403
              ? 'Asset payload requires authentication or creator permission; inspect scripts in Studio Explorer before playtesting.'
              : `Asset payload returned HTTP ${response.status}; inspect scripts in Studio Explorer before playtesting.`
        } else {
          const buf = Buffer.from(await response.arrayBuffer())
          if (buf.byteLength > MAX_ASSET_INSPECT_BYTES) {
            sourceUnavailableNote =
              'Asset payload exceeded the 4 MB anonymous inspection limit; review scripts in Studio Explorer before playtesting.'
          } else {
            const text = buf.toString('utf8')
            if (/<roblox\b/i.test(text)) {
              scripts = extractScriptsFromRbxmxXml(text)
            } else {
              sourceUnavailableNote =
                'Model is binary or restricted for anonymous download; inspect scripts in Studio Explorer before playtesting.'
            }
          }
        }
      } catch {
        sourceUnavailableNote =
          'Could not download asset XML for static scanning; inspect scripts in Studio Explorer before playtesting.'
      }
    }

    const safety = scanScriptsForSafety({
      scripts,
      hasScriptsFlag: item.hasScripts,
      isVerifiedCreator: item.isVerifiedCreator,
      sourceUnavailableNote
    })

    return {
      item: {
        ...item,
        previewBadge: safety.badge
      },
      safety
    }
  }

  async insertIntoStudio(
    request: CreatorStoreInsertRequest
  ): Promise<StudioInsertAssetResult> {
    const cleanId = request.assetId.trim()
    if (!/^\d+$/.test(cleanId)) {
      throw new Error('Roblox Asset ID must contain digits only.')
    }
    if (
      (request.safetyBadge === 'risky' ||
        request.safetyBadge === 'scripts-inspect') &&
      !request.safetyAcknowledged
    ) {
      throw new Error(
        'Explicit safety acknowledgement is required before inserting assets with unverified or risky scripts.'
      )
    }

    return this.options.studioService.insertAssetIntoStudio(request.projectId, {
      studioId: request.studioId,
      numericAssetId: cleanId,
      assetName: request.assetName,
      parentPath: request.parentPath?.trim() || 'game.Workspace',
      applyPreset: false,
      assetType: request.category === 'audio' ? 'Audio' : 'Model',
      preset: {
        collisionFidelity: 'Box',
        renderFidelity: 'Automatic',
        anchored: true,
        canCollide: true,
        castShadow: true,
        doubleSided: false
      }
    })
  }
}
