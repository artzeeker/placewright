import type { ChatImageAttachment, ChatImageMimeType } from '@shared/contracts'

export const MAX_CHAT_IMAGES = 8
export const MAX_CHAT_IMAGE_BYTES = 10 * 1024 * 1024
const DOWNSCALE_THRESHOLD_BYTES = 2.5 * 1024 * 1024
const MAX_IMAGE_DIMENSION = 1920

const ALLOWED_MIMES = new Set<ChatImageMimeType>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])

function normalizeMime(raw: string): ChatImageMimeType | null {
  const lower = raw.toLowerCase().trim()
  if (lower === 'image/jpg') {
    return 'image/jpeg'
  }
  return ALLOWED_MIMES.has(lower as ChatImageMimeType) ? (lower as ChatImageMimeType) : null
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Could not read image data.'))
      }
    }
    reader.onerror = () => reject(new Error('Could not read image file.'))
    reader.readAsDataURL(blob)
  })
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not decode image.'))
    image.src = dataUrl
  })
}

function makeAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export async function normalizeImageFile(
  file: File | Blob,
  fallbackLabel?: string
): Promise<ChatImageAttachment> {
  const mimeType = normalizeMime(file.type || 'image/png')
  if (!mimeType) {
    throw new Error('Only PNG, JPEG, WebP, or GIF images are supported.')
  }
  if (file.size === 0) {
    throw new Error('Image file is empty.')
  }
  if (file.size > MAX_CHAT_IMAGE_BYTES) {
    throw new Error('Image must be 10 MB or smaller.')
  }

  let dataUrl = await readBlobAsDataUrl(file)
  let width: number | undefined
  let height: number | undefined

  if (mimeType !== 'image/gif') {
    try {
      const img = await loadImageElement(dataUrl)
      width = img.naturalWidth
      height = img.naturalHeight
      const needsResize =
        width > MAX_IMAGE_DIMENSION ||
        height > MAX_IMAGE_DIMENSION ||
        file.size > DOWNSCALE_THRESHOLD_BYTES
      if (needsResize && width > 0 && height > 0) {
        const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(width, height))
        const targetW = Math.max(1, Math.round(width * scale))
        const targetH = Math.max(1, Math.round(height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = targetW
        canvas.height = targetH
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, targetW, targetH)
          const outputMime: ChatImageMimeType =
            mimeType === 'image/png' && file.size <= DOWNSCALE_THRESHOLD_BYTES
              ? 'image/png'
              : 'image/jpeg'
          const candidate =
            outputMime === 'image/jpeg'
              ? canvas.toDataURL('image/jpeg', 0.88)
              : canvas.toDataURL('image/png')
          if (candidate.length < dataUrl.length) {
            dataUrl = candidate
            width = targetW
            height = targetH
            return {
              id: makeAttachmentId(),
              dataUrl,
              mimeType: outputMime,
              label:
                (file instanceof File && file.name ? file.name : fallbackLabel)?.slice(0, 120) ||
                undefined,
              width,
              height
            }
          }
        }
      }
    } catch {
      // Keep original data URL if canvas probing is unavailable.
    }
  }

  return {
    id: makeAttachmentId(),
    dataUrl,
    mimeType,
    label:
      (file instanceof File && file.name ? file.name : fallbackLabel)?.slice(0, 120) || undefined,
    width,
    height
  }
}

export function extractClipboardImages(data: DataTransfer | null | undefined): File[] {
  if (!data) {
    return []
  }
  const files: File[] = []
  if (data.items) {
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i]
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          files.push(file)
        }
      }
    }
  }
  if (files.length === 0 && data.files) {
    for (let i = 0; i < data.files.length; i += 1) {
      const file = data.files[i]
      if (file.type.startsWith('image/')) {
        files.push(file)
      }
    }
  }
  return files
}
