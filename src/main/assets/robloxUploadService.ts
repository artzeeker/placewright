import { randomUUID } from 'node:crypto'
import type {
  AssetUploadEvent,
  RobloxOpenCloudStatus,
  RobloxOpenCloudUpdateInput,
  RobloxValidationReport
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import type { SecretVault } from '../security/secretVault'
import type { SettingsService } from '../settings/settingsService'
import { ROBLOX_MAX_FILE_BYTES } from './robloxValidator'

const VAULT_API_KEY_NAME = 'roblox.openCloud.apiKey'
const DEFAULT_OPEN_CLOUD_BASE_URL = 'https://apis.roblox.com'
const DEFAULT_POLL_INTERVAL_MS = 1500
const MAX_POLL_ATTEMPTS = 45

export interface RobloxUploadServiceOptions {
  vault: SecretVault
  settingsService: SettingsService
  logger: Logger
  fetchImpl?: typeof fetch
  baseUrl?: string
  pollIntervalMs?: number
  emitEvent?: (event: AssetUploadEvent) => void
}

interface OperationResponsePayload {
  operationId?: string
  path?: string
  done?: boolean
  error?: { code?: number; message?: string }
  response?: {
    assetId?: string | number
    revisionId?: string | number
  }
}

function resolveBaseUrl(explicit?: string): string {
  const raw =
    explicit ?? process.env.PLACEWRIGHT_ROBLOX_OPEN_CLOUD_BASE_URL ?? DEFAULT_OPEN_CLOUD_BASE_URL
  return raw.trim().replace(/\/+$/, '')
}

function resolvePollIntervalMs(explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 10) {
    return explicit
  }
  const fromEnv = Number(process.env.PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS)
  if (Number.isFinite(fromEnv) && fromEnv >= 10) {
    return fromEnv
  }
  return DEFAULT_POLL_INTERVAL_MS
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Upload cancelled.'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Upload cancelled.'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function extractNumericAssetId(payload: OperationResponsePayload): string | null {
  const raw = payload.response?.assetId
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return String(Math.trunc(raw))
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return raw.trim()
  }
  return null
}

function buildPollUrl(baseUrl: string, payload: OperationResponsePayload): string | null {
  if (payload.operationId && payload.operationId.trim()) {
    return `${baseUrl}/assets/v1/operations/${encodeURIComponent(payload.operationId.trim())}`
  }
  if (payload.path && payload.path.trim()) {
    const cleanPath = payload.path.trim().replace(/^\/+/, '')
    if (cleanPath.startsWith('assets/v1/')) {
      return `${baseUrl}/${cleanPath}`
    }
    if (cleanPath.startsWith('operations/')) {
      return `${baseUrl}/assets/v1/${cleanPath}`
    }
    return `${baseUrl}/assets/v1/${cleanPath}`
  }
  return null
}

export class RobloxUploadService {
  private readonly vault: SecretVault
  private readonly settingsService: SettingsService
  private readonly logger: Logger
  private readonly fetchImpl: typeof fetch
  private readonly baseUrl: string
  private readonly pollIntervalMs: number
  private readonly emitEvent?: (event: AssetUploadEvent) => void
  private readonly activeControllers = new Map<string, AbortController>()

  constructor(options: RobloxUploadServiceOptions) {
    this.vault = options.vault
    this.settingsService = options.settingsService
    this.logger = options.logger
    this.fetchImpl = options.fetchImpl ?? fetch
    this.baseUrl = resolveBaseUrl(options.baseUrl)
    this.pollIntervalMs = resolvePollIntervalMs(options.pollIntervalMs)
    this.emitEvent = options.emitEvent
  }

  getConfigStatus(): RobloxOpenCloudStatus {
    const encryptionAvailable = this.vault.isAvailable()
    const hasApiKey = this.vault.has(VAULT_API_KEY_NAME)
    const creatorType = this.settingsService.getRobloxOpenCloudCreatorType()
    const creatorId = this.settingsService.getRobloxOpenCloudCreatorId()
    return {
      configured: encryptionAvailable && hasApiKey && creatorId.length > 0,
      encryptionAvailable,
      hasApiKey,
      maskedKeyHint: this.vault.getMaskedHint(VAULT_API_KEY_NAME),
      creatorType,
      creatorId
    }
  }

  updateConfig(input: RobloxOpenCloudUpdateInput): RobloxOpenCloudStatus {
    if (input.creatorType !== undefined) {
      this.settingsService.setRobloxOpenCloudCreatorType(input.creatorType)
    }
    if (input.creatorId !== undefined) {
      this.settingsService.setRobloxOpenCloudCreatorId(input.creatorId)
    }
    if (input.clearApiKey) {
      this.vault.delete(VAULT_API_KEY_NAME)
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      this.vault.set(VAULT_API_KEY_NAME, input.apiKey.trim())
    }
    return this.getConfigStatus()
  }

  cancel(jobId?: string): void {
    if (jobId) {
      const controller = this.activeControllers.get(jobId)
      if (controller) controller.abort()
      return
    }
    for (const controller of this.activeControllers.values()) {
      controller.abort()
    }
  }

