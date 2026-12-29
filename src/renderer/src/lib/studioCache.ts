import type { StudioCockpitStatus, StudioScreenshotResult } from '@shared/contracts'
import { ROBLUE_THEME_TOKENS } from '@shared/themeTokens'
import { getDocumentThemeMode } from './theme'

export interface StudioProjectCache {
  status: StudioCockpitStatus | null
  selectedStudioId: string | null
  consoleText: string
  clearedBaseline: string | null
  screenshot: StudioScreenshotResult | null
  updatedAt: number
}

const THUMBNAIL_KEY_PREFIX = 'roblue:thumb:'
const THUMBNAIL_MAX_WIDTH = 360
const THUMBNAIL_QUALITY = 0.72

const cache = new Map<string, StudioProjectCache>()
const listeners = new Set<(projectId: string) => void>()

function createEmptyCache(): StudioProjectCache {
  return {
    status: null,
    selectedStudioId: null,
    consoleText: '',
    clearedBaseline: null,
    screenshot: null,
    updatedAt: Date.now()
  }
}

function notify(projectId: string): void {
  for (const listener of listeners) {
    try {
      listener(projectId)
    } catch {
      // A faulty subscriber must never break cache updates for other views.
    }
  }
}

export function getStudioCache(projectId: string): StudioProjectCache {
  let entry = cache.get(projectId)
  if (!entry) {
    entry = createEmptyCache()
    cache.set(projectId, entry)
  }
  return entry
}

export function patchStudioCache(
  projectId: string,
  patch: Partial<StudioProjectCache>
): StudioProjectCache {
  const previous = getStudioCache(projectId)
  const next: StudioProjectCache = {
    ...previous,
    ...patch,
    updatedAt: Date.now()
  }
  cache.set(projectId, next)
  notify(projectId)
  return next
}

export function subscribeStudioCache(listener: (projectId: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getProjectThumbnail(projectId: string): string | null {
  if (!projectId) {
    return null
  }
  try {
    const value = window.localStorage.getItem(`${THUMBNAIL_KEY_PREFIX}${projectId}`)
    if (value && value.startsWith('data:image/')) {
      return value
    }
  } catch {
    // Local storage can be unavailable in hardened or private environments.
  }
  return null
}

export function saveProjectThumbnailFromScreenshot(projectId: string, dataUrl: string): void {
  if (!projectId || !dataUrl) {
    return
  }
  try {
    const image = new Image()
    image.onload = (): void => {
      try {
        const sourceWidth = image.naturalWidth || image.width
        const sourceHeight = image.naturalHeight || image.height
        if (sourceWidth <= 0 || sourceHeight <= 0) {
          return
        }
        const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / sourceWidth)
        const width = Math.max(1, Math.round(sourceWidth * scale))
        const height = Math.max(1, Math.round(sourceHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const context = canvas.getContext('2d')
        if (!context) {
          return
        }
        context.fillStyle = ROBLUE_THEME_TOKENS[getDocumentThemeMode()].viewport.thumbnailBg
        context.fillRect(0, 0, width, height)
        context.drawImage(image, 0, 0, width, height)
        const thumbnail = canvas.toDataURL('image/jpeg', THUMBNAIL_QUALITY)
        if (!thumbnail.startsWith('data:image/')) {
          return
        }
        try {
          window.localStorage.setItem(`${THUMBNAIL_KEY_PREFIX}${projectId}`, thumbnail)
        } catch {
          // Quota or disabled storage: thumbnails are best-effort only.
        }
        notify(projectId)
      } catch {
        // Canvas encoding can fail for tainted or unsupported image data.
      }
    }
    image.onerror = (): void => {
      // Unreadable screenshots simply do not produce a thumbnail.
    }
    image.src = dataUrl
  } catch {
    // Image/canvas APIs unavailable: thumbnails are best-effort only.
  }
}
