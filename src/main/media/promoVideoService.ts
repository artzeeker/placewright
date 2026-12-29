import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, statSync } from 'node:fs'
import { mkdir, readdir, rename, rm, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type {
  DirectApiProviderId,
  FfmpegStatus,
  PromoCopyDraft,
  PromoCopyDraftRequest,
  PromoFramingMode,
  PromoRenderProgressEvent,
  PromoRenderRequest,
  PromoRenderResult,
  PromoTemplateId
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import { buildCommandInvocation, captureCommand } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { ProjectService } from '../projects/projectService'
import { findOnPath } from '../scaffold/toolchainService'
import { getManagedToolsDir, managedFfmpegCandidates } from '../setup/managedPaths'
import {
  FFMPEG_MANAGED_ENTRY,
  type ManagedFfmpegCatalogEntry
} from '../setup/toolCatalog'
import {
  validateDownloadUrl,
  type ZipExtractor
} from '../setup/toolInstallerService'

const PROMO_PROCESS_ID = 'media-promo-render'
const MAX_DURATION_SEC = 180
const ALLOWED_CLIP_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv'])
const MAX_FFMPEG_DOWNLOAD_BYTES = 260 * 1024 * 1024

export function escapeFfmpegFilterText(value: string): string {
  return value
    .replace(/\r\n/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/;/g, '\\;')
    .trim()
}

export function parseFfmpegProgressTimeSec(stderrLine: string): number | null {
  const match = /time=(\d{1,3}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderrLine)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  if (![hours, minutes, seconds].every(Number.isFinite)) return null
  return hours * 3600 + minutes * 60 + seconds
}

function findSystemFontPath(platform: NodeJS.Platform): string | null {
  const candidates =
    platform === 'win32'
      ? [
          'C:/Windows/Fonts/segoeui.ttf',
          'C:/Windows/Fonts/arial.ttf',
          'C:/Windows/Fonts/Tahoma.ttf'
        ]
      : platform === 'darwin'
        ? ['/System/Library/Fonts/Supplemental/Arial.ttf']
        : ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function drawTextFilter(
  text: string,
  options: {
    yExpr: string
    fontSize: number
    fontPath?: string | null
    boxColor: string
    fontColor?: string
  }
): string {
  const escaped = escapeFfmpegFilterText(text)
  if (!escaped) return ''
  const parts = [
    ...(options.fontPath
      ? [`fontfile='${escapeFfmpegFilterText(options.fontPath)}'`]
      : []),
    `text='${escaped}'`,
    `fontsize=${options.fontSize}`,
    `fontcolor=${options.fontColor ?? 'white'}`,
    'x=(w-text_w)/2',
    `y=${options.yExpr}`,
    'box=1',
    `boxcolor=${options.boxColor}`,
    'boxborderw=18'
  ]
  return `drawtext=${parts.join(':')}`
}

export function buildPromoFiltergraph(options: {
  templateId: PromoTemplateId
  framing: PromoFramingMode
  hookText: string
  subtitleText?: string
  fontPath?: string | null
}): string {
  const baseChain =
    options.framing === 'blur-pad'
      ? '[0:v]split[bg][fg];[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:6[bgb];[fg]scale=1080:1920:force_original_aspect_ratio=decrease[fgs];[bgb][fgs]overlay=(W-w)/2:(H-h)/2'
      : '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920'

  const overlays: string[] = []
  const hook = options.hookText.trim().slice(0, 80)
  const sub = (options.subtitleText ?? '').trim().slice(0, 90)

  if (options.templateId === 'prompt-story') {
    const f1 = drawTextFilter(hook, {
      yExpr: '170',
      fontSize: 54,
      fontPath: options.fontPath,
      boxColor: 'black@0.72'
    })
    if (f1) overlays.push(f1)
    if (sub) {
      const f2 = drawTextFilter(sub, {
        yExpr: 'h-300',
        fontSize: 38,
        fontPath: options.fontPath,
        boxColor: 'black@0.58'
      })
      if (f2) overlays.push(f2)
    }
  } else if (options.templateId === 'showcase') {
    overlays.push('vignette=PI/6')
    const f1 = drawTextFilter(hook, {
      yExpr: 'h/2-60',
      fontSize: 58,
      fontPath: options.fontPath,
      boxColor: 'black@0.65'
    })
    if (f1) overlays.push(f1)
    if (sub) {
      const f2 = drawTextFilter(sub, {
        yExpr: 'h-260',
        fontSize: 34,
        fontPath: options.fontPath,
        boxColor: 'black@0.5'
      })
      if (f2) overlays.push(f2)
    }
  } else {
    const f1 = drawTextFilter(hook, {
      yExpr: '140',
      fontSize: 48,
      fontPath: options.fontPath,
      boxColor: '0x1e3a8a@0.82'
    })
    if (f1) overlays.push(f1)
    if (sub) {
      const f2 = drawTextFilter(sub, {
        yExpr: 'h-340',
        fontSize: 40,
        fontPath: options.fontPath,
        boxColor: 'black@0.7'
      })
      if (f2) overlays.push(f2)
    }
  }

  if (overlays.length === 0) {
    return `${baseChain},setsar=1[vout]`
  }
  return `${baseChain},${overlays.join(',')},setsar=1[vout]`
}

export function buildFfmpegRenderArgs(options: {
  clipPath: string
  outputPath: string
  filtergraph: string
  startSec: number
  durationSec: number
}): string[] {
  return [
    '-y',
    '-ss',
    String(Math.max(0, options.startSec)),
    '-t',
    String(Math.min(MAX_DURATION_SEC, Math.max(0.5, options.durationSec))),
    '-i',
    options.clipPath,
    '-filter_complex',
    options.filtergraph,
    '-map',
    '[vout]',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-shortest',
    options.outputPath
  ]
}

function buildFallbackCopy(
  projectName: string,
  templateId: PromoTemplateId,
  topic: string
): PromoCopyDraft {
  const cleanTopic = topic.trim() || projectName || 'our new Roblox update'
  if (templateId === 'prompt-story') {
    return {
      hook: `I built ${cleanTopic} in Roblox`,
      subtitle: 'Watch what happens in-game',
      caption: `Testing out ${cleanTopic} in ${projectName}! Drop feedback in the comments.`,
      hashtags: ['#Roblox', '#RobloxDev', '#GameDev', '#IndieGame'],
      source: 'template'
    }
  }
  if (templateId === 'showcase') {
    return {
      hook: cleanTopic,
      subtitle: `${projectName} · Play now on Roblox`,
      caption: `New showcase clip from ${projectName}: ${cleanTopic}. Would you play this?`,
      hashtags: ['#RobloxShowcase', '#RobloxDev', '#Gaming', '#Roblox'],
      source: 'template'
    }
  }
  return {
    hook: `Quick Tip: ${cleanTopic}`,
    subtitle: 'Try this in your own game',
    caption: `One practical Roblox dev trick we used in ${projectName} for ${cleanTopic}.`,
    hashtags: ['#RobloxStudio', '#Luau', '#RobloxDev', '#GameDevTips'],
    source: 'template'
  }
}

export interface PromoVideoServiceDeps {
  projectService: Pick<ProjectService, 'findById'>
  supervisor: ProcessSupervisor
  logger: Logger
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  fetchFn?: typeof fetch
  extractZipFn?: ZipExtractor
  ffmpegCatalogEntry?: ManagedFfmpegCatalogEntry
  allowLocalhostHttp?: boolean
  getDirectApiAuth?: () => {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null
  emitProgress?: (event: PromoRenderProgressEvent) => void
}

async function defaultExtractZip(
  zipPath: string,
  destinationDir: string,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) {
    throw new Error('Installation cancelled.')
  }
  if (process.platform === 'win32') {
    const escapedZip = zipPath.replace(/'/g, "''")
    const escapedDest = destinationDir.replace(/'/g, "''")
    const result = await captureCommand(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`
      ],
      { timeoutMs: 120_000 }
    )
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || 'Expand-Archive failed.')
    }
    return
  }
  const result = await captureCommand('unzip', ['-o', zipPath, '-d', destinationDir], {
    timeoutMs: 120_000
  })
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || 'unzip failed.')
  }
}

async function locateExtractedFfmpegBinary(
  rootDir: string,
  fileName: string
): Promise<string | null> {
  const queue = [rootDir]
  while (queue.length > 0) {
    const current = queue.shift()!
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
        return full
      }
      if (entry.isDirectory()) {
        queue.push(full)
      }
    }
  }
  return null
}

export class PromoVideoService {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly fetchFn: typeof fetch
  private readonly extractZipFn: ZipExtractor
  private readonly ffmpegEntry: ManagedFfmpegCatalogEntry
  private activeJobId: string | null = null
  private renderCancelled = false

  constructor(private readonly deps: PromoVideoServiceDeps) {
    this.env = deps.env ?? process.env
    this.platform = deps.platform ?? process.platform
    this.fetchFn = deps.fetchFn ?? globalThis.fetch
    this.extractZipFn = deps.extractZipFn ?? defaultExtractZip
    this.ffmpegEntry = deps.ffmpegCatalogEntry ?? FFMPEG_MANAGED_ENTRY
  }

  private resolveFfmpegBinary(): {
    source: FfmpegStatus['source']
    binaryPath: string | null
  } {
    const override = this.env.ROBLUE_FFMPEG_PATH?.trim()
    if (override && existsSync(override)) {
      return { source: 'override', binaryPath: path.resolve(override) }
    }
    const onPath = findOnPath(this.env, 'ffmpeg', this.platform)
    if (onPath && existsSync(onPath)) {
      return { source: 'path', binaryPath: onPath }
    }
    for (const candidate of managedFfmpegCandidates(this.env, this.platform)) {
      if (existsSync(candidate)) {
        return { source: 'managed', binaryPath: candidate }
      }
    }
    return { source: 'none', binaryPath: null }
  }

  async getFfmpegStatus(): Promise<FfmpegStatus> {
    const { source, binaryPath } = this.resolveFfmpegBinary()
    if (!binaryPath) {
      return {
        available: false,
        source: 'none',
        path: null,
        version: null,
        managedInstallSupported: this.platform === 'win32',
        downloadSizeHint: this.ffmpegEntry.downloadSizeHint,
        downloadSource: this.ffmpegEntry.downloadSource,
        message:
          'ffmpeg is optional and not installed yet. Install it on demand or add ffmpeg to PATH to render 9:16 MP4 promos.'
      }
    }

    let version: string | null = null
    try {
      const res = await captureCommand(binaryPath, ['-version'], {
        env: this.env,
        timeoutMs: 5_000
      })
      const firstLine = (res.stdout || res.stderr).split(/\r?\n/)[0]?.trim()
      if (firstLine) {
        version = firstLine.slice(0, 80)
      }
    } catch {
      version = null
    }

    return {
      available: true,
      source,
      path: binaryPath,
      version,
      managedInstallSupported: this.platform === 'win32',
      downloadSizeHint: this.ffmpegEntry.downloadSizeHint,
      downloadSource: this.ffmpegEntry.downloadSource,
      message: null
    }
  }

  async installManagedFfmpeg(): Promise<FfmpegStatus> {
    const existing = this.resolveFfmpegBinary()
    if (existing.binaryPath) {
      return this.getFfmpegStatus()
    }
    if (
      /^0+$/.test(this.ffmpegEntry.sha256) &&
      !this.deps.allowLocalhostHttp
    ) {
      throw new Error(
        'Managed ffmpeg checksum is not pinned in this build. Install ffmpeg on your PATH (e.g. winget install Gyan.FFmpeg) or set ROBLUE_FFMPEG_PATH.'
      )
    }

    const parsedUrl = validateDownloadUrl(
      this.ffmpegEntry.url,
      Boolean(this.deps.allowLocalhostHttp)
    )
    const tempDir = path.join(os.tmpdir(), `roblue-ffmpeg-${randomUUID()}`)
    const zipPath = path.join(tempDir, 'ffmpeg.zip')
    const extractDir = path.join(tempDir, 'extract')
    const managedRoot = path.join(
      getManagedToolsDir(this.env, this.platform),
      'ffmpeg'
    )

    await mkdir(extractDir, { recursive: true })
    try {
      const response = await this.fetchFn(parsedUrl.toString(), {
        signal: AbortSignal.timeout(120_000)
      })
      if (!response.ok || !response.body) {
        throw new Error(`ffmpeg download failed (HTTP ${response.status}).`)
      }

      const hash = createHash('sha256')
      let totalBytes = 0
      const writer = createWriteStream(zipPath)
      const readable = Readable.fromWeb(
        response.body as unknown as WebReadableStream<Uint8Array>
      )
      await new Promise<void>((resolve, reject) => {
        readable.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_FFMPEG_DOWNLOAD_BYTES) {
            readable.destroy(new Error('ffmpeg download exceeded safety limit.'))
            return
          }
          hash.update(chunk)
        })
        readable.on('error', reject)
        writer.on('error', reject)
        writer.on('finish', resolve)
        readable.pipe(writer)
      })

      const digest = hash.digest('hex').toLowerCase()
      if (digest !== this.ffmpegEntry.sha256.toLowerCase()) {
        throw new Error(
          `SHA-256 checksum mismatch for ffmpeg archive (expected ${this.ffmpegEntry.sha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…). Refusing to install.`
        )
      }

      const controller = new AbortController()
      await this.extractZipFn(zipPath, extractDir, controller.signal)
      const exeName = this.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
      const foundExe = await locateExtractedFfmpegBinary(extractDir, exeName)
      if (!foundExe) {
        throw new Error(`Archive did not contain ${exeName}.`)
      }

      const destBinDir = path.join(managedRoot, 'bin')
      await mkdir(destBinDir, { recursive: true })
      const destExe = path.join(destBinDir, exeName)
      await rename(foundExe, destExe)
      return this.getFfmpegStatus()
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async draftPromoCopy(request: PromoCopyDraftRequest): Promise<PromoCopyDraft> {
    const project = this.deps.projectService.findById(request.projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    const fallback = buildFallbackCopy(
      project.name,
      request.templateId,
      request.topic
    )
    const auth = this.deps.getDirectApiAuth?.()
    if (!auth) {
      return fallback
    }

    try {
      const prompt = [
        'Return strict JSON only with keys: hook, subtitle, caption, hashtags (array of 4-6 strings starting with #).',
        `Game: ${project.name}`,
        `Template: ${request.templateId}`,
        `Topic: ${request.topic}`,
        ...(request.userNote ? [`Notes: ${request.userNote}`] : []),
        'Keep hook under 55 chars and subtitle under 65 chars.'
      ].join('\n')

      const endpoint =
        auth.provider === 'anthropic'
          ? 'https://api.anthropic.com/v1/messages'
          : `${(auth.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`

      const response =
        auth.provider === 'anthropic'
          ? await this.fetchFn(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-api-key': auth.apiKey,
                'anthropic-version': '2023-06-01'
              },
              body: JSON.stringify({
                model: auth.customModel || 'claude-3-5-sonnet-latest',
                max_tokens: 300,
                messages: [{ role: 'user', content: prompt }]
              }),
              signal: AbortSignal.timeout(15_000)
            })
          : await this.fetchFn(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${auth.apiKey}`
              },
              body: JSON.stringify({
                model: auth.customModel || 'gpt-4o-mini',
                messages: [{ role: 'user', content: prompt }]
              }),
              signal: AbortSignal.timeout(15_000)
            })

      if (!response.ok) return fallback
      const json = (await response.json()) as Record<string, unknown>
      const rawText =
        auth.provider === 'anthropic'
          ? String(
              (
                (json.content as Array<{ text?: string }> | undefined)?.[0]
                  ?.text ?? ''
              )
            )
          : String(
              (
                (
                  json.choices as
                    | Array<{ message?: { content?: string } }>
                    | undefined
                )?.[0]?.message?.content ?? ''
              )
            )
      const cleaned = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim()
      const parsed = JSON.parse(cleaned) as Partial<PromoCopyDraft>
      if (typeof parsed.hook === 'string' && parsed.hook.trim()) {
        return {
          hook: parsed.hook.trim().slice(0, 80),
          subtitle:
            typeof parsed.subtitle === 'string'
              ? parsed.subtitle.trim().slice(0, 90)
              : fallback.subtitle,
          caption:
            typeof parsed.caption === 'string' && parsed.caption.trim()
              ? parsed.caption.trim().slice(0, 500)
              : fallback.caption,
          hashtags: Array.isArray(parsed.hashtags)
            ? parsed.hashtags
                .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
                .map((tag) => (tag.startsWith('#') ? tag.trim() : `#${tag.trim()}`))
                .slice(0, 8)
            : fallback.hashtags,
          source: 'ai'
        }
      }
      return fallback
    } catch {
      return fallback
    }
  }

  async renderPromo(
    request: PromoRenderRequest,
    resolvedOutputPath: string
  ): Promise<PromoRenderResult> {
    if (this.activeJobId) {
      throw new Error('Another promo render is already running.')
    }
    const { binaryPath } = this.resolveFfmpegBinary()
    if (!binaryPath) {
      throw new Error(
        'ffmpeg is not installed. Click Install ffmpeg or add ffmpeg to PATH first.'
      )
    }

    const ext = path.extname(request.clipPath).toLowerCase()
    if (!ALLOWED_CLIP_EXTS.has(ext)) {
      throw new Error(
        `Unsupported clip format "${ext}". Use .mp4, .mov, .webm, or .mkv.`
      )
    }
    if (!existsSync(request.clipPath) || !statSync(request.clipPath).isFile()) {
      throw new Error('Selected gameplay clip file was not found.')
    }

    const startSec = Math.max(0, Number(request.startSec ?? 0))
    const endSec =
      request.endSec !== undefined && Number.isFinite(request.endSec)
        ? Number(request.endSec)
        : startSec + 15
    const durationSec = endSec - startSec
    if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_DURATION_SEC) {
      throw new Error(`Clip duration must be between 0.5 and ${MAX_DURATION_SEC} seconds.`)
    }

    const jobId = randomUUID()
    this.activeJobId = jobId
    this.renderCancelled = false

    const tempOutput = `${resolvedOutputPath}.roblue-${jobId.slice(0, 8)}.tmp.mp4`
    const filtergraph = buildPromoFiltergraph({
      templateId: request.templateId,
      framing: request.framing,
      hookText: request.hookText,
      subtitleText: request.subtitleText,
      fontPath: findSystemFontPath(this.platform)
    })
    const args = buildFfmpegRenderArgs({
      clipPath: request.clipPath,
      outputPath: tempOutput,
      filtergraph,
      startSec,
      durationSec
    })

    const emit = (
      phase: PromoRenderProgressEvent['phase'],
      percent: number,
      timeSec: number,
      message: string
    ): void => {
      this.deps.emitProgress?.({ jobId, phase, percent, timeSec, message })
    }

    emit('preparing', 0, 0, 'Starting ffmpeg…')
    await mkdir(path.dirname(resolvedOutputPath), { recursive: true })

    try {
      const invocation = buildCommandInvocation(binaryPath, args)
      const child = this.deps.supervisor.spawn(PROMO_PROCESS_ID, invocation, {
        env: this.env,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true
      })

      let stderrTail = ''
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        stderrTail = `${stderrTail}${chunk}`.slice(-2000)
        const sec = parseFfmpegProgressTimeSec(chunk)
        if (sec !== null) {
          const pct = Math.min(99, Math.max(1, Math.round((sec / durationSec) * 100)))
          emit('rendering', pct, sec, `Rendering 9:16 MP4… ${pct}%`)
        }
      })

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code) => resolve(code))
      })

      if (this.renderCancelled) {
        await unlink(tempOutput).catch(() => undefined)
        emit('cancelled', 0, 0, 'Render cancelled.')
        return {
          rendered: false,
          outputPath: null,
          durationSec: 0,
          message: 'Render cancelled.'
        }
      }

      if (exitCode !== 0) {
        await unlink(tempOutput).catch(() => undefined)
        const detail = stderrTail.split(/\r?\n/).filter(Boolean).slice(-2).join(' ')
        throw new Error(`ffmpeg failed (exit ${exitCode})${detail ? `: ${detail}` : ''}`)
      }

      await rename(tempOutput, resolvedOutputPath)
      emit('done', 100, durationSec, `Exported ${path.basename(resolvedOutputPath)}.`)
      return {
        rendered: true,
        outputPath: resolvedOutputPath,
        durationSec,
        message: `Rendered 9:16 MP4 (${durationSec.toFixed(1)}s) to ${resolvedOutputPath}.`
      }
    } catch (error) {
      await unlink(tempOutput).catch(() => undefined)
      const message = error instanceof Error ? error.message : String(error)
      emit('error', 0, 0, message)
      throw error
    } finally {
      this.activeJobId = null
      this.renderCancelled = false
    }
  }

  async cancelRender(): Promise<void> {
    if (!this.activeJobId) return
    this.renderCancelled = true
    await this.deps.supervisor.terminate(PROMO_PROCESS_ID).catch(() => undefined)
  }
}