  async uploadModel(params: {
    projectId: string
    assetId: string
    slug: string
    displayName: string
    description: string
    glbBytes: Uint8Array
    validation: RobloxValidationReport
  }): Promise<{ robloxAssetId: string; operationId: string | null }> {
    const status = this.getConfigStatus()
    if (!status.configured) {
      throw new Error(
        'Roblox Open Cloud is not configured. Save your API key and Creator ID in Agent & Settings first.'
      )
    }
    if (params.glbBytes.byteLength > ROBLOX_MAX_FILE_BYTES) {
      throw new Error('Asset exceeds Roblox 20 MB Open Cloud upload limit. Run Auto-Fix first.')
    }
    if (params.validation.totalTriangles === 0) {
      throw new Error('Asset contains no geometry to upload.')
    }
    if (params.validation.hasNegativeScale) {
      throw new Error('Asset has negative scale. Run Auto-Fix before uploading to Roblox.')
    }

    const apiKey = this.vault.get(VAULT_API_KEY_NAME)
    if (!apiKey) {
      throw new Error('Roblox Open Cloud API key could not be loaded from secure vault.')
    }

    const jobId = randomUUID()
    const controller = new AbortController()
    this.activeControllers.set(jobId, controller)

    try {
      this.emitEvent?.({
        jobId,
        projectId: params.projectId,
        assetId: params.assetId,
        phase: 'uploading',
        message: `Uploading "${params.displayName}" to Roblox Open Cloud…`
      })

      const creatorPayload =
        status.creatorType === 'group'
          ? { groupId: status.creatorId }
          : { userId: status.creatorId }
      const meta = {
        assetType: 'Model',
        displayName: params.displayName.slice(0, 50),
        description: params.description.slice(0, 1000) || 'Uploaded from Placewright 3D Asset Forge',
        creationContext: {
          creator: creatorPayload
        }
      }

      const form = new FormData()
      form.append(
        'request',
        new Blob([JSON.stringify(meta)], { type: 'application/json' })
      )
      form.append(
        'fileContent',
        new Blob([new Uint8Array(params.glbBytes)], { type: 'model/gltf-binary' }),
        `${params.slug}.glb`
      )

      const uploadUrl = `${this.baseUrl}/assets/v1/assets`
      const response = await this.fetchImpl(uploadUrl, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey
        },
        body: form,
        signal: controller.signal
      })

      const rawText = await response.text()
      let payload: OperationResponsePayload = {}
      try {
        payload = rawText ? (JSON.parse(rawText) as OperationResponsePayload) : {}
      } catch {
        // Leave payload empty; non-OK check below surfaces status text.
      }

      if (!response.ok) {
        const msg =
          payload.error?.message ||
          rawText.slice(0, 240) ||
          `Roblox Open Cloud upload failed (HTTP ${response.status}).`
        throw new Error(msg)
      }

      let current = payload
      let operationId = current.operationId ?? null
      const immediateId = extractNumericAssetId(current)
      if (immediateId && current.done !== false) {
        const robloxAssetId = `rbxassetid://${immediateId}`
        this.emitDone(jobId, params.projectId, params.assetId, robloxAssetId)
        this.logger.info('Uploaded 3D asset to Roblox Open Cloud', {
          projectId: params.projectId,
          assetId: params.assetId,
          robloxAssetId
        })
        return { robloxAssetId, operationId }
      }

      const pollUrl = buildPollUrl(this.baseUrl, current)
      if (!pollUrl) {
        throw new Error('Roblox Open Cloud did not return an operation ID or asset ID.')
      }

      for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt += 1) {
        this.emitEvent?.({
          jobId,
          projectId: params.projectId,
          assetId: params.assetId,
          phase: 'polling',
          message: `Processing asset on Roblox Cloud (${attempt}/${MAX_POLL_ATTEMPTS})…`
        })

        await sleep(this.pollIntervalMs, controller.signal)

        const pollRes = await this.fetchImpl(pollUrl, {
          method: 'GET',
          headers: {
            'x-api-key': apiKey
          },
          signal: controller.signal
        })
        const pollText = await pollRes.text()
        let pollPayload: OperationResponsePayload = {}
        try {
          pollPayload = pollText ? (JSON.parse(pollText) as OperationResponsePayload) : {}
        } catch {
          // Handled below
        }
        if (!pollRes.ok) {
          throw new Error(
            pollPayload.error?.message ||
              `Failed while polling Roblox operation (HTTP ${pollRes.status}).`
          )
        }
        current = pollPayload
        operationId = operationId ?? current.operationId ?? null
        if (current.error?.message) {
          throw new Error(`Roblox asset processing failed: ${current.error.message}`)
        }
        if (current.done) {
          const finalNumericId = extractNumericAssetId(current)
          if (!finalNumericId) {
            throw new Error('Roblox operation completed without returning an assetId.')
          }
          const robloxAssetId = `rbxassetid://${finalNumericId}`
          this.emitDone(jobId, params.projectId, params.assetId, robloxAssetId)
          this.logger.info('Uploaded 3D asset to Roblox Open Cloud', {
            projectId: params.projectId,
            assetId: params.assetId,
            robloxAssetId
          })
          return { robloxAssetId, operationId }
        }
      }

      throw new Error('Timed out waiting for Roblox Open Cloud to finish processing the asset.')
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const phase = /abort|cancel/i.test(msg) ? 'cancelled' : 'error'
      this.emitEvent?.({
        jobId,
        projectId: params.projectId,
        assetId: params.assetId,
        phase,
        message: phase === 'cancelled' ? 'Upload cancelled.' : msg,
        error: msg
      })
      throw error
    } finally {
      this.activeControllers.delete(jobId)
    }
  }

  private emitDone(
    jobId: string,
    projectId: string,
    assetId: string,
    robloxAssetId: string
  ): void {
    this.emitEvent?.({
      jobId,
      projectId,
      assetId,
      phase: 'done',
      message: `Uploaded to Roblox Cloud: ${robloxAssetId}`,
      robloxAssetId
    })
  }
}
