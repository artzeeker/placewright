export type ThumbnailFormat = 'icon' | 'thumbnail'

export interface CropRect {
  sx: number
  sy: number
  sw: number
  sh: number
}

export interface LuminanceContrastReport {
  avgLuminance: number
  contrastStdDev: number
  rating: 'strong' | 'moderate' | 'low'
  message: string
}

export interface CompetitorTile {
  id: string
  title: string
  playingLabel: string
  likeLabel: string
  imageDataUrl: string | null
  accentIndex: number
}

export const FORMAT_SPECS: Record<
  ThumbnailFormat,
  { width: 512 | 1920; height: 512 | 1080; label: string }
> = {
  icon: { width: 512, height: 512, label: 'Icon (1:1 · 512×512)' },
  thumbnail: { width: 1920, height: 1080, label: 'Thumbnail (16:9 · 1920×1080)' }
}

export const DEFAULT_COMPETITOR_TILES: CompetitorTile[] = [
  { id: 'c1', title: 'Speed Obby', playingLabel: '18.4K', likeLabel: '91%', imageDataUrl: null, accentIndex: 0 },
  { id: 'c2', title: 'Pet Valley', playingLabel: '42.1K', likeLabel: '94%', imageDataUrl: null, accentIndex: 1 },
  { id: 'c3', title: 'Drift Arena', playingLabel: '9.7K', likeLabel: '86%', imageDataUrl: null, accentIndex: 2 },
  { id: 'c4', title: 'Sky Tycoon', playingLabel: '24.3K', likeLabel: '89%', imageDataUrl: null, accentIndex: 3 },
  { id: 'c5', title: 'Dungeon Run', playingLabel: '14.8K', likeLabel: '92%', imageDataUrl: null, accentIndex: 4 },
  { id: 'c6', title: 'Mecha Clash', playingLabel: '11.2K', likeLabel: '88%', imageDataUrl: null, accentIndex: 0 },
  { id: 'c7', title: 'Chef Rush', playingLabel: '6.9K', likeLabel: '85%', imageDataUrl: null, accentIndex: 2 },
  { id: 'c8', title: 'Neon Kart', playingLabel: '15.6K', likeLabel: '90%', imageDataUrl: null, accentIndex: 3 }
]

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

export function computeCoverCropRect(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  zoom = 1,
  panX = 0,
  panY = 0
): CropRect {
  const safeSrcW = Math.max(1, srcW)
  const safeSrcH = Math.max(1, srcH)
  const targetAspect = Math.max(0.01, targetW / Math.max(1, targetH))
  const srcAspect = safeSrcW / safeSrcH

  let baseW = safeSrcW
  let baseH = safeSrcH
  if (srcAspect > targetAspect) {
    baseW = safeSrcH * targetAspect
    baseH = safeSrcH
  } else {
    baseW = safeSrcW
    baseH = safeSrcW / targetAspect
  }

  const safeZoom = clamp(zoom, 1, 4)
  const sw = Math.min(safeSrcW, baseW / safeZoom)
  const sh = Math.min(safeSrcH, baseH / safeZoom)

  const maxOffsetX = Math.max(0, (safeSrcW - sw) / 2)
  const maxOffsetY = Math.max(0, (safeSrcH - sh) / 2)
  const cx = safeSrcW / 2 + maxOffsetX * clamp(panX, -1, 1)
  const cy = safeSrcH / 2 + maxOffsetY * clamp(panY, -1, 1)

  const sx = clamp(cx - sw / 2, 0, Math.max(0, safeSrcW - sw))
  const sy = clamp(cy - sh / 2, 0, Math.max(0, safeSrcH - sh))

  return { sx, sy, sw, sh }
}

export function estimateLuminanceContrastFromPixels(
  rgba: Uint8ClampedArray
): LuminanceContrastReport {
  const pixelCount = Math.floor(rgba.length / 4)
  if (pixelCount === 0) {
    return {
      avgLuminance: 0,
      contrastStdDev: 0,
      rating: 'low',
      message: 'No pixels sampled.'
    }
  }

  // Subsample large buffers deterministically for speed.
  const stride = Math.max(1, Math.floor(pixelCount / 10_000))
  let count = 0
  let sum = 0
  let sumSq = 0

  for (let i = 0; i < pixelCount; i += stride) {
    const idx = i * 4
    const lum = 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2]
    sum += lum
    sumSq += lum * lum
    count += 1
  }

  const avg = sum / count
  const variance = Math.max(0, sumSq / count - avg * avg)
  const stdDev = Math.sqrt(variance)

  let rating: LuminanceContrastReport['rating'] = 'strong'
  let message = 'Strong visual contrast and focal separation.'
  if (stdDev < 32) {
    rating = 'low'
    message = 'Low contrast — subject may blend into neighboring Discover tiles.'
  } else if (stdDev < 55) {
    rating = 'moderate'
    message = 'Moderate contrast — consider brighter highlights or darker background depth.'
  }
  if (avg < 40) {
    message = `${message} Image is quite dark on small mobile screens.`
  } else if (avg > 225) {
    message = `${message} Image may appear washed out on light themes.`
  }

  return {
    avgLuminance: Math.round(avg),
    contrastStdDev: Math.round(stdDev),
    rating,
    message
  }
}

export function renderCroppedPngDataUrl(
  img: HTMLImageElement,
  options: {
    format: ThumbnailFormat
    zoom: number
    panX: number
    panY: number
  }
): {
  dataUrl: string
  width: number
  height: number
  contrast: LuminanceContrastReport
} {
  const spec = FORMAT_SPECS[options.format]
  const canvas = document.createElement('canvas')
  canvas.width = spec.width
  canvas.height = spec.height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context.')
  }
  const rect = computeCoverCropRect(
    img.naturalWidth || img.width,
    img.naturalHeight || img.height,
    spec.width,
    spec.height,
    options.zoom,
    options.panX,
    options.panY
  )
  ctx.drawImage(
    img,
    rect.sx,
    rect.sy,
    rect.sw,
    rect.sh,
    0,
    0,
    spec.width,
    spec.height
  )

  const sampleCanvas = document.createElement('canvas')
  sampleCanvas.width = 64
  sampleCanvas.height = 64
  const sampleCtx = sampleCanvas.getContext('2d')
  let contrast: LuminanceContrastReport = {
    avgLuminance: 0,
    contrastStdDev: 0,
    rating: 'low',
    message: 'Contrast estimate unavailable.'
  }
  if (sampleCtx) {
    sampleCtx.drawImage(canvas, 0, 0, 64, 64)
    const imageData = sampleCtx.getImageData(0, 0, 64, 64)
    contrast = estimateLuminanceContrastFromPixels(imageData.data)
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    width: spec.width,
    height: spec.height,
    contrast
  }
}
