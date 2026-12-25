import { existsSync, readdirSync, statSync } from 'node:fs'
import { readdir as readdirAsync, stat as statAsync } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import type {
  Project,
  RojoServerStatus,
  StudioCockpitStatus,
  StudioConsoleResult,
  StudioInstallationInfo,
  StudioInstanceSummary,
  StudioMcpInfo,
  StudioScreenshotResult
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import { buildCommandInvocation, captureCommand } from '../process/command'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { ProjectService } from '../projects/projectService'
import {
  StudioMcpClient,
  extractMcpText,
  isStudioMcpTransportError,
  type McpCallToolResult
} from './studioMcpClient'

const REQUIRED_STUDIO_TOOLS = [
  'list_roblox_studios',
  'get_studio_state',
  'start_stop_play',
  'get_console_output',
  'screen_capture'
] as const

const ROJO_PROCESS_ID = 'studio-rojo'
const STUDIO_MCP_PROCESS_ID = 'studio-mcp'
const ROJO_DEFAULT_PORT = 34872
const ROJO_PORT_ATTEMPTS = 20
const ROJO_START_PORT_RETRIES = 4
const MAX_ROJO_OUTPUT_LINES = 80
const MAX_ROJO_LINE_BUFFER_CHARS = 16 * 1024
const MAX_STUDIO_STATE_LOOKUPS = 6
const MAX_IMAGE_DATA_CHARS = 25_000_000
const MIN_IMAGE_BYTES = 16
const STUDIO_CACHE_TTL_MS = 15_000

export interface StudioServiceOptions {
  projectService: ProjectService
  supervisor: ProcessSupervisor
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  appVersion?: string
  logger?: Logger
}

interface StudioDiscovery {
  info: StudioInstallationInfo
  error: string | null
}

interface RojoProbe {
  available: boolean
  launcher: string | null
  version: string | null
  projectFile: string | null
  message: string | null
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name]
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

async function isFileAsync(candidate: string): Promise<boolean> {
  try {
    return (await statAsync(candidate)).isFile()
  } catch {
    return false
  }
}

async function isDirectoryAsync(candidate: string): Promise<boolean> {
  try {
    return (await statAsync(candidate)).isDirectory()
  } catch {
    return false
  }
}

function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringField(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return null
}

function numberField(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
      return Number(value)
    }
  }
  return null
}

function booleanField(record: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'boolean') return value
  }
  return null
}

function findArrayField(record: Record<string, unknown>, keys: string[]): unknown[] | null {
  for (const key of keys) {
    const value = record[key]
    if (Array.isArray(value)) return value
  }
  return null
}

function isNegatedPlayState(value: string): boolean {
  return /(?:^|[^a-z])(?:can(?:not|'t)|not|non|never)[\s_-]*(?:in[\s_-]*)?(?:play|playing|run|running)/i.test(
    value
  )
}

function inferPlayStateFromText(value: string): boolean | null {
  if (isNegatedPlayState(value)) return false
  if (/play|run/i.test(value)) return true
  if (/edit|stop|idle/i.test(value)) return false
  return null
}

export function inferPlayState(
  record: Record<string, unknown> | string | null,
  mode: string | null = null,
  state: string | null = null
): boolean | null {
  if (typeof record === 'string') {
    return inferPlayStateFromText(record)
  }
  if (record) {
    const explicit = booleanField(record, [
      'isPlaying',
      'is_playing',
      'playing',
      'inPlay',
      'in_play'
    ])
    if (explicit !== null) return explicit
  }

  const recordMode = record
    ? stringField(record, ['mode', 'playMode', 'play_mode', 'currentMode'])
    : null
  const recordState = record
    ? stringField(record, ['state', 'playState', 'play_state', 'status', 'studioState'])
    : null
  const effectiveMode = recordMode ?? mode
  const effectiveState = recordState ?? state

  if (effectiveMode) {
    if (isNegatedPlayState(effectiveMode)) return false
    if (/play|run/i.test(effectiveMode)) return true
    if (/edit/i.test(effectiveMode)) return false
  }
  if (effectiveState) {
    if (isNegatedPlayState(effectiveState)) return false
    if (/play|run/i.test(effectiveState)) return true
    if (/edit|stop|idle/i.test(effectiveState)) return false
  }
  return null
}

function normalizeStudioEntry(value: unknown): StudioInstanceSummary | null {
  const record = asRecord(value)
  if (!record) return null
  const id = stringField(record, ['id', 'studioId', 'studio_id'])
  if (!id) return null
  const name = stringField(record, ['name', 'title', 'displayName']) ?? id
  const mode = stringField(record, ['mode', 'playMode', 'play_mode'])
  const state = stringField(record, ['state', 'status', 'playState'])
  const isPlaying = inferPlayState(record, mode, state) ?? false
  return {
    id,
    name,
    mode,
    state,
    isPlaying,
    persistedToCloud: booleanField(record, ['persistedToCloud', 'persisted_to_cloud']),
    placeId:
      stringField(record, ['placeId', 'place_id']) ??
      (numberField(record, ['placeId', 'place_id']) !== null
        ? String(numberField(record, ['placeId', 'place_id']))
        : null),
    universeId:
      stringField(record, ['universeId', 'universe_id']) ??
      (numberField(record, ['universeId', 'universe_id']) !== null
        ? String(numberField(record, ['universeId', 'universe_id']))
        : null),
    file: stringField(record, ['file', 'path', 'fileName'])
  }
}

function parseStudioList(result: McpCallToolResult): StudioInstanceSummary[] {
  const text = extractMcpText(result)
  let data: unknown = parseJsonLoose(text)
  if (data === null) data = result.structuredContent
  if (typeof data === 'string') data = parseJsonLoose(data)
  const record = asRecord(data)
  const list = Array.isArray(data)
    ? data
    : record
      ? findArrayField(record, ['studios', 'instances', 'items'])
      : null
  if (!list) return []
  return list
    .map((item) => normalizeStudioEntry(item))
    .filter((item): item is StudioInstanceSummary => item !== null)
}

function mergeStudioState(
  studio: StudioInstanceSummary,
  result: McpCallToolResult
): StudioInstanceSummary {
  const text = extractMcpText(result)
  let parsed = parseJsonLoose(text)
  if (parsed === null) parsed = result.structuredContent
  if (typeof parsed === 'string') parsed = parseJsonLoose(parsed)
  const record = asRecord(parsed)
  if (!record) return studio

  const mode =
    stringField(record, ['mode', 'playMode', 'play_mode', 'currentMode']) ?? studio.mode
  const state =
    stringField(record, ['state', 'playState', 'play_state', 'status', 'studioState']) ??
    studio.state
  const isPlaying = inferPlayState(record, mode, state) ?? studio.isPlaying
  return {
    ...studio,
    mode,
    state,
    isPlaying
  }
}

function parseConsoleText(result: McpCallToolResult): string {
  const raw = extractMcpText(result)
  if (!raw) {
    return typeof result.structuredContent === 'string' ? result.structuredContent : ''
  }
  const parsed = parseJsonLoose(raw)
  if (parsed === null) {
    return raw.replace(/\r\n/g, '\n')
  }
  const formatValue = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    const record = asRecord(value)
    if (record) {
      const message = stringField(record, ['message', 'text', 'output', 'line'])
      if (message) return message
    }
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  if (Array.isArray(parsed)) {
    return parsed.map(formatValue).join('\n')
  }
  const record = asRecord(parsed)
  if (record) {
    for (const key of ['output', 'console', 'console_output', 'logs', 'lines', 'text', 'content']) {
      const value = record[key]
      if (typeof value === 'string') return value.replace(/\r\n/g, '\n')
      if (Array.isArray(value)) return value.map(formatValue).join('\n')
    }
  }
  return raw.replace(/\r\n/g, '\n')
}

function normalizeImageMime(value: string | undefined | null): string | null {
  if (!value) return null
  const lower = value.trim().toLowerCase()
  if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(lower)) return null
  return lower === 'image/jpg' ? 'image/jpeg' : lower
}

export interface ExtractedImage {
  dataUrl: string
  mimeType: string
  width: number | null
  height: number | null
  note: string | null
}

function detectImageMime(buffer: Buffer): string | null {
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png'
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (buffer.length >= 6) {
    const signature = buffer.toString('ascii', 0, 6)
    if (signature === 'GIF87a' || signature === 'GIF89a') {
      return 'image/gif'
    }
  }
  return null
}

function parseImageDataUrl(data: string): { mime: string; payload: string } | null {
  const match = /^data:([^;,]*)((?:;[^,]*)*),(.*)$/is.exec(data)
  if (!match) return null
  const mime = normalizeImageMime(match[1])
  if (!mime) return null
  const params = match[2]
    .split(';')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0)
  if (!params.includes('base64')) return null
  return { mime, payload: match[3] }
}

function imageFromBase64(
  data: string,
  mimeType: string | null,
  width: number | null,
  height: number | null,
  note: string | null
): ExtractedImage | null {
  if (!data || data.length > MAX_IMAGE_DATA_CHARS) return null

  let declaredMime: string | null = null
  let payload: string
  if (/^data:/i.test(data)) {
    const parsed = parseImageDataUrl(data)
    if (!parsed) return null
    if (typeof mimeType === 'string' && mimeType.trim().length > 0) {
      const explicit = normalizeImageMime(mimeType)
      if (!explicit || explicit !== parsed.mime) return null
    }
    declaredMime = parsed.mime
    payload = parsed.payload
  } else {
    if (typeof mimeType === 'string' && mimeType.trim().length > 0) {
      const explicit = normalizeImageMime(mimeType)
      if (!explicit) return null
      declaredMime = explicit
    }
    payload = data
  }

  const compact = payload.replace(/\s+/g, '')
  if (!compact || compact.length > MAX_IMAGE_DATA_CHARS) return null
  if (compact.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return null

  let decoded: Buffer
  try {
    decoded = Buffer.from(compact, 'base64')
  } catch {
    return null
  }
  if (decoded.length < MIN_IMAGE_BYTES) return null

  const detected = detectImageMime(decoded)
  if (!detected) return null
  if (declaredMime !== null && declaredMime !== detected) return null

  const mime = declaredMime ?? detected
  return {
    dataUrl: `data:${mime};base64,${compact}`,
    mimeType: mime,
    width,
    height,
    note
  }
}

export function extractImageFromMcp(
  result: McpCallToolResult
): ExtractedImage | null {
  const content = Array.isArray(result.content) ? result.content : []
  const textNotes: string[] = []
  let directImage: ExtractedImage | null = null

  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'text' && typeof item.text === 'string') {
      textNotes.push(item.text)
      continue
    }
    if (!directImage && item.type === 'image' && typeof item.data === 'string') {
      const image = imageFromBase64(item.data, item.mimeType ?? null, null, null, null)
      if (image) {
        directImage = image
      }
      continue
    }
    if (
      !directImage &&
      item.type === 'resource' &&
      item.resource &&
      typeof item.resource.blob === 'string'
    ) {
      const image = imageFromBase64(
        item.resource.blob,
        item.resource.mimeType ?? null,
        null,
        null,
        null
      )
      if (image) {
        directImage = image
      }
    }
  }

  const noteText = textNotes.join('\n').trim()
  if (directImage) {
    return { ...directImage, note: noteText || null }
  }

  const dataUrlMatch = /data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+/i.exec(
    noteText
  )
  if (dataUrlMatch) {
    const image = imageFromBase64(dataUrlMatch[0], null, null, null, null)
    if (image) return image
  }

  const candidates: unknown[] = []
  for (const text of textNotes) {
    const parsed = parseJsonLoose(text)
    if (parsed !== null) candidates.push(parsed)
  }
  if (result.structuredContent !== undefined) candidates.push(result.structuredContent)

  const visit = (value: unknown, depth: number, hint: string): ExtractedImage | null => {
    if (depth > 5 || value === null || value === undefined) return null
    if (typeof value === 'string') {
      if (/^data:image\//i.test(value)) {
        return imageFromBase64(value, null, null, null, null)
      }
      if (
        value.length > 64 &&
        /(image|screenshot|capture|data|base64|blob)/i.test(hint)
      ) {
        return imageFromBase64(value, null, null, null, null)
      }
      return null
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item, depth + 1, hint)
        if (found) return found
      }
      return null
    }
    const record = asRecord(value)
    if (!record) return null
    const rawMime = stringField(record, ['mimeType', 'mime_type', 'mime'])
    if (rawMime !== null && normalizeImageMime(rawMime) === null) return null
    const width = numberField(record, ['width'])
    const height = numberField(record, ['height'])
    for (const key of ['data', 'base64', 'image', 'image_data', 'screenshot', 'blob', 'content']) {
      const candidate = record[key]
      if (typeof candidate === 'string' && candidate.length > 0) {
        const found = imageFromBase64(
          candidate,
          rawMime,
          width,
          height,
          noteText || null
        )
        if (found) return found
      }
    }
    for (const [key, child] of Object.entries(record)) {
      const found = visit(child, depth + 1, key)
      if (found) return found
    }
    return null
  }

  for (const candidate of candidates) {
    const found = visit(candidate, 0, 'image')
    if (found) {
      return { ...found, note: found.note ?? (noteText ? noteText.slice(0, 500) : null) }
    }
  }
  return null
}

function emptyRojoStatus(overrides: Partial<RojoServerStatus> = {}): RojoServerStatus {
  return {
    state: 'stopped',
    launcher: null,
    version: null,
    projectFile: null,
    port: null,
    url: null,
    pid: null,
    projectId: null,
    startedAt: null,
    message: null,
    output: [],
    ...overrides
  }
}

export class StudioService {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly appVersion: string
  private readonly logger?: Logger

  private mcpClient: StudioMcpClient | null = null
  private mcpPath: string | null = null
  private mcpConnecting: {
    path: string
    promise: Promise<StudioMcpClient>
  } | null = null
  private rojoStatus: RojoServerStatus = emptyRojoStatus()
  private rojoChild: ReturnType<ProcessSupervisor['spawn']> | null = null
  private rojoProbes = new Map<string, RojoProbe>()
  private rojoStopping = false
  private rojoGeneration = 0
  private studioDiscoveryCache: { value: StudioDiscovery; at: number } | null = null
  private studioProcessCache: { value: boolean | null; at: number } | null = null

  constructor(private readonly options: StudioServiceOptions) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.appVersion = options.appVersion ?? '0.1.0'
    this.logger = options.logger
  }

  async getCockpitStatus(
    projectId: string,
    refresh = false
  ): Promise<StudioCockpitStatus> {
    const project = this.requireProject(projectId)
    if (refresh) {
      this.rojoProbes.delete(project.id)
    }

    const discovery = await this.discoverStudioInstallation(refresh)
    const [rojo, studio] = await Promise.all([
      this.buildRojoStatus(project, refresh),
      this.buildStudioSnapshot(discovery)
    ])
    const studioProcessRunning = await this.detectStudioProcess(
      refresh,
      studio.studios.length
    )

    let message: string | null = null
    if (discovery.error) {
      message = discovery.error
    } else if (studio.mcp.state !== 'connected' || !studio.mcp.supported) {
      message = studio.mcp.message
    } else if (studio.studios.length === 0) {
      if (studioProcessRunning === true) {
        message =
          'Roblox Studio is running, but no active Studio instance was reported over MCP. Open a place in Studio or check that Studio MCP is enabled, then refresh.'
      } else if (studioProcessRunning === false) {
        message =
          'Roblox Studio is closed. Open Roblox Studio and a place to work in, then refresh.'
      } else {
        message =
          'No active Roblox Studio instance was reported. Open Roblox Studio and a place, then refresh.'
      }
    }

    return {
      projectId: project.id,
      studioProcessRunning,
      installation: discovery.info,
      mcp: studio.mcp,
      studios: studio.studios,
      message,
      rojo
    }
  }

  async getInstallationSnapshot(
    refresh = false
  ): Promise<{ info: StudioInstallationInfo; error: string | null }> {
    return this.discoverStudioInstallation(refresh)
  }

  async setPlay(
    projectId: string,
    studioId: string,
    isStart: boolean
  ): Promise<StudioCockpitStatus> {
    const client = await this.requireStudioClient(projectId)
    await this.callStudioTool(
      client,
      'start_stop_play',
      { studio_id: studioId, is_start: isStart },
      20_000
    )
    return this.getCockpitStatus(projectId)
  }

  async getConsole(projectId: string, studioId: string): Promise<StudioConsoleResult> {
    const client = await this.requireStudioClient(projectId)
    const result = await this.callStudioTool(
      client,
      'get_console_output',
      { studio_id: studioId },
      12_000
    )
    return {
      text: parseConsoleText(result),
      capturedAt: new Date().toISOString()
    }
  }

  async getScreenshot(
    projectId: string,
    studioId: string
  ): Promise<StudioScreenshotResult> {
    const client = await this.requireStudioClient(projectId)
    const result = await this.callStudioTool(
      client,
      'screen_capture',
      {
        studio_id: studioId,
        capture_id: `PlacewrightCapture_${Date.now()}`
      },
      25_000
    )
    const image = extractImageFromMcp(result)
    if (!image) {
      const fallbackText = extractMcpText(result).trim().slice(0, 400)
      throw new Error(
        `Studio returned no image data${fallbackText ? `: ${fallbackText}` : '.'}`
      )
    }
    return {
      dataUrl: image.dataUrl,
      mimeType: image.mimeType,
      width: image.width,
      height: image.height,
      capturedAt: new Date().toISOString(),
      note: image.note
    }
  }

  isRojoRunningForProject(projectId: string): boolean {
    return (
      this.rojoStatus.projectId === projectId &&
      (this.rojoStatus.state === 'running' || this.rojoStatus.state === 'starting')
    )
  }

  async startRojo(projectId: string): Promise<StudioCockpitStatus> {
    const project = this.requireProject(projectId)

    if (this.rojoStatus.state === 'running' && this.rojoStatus.projectId === projectId) {
      return this.getCockpitStatus(projectId)
    }
    if (this.rojoStatus.state === 'starting') {
      throw new Error('Rojo server is already starting.')
    }
    if (
      this.rojoStatus.state === 'running' &&
      this.rojoStatus.projectId &&
      this.rojoStatus.projectId !== projectId
    ) {
      throw new Error(
        'A Rojo server is already running for another project. Stop it first, then start Rojo here.'
      )
    }

    // Claim the start synchronously before any await so concurrent callers cannot collide.
    const generation = ++this.rojoGeneration
    this.rojoStopping = false
    this.rojoProbes.delete(project.id)
    const startedAt = new Date().toISOString()
    this.rojoStatus = emptyRojoStatus({
      state: 'starting',
      projectId: project.id,
      startedAt
    })

    const current = (): boolean => this.rojoGeneration === generation
    const assertCurrent = (): void => {
      if (!current()) {
        throw new Error('Rojo server start was cancelled.')
      }
    }

    let probe: RojoProbe
    try {
      probe = await this.probeRojo(project, true)
    } catch (error) {
      if (current()) {
        this.rojoStatus = emptyRojoStatus({
          state: 'error',
          projectId: project.id,
          startedAt,
          message: error instanceof Error ? error.message : String(error)
        })
      }
      throw error
    }
    assertCurrent()

    if (!probe.available || !probe.projectFile || !probe.launcher) {
      const message = probe.message ?? 'Rojo is not available for this project.'
      this.rojoStatus = emptyRojoStatus({
        state: 'unavailable',
        launcher: probe.launcher,
        version: probe.version,
        projectFile: probe.projectFile,
        message
      })
      throw new Error(message)
    }

    const launcher = probe.launcher
    const projectFile = probe.projectFile
    let nextPortStart = ROJO_DEFAULT_PORT
    let lastError: Error | null = null

    for (let attempt = 0; attempt < ROJO_START_PORT_RETRIES; attempt += 1) {
      assertCurrent()
      let port: number
      try {
        port = await findAvailablePort(nextPortStart, ROJO_PORT_ATTEMPTS)
      } catch {
        assertCurrent()
        const message = 'Could not find a free local port for the Rojo server.'
        this.rojoStatus = emptyRojoStatus({
          state: 'error',
          launcher,
          version: probe.version,
          projectFile,
          projectId: project.id,
          startedAt,
          message,
          output: [...this.rojoStatus.output]
        })
        throw new Error(message)
      }
      assertCurrent()
      nextPortStart = port + 1
      const url = `http://127.0.0.1:${port}`
      this.rojoStatus = emptyRojoStatus({
        state: 'starting',
        launcher,
        version: probe.version,
        projectFile,
        port,
        url,
        projectId: project.id,
        startedAt,
        message: null,
        output: attempt > 0 ? [] : [...this.rojoStatus.output]
      })

      const invocation = buildCommandInvocation(launcher, [
        'serve',
        projectFile,
        '--port',
        String(port),
        '--color',
        'never'
      ])

      let child: ReturnType<ProcessSupervisor['spawn']>
      try {
        child = this.options.supervisor.spawn(ROJO_PROCESS_ID, invocation, {
          cwd: project.path,
          env: this.commandEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        })
      } catch (error) {
        const message = `Could not start Rojo: ${
          error instanceof Error ? error.message : String(error)
        }`
        this.rojoStatus = emptyRojoStatus({
          state: 'error',
          launcher,
          version: probe.version,
          projectFile,
          projectId: project.id,
          startedAt,
          message,
          output: [...this.rojoStatus.output]
        })
        throw new Error(message)
      }

      this.rojoChild = child
      this.rojoStatus.pid = child.pid ?? null
      this.attachRojoOutput(child, 'stdout')
      this.attachRojoOutput(child, 'stderr')
      child.once('error', (error) => {
        this.handleRojoProcessEnd(child, null, `Rojo process error: ${error.message}`)
      })
      child.once('exit', (code, signal) => {
        this.handleRojoProcessEnd(
          child,
          code,
          signal
            ? `Rojo server exited unexpectedly (signal ${signal})`
            : 'Rojo server exited unexpectedly'
        )
      })
      const childClosed = new Promise<void>((resolve) => {
        child.once('close', () => resolve())
      })

      const ready = await waitForPort(port, child, 10_000)
      if (!current()) {
        if (this.rojoChild === child) {
          this.rojoChild = null
        }
        await this.options.supervisor.terminate(ROJO_PROCESS_ID).catch(() => undefined)
        throw new Error('Rojo server start was cancelled.')
      }

      if (ready && this.rojoChild === child && this.rojoStatus.state !== 'error') {
        this.rojoStatus = {
          ...this.rojoStatus,
          state: 'running',
          pid: child.pid ?? null,
          startedAt: new Date().toISOString(),
          message: null
        }
        this.logger?.info('Rojo server started', {
          projectId: project.id,
          port,
          pid: child.pid ?? null
        })
        return this.getCockpitStatus(projectId)
      }

      const exited =
        this.rojoChild !== child || this.rojoStatus.state === 'error' || child.exitCode !== null
      if (exited) {
        // Give stdio streams a moment to flush so address-in-use diagnostics are captured.
        await Promise.race([childClosed, sleep(250)])
      }
      const outputText = this.rojoStatus.output.join('\n')
      const lastOutputLine = this.rojoStatus.output[this.rojoStatus.output.length - 1]

      if (!exited) {
        this.rojoChild = null
        await this.options.supervisor.terminate(ROJO_PROCESS_ID).catch(() => undefined)
        const message = `Rojo server did not start listening on ${url} within 10 seconds.${
          lastOutputLine ? ` Last output: ${lastOutputLine}` : ''
        }`
        this.rojoStatus = {
          ...this.rojoStatus,
          state: 'error',
          port: null,
          url: null,
          pid: null,
          message
        }
        throw new Error(message)
      }

      const addressInUse =
        /address already in use|eaddrinuse|port\s+\d+\s+is already in use|already in use/i.test(
          outputText
        )
      if (addressInUse && attempt < ROJO_START_PORT_RETRIES - 1) {
        if (this.rojoChild === child) {
          this.rojoChild = null
        }
        await this.options.supervisor.terminate(ROJO_PROCESS_ID).catch(() => undefined)
        continue
      }

      lastError = new Error(this.rojoStatus.message ?? 'Rojo server failed to start.')
      throw lastError
    }

    throw lastError ?? new Error('Rojo server failed to start.')
  }

  async stopRojo(projectId: string): Promise<StudioCockpitStatus> {
    this.requireProject(projectId)
    this.rojoGeneration += 1
    const child = this.rojoChild
    if (!child && this.rojoStatus.state !== 'starting') {
      if (this.rojoStatus.state === 'error' || this.rojoStatus.state === 'running') {
        this.rojoStatus = emptyRojoStatus({
          launcher: this.rojoStatus.launcher,
          version: this.rojoStatus.version,
          projectFile: this.rojoStatus.projectFile,
          message: null
        })
      }
      return this.getCockpitStatus(projectId)
    }

    this.rojoStopping = true
    this.rojoChild = null
    try {
      await this.options.supervisor.terminate(ROJO_PROCESS_ID)
    } catch (error) {
      this.logger?.warn('Failed to stop Rojo server cleanly', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
    this.rojoStopping = false
    this.rojoStatus = emptyRojoStatus({
      launcher: this.rojoStatus.launcher,
      version: this.rojoStatus.version,
      projectFile: this.rojoStatus.projectFile
    })
    this.logger?.info('Rojo server stopped', { projectId })
    return this.getCockpitStatus(projectId)
  }

  async handleProjectRemoved(projectId: string): Promise<void> {
    this.rojoProbes.delete(projectId)
    if (this.rojoStatus.projectId !== projectId) {
      return
    }
    this.rojoGeneration += 1
    const hadChild = this.rojoChild !== null
    this.rojoStopping = true
    this.rojoChild = null
    if (
      hadChild ||
      this.rojoStatus.state === 'starting' ||
      this.rojoStatus.state === 'running'
    ) {
      try {
        await this.options.supervisor.terminate(ROJO_PROCESS_ID)
      } catch (error) {
        this.logger?.warn('Failed to stop Rojo server for removed project', {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    this.rojoStopping = false
    this.rojoStatus = emptyRojoStatus()
    this.logger?.info('Rojo server stopped for removed project', { projectId })
  }

  async shutdown(): Promise<void> {
    this.rojoGeneration += 1
    this.rojoStopping = true
    this.rojoChild = null
    try {
      await this.options.supervisor.terminate(ROJO_PROCESS_ID)
    } catch {
      // Ignore cleanup errors during shutdown.
    }
    this.rojoStatus = emptyRojoStatus()
    this.rojoStopping = false
    const pending = this.mcpConnecting
    if (pending) {
      try {
        await pending.promise
      } catch {
        // Ignore a connection attempt that failed while shutting down.
      }
    }
    await this.resetMcp()
  }

  private requireProject(projectId: string): Project {
    const project = this.options.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  private commandEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.env }
    delete env.ELECTRON_RUN_AS_NODE
    return env
  }

  private async discoverStudioInstallation(refresh = false): Promise<StudioDiscovery> {
    const now = Date.now()
    if (
      !refresh &&
      this.studioDiscoveryCache &&
      now - this.studioDiscoveryCache.at < STUDIO_CACHE_TTL_MS
    ) {
      return this.studioDiscoveryCache.value
    }

    const overrideRaw = envValue(this.env, 'PLACEWRIGHT_STUDIO_MCP_PATH')?.trim()
    const overridePath = overrideRaw ? path.resolve(overrideRaw) : null
    const overrideValid = overridePath ? await isFileAsync(overridePath) : false

    const versionsDirRaw = envValue(this.env, 'PLACEWRIGHT_STUDIO_VERSIONS_DIR')?.trim()
    const localAppDataRaw = envValue(this.env, 'LOCALAPPDATA')?.trim() ?? ''
    const localAppData = localAppDataRaw ? path.resolve(localAppDataRaw) : null
    const versionsDir =
      versionsDirRaw && versionsDirRaw.length > 0
        ? path.resolve(versionsDirRaw)
        : localAppData
          ? path.join(localAppData, 'Roblox', 'Versions')
          : null

    interface Candidate {
      directory: string
      studioPath: string | null
      mcpPath: string | null
      modified: number
    }

    const candidates: Candidate[] = []
    if (versionsDir && (await isDirectoryAsync(versionsDir))) {
      let entries: string[] = []
      try {
        entries = await readdirAsync(versionsDir)
      } catch {
        entries = []
      }
      const discovered = await Promise.all(
        entries
          .filter((name) => name.startsWith('version-'))
          .map(async (name): Promise<Candidate | null> => {
            const directory = path.join(versionsDir, name)
            if (!(await isDirectoryAsync(directory))) return null
            let modified = 0
            try {
              modified = (await statAsync(directory)).mtimeMs
            } catch {
              modified = 0
            }
            const studioPath = path.join(directory, 'RobloxStudioBeta.exe')
            const mcpPath = path.join(directory, 'StudioMCP.exe')
            const [hasStudio, hasMcp] = await Promise.all([
              isFileAsync(studioPath),
              isFileAsync(mcpPath)
            ])
            if (!hasStudio && !hasMcp) return null
            return {
              directory,
              studioPath: hasStudio ? studioPath : null,
              mcpPath: hasMcp ? mcpPath : null,
              modified
            }
          })
      )
      for (const item of discovered) {
        if (item) candidates.push(item)
      }
    }
    candidates.sort((left, right) => right.modified - left.modified)
    const candidate =
      candidates.find((item) => item.studioPath !== null && item.mcpPath !== null) ??
      candidates.find((item) => item.studioPath !== null) ??
      candidates.find((item) => item.mcpPath !== null) ??
      null

    let batchPath: string | null = null
    if (localAppData) {
      const batchCandidate = path.join(localAppData, 'Roblox', 'mcp.bat')
      batchPath = (await isFileAsync(batchCandidate)) ? batchCandidate : null
    }
    const mcpExecutable = overrideValid ? overridePath : candidate?.mcpPath ?? null
    const studioExecutable = candidate?.studioPath ?? null
    const installed = Boolean(mcpExecutable || studioExecutable)
    const error =
      overridePath && !overrideValid
        ? `PLACEWRIGHT_STUDIO_MCP_PATH points to a file that does not exist: ${overridePath}`
        : null

    const value: StudioDiscovery = {
      info: {
        installed,
        versionDir: candidate?.directory ?? null,
        studioExecutable,
        mcpExecutable,
        batchPath,
        override: Boolean(overridePath)
      },
      error
    }
    this.studioDiscoveryCache = { value, at: Date.now() }
    return value
  }

  private async buildStudioSnapshot(discovery: StudioDiscovery): Promise<{
    mcp: StudioMcpInfo
    studios: StudioInstanceSummary[]
  }> {
    const baseMcp: StudioMcpInfo = {
      state: 'unavailable',
      protocolVersion: null,
      serverName: null,
      serverVersion: null,
      toolCount: 0,
      supported: false,
      missingTools: [...REQUIRED_STUDIO_TOOLS],
      pid: null,
      message: null
    }

    if (discovery.error) {
      return {
        mcp: { ...baseMcp, state: 'unavailable', message: discovery.error },
        studios: []
      }
    }
    const mcpPath = discovery.info.mcpExecutable
    if (!mcpPath) {
      const message = discovery.info.installed
        ? 'StudioMCP.exe was not found in the Roblox Studio installation. Update Roblox Studio or set a custom MCP path.'
        : 'Roblox Studio was not found. Install Roblox Studio (with its built-in Studio MCP) to use the cockpit.'
      return { mcp: { ...baseMcp, state: 'unavailable', message }, studios: [] }
    }

    let client: StudioMcpClient | null = null
    try {
      client = await this.ensureMcpClient(mcpPath)
      const activeClient = client
      const info = activeClient.info ?? (await activeClient.connect())
      const toolNames = new Set(info.tools.map((tool) => tool.name))
      const missingTools = REQUIRED_STUDIO_TOOLS.filter((name) => !toolNames.has(name))
      const supported = missingTools.length === 0
      const mcp: StudioMcpInfo = {
        state: supported ? 'connected' : 'unsupported',
        protocolVersion: info.protocolVersion,
        serverName: info.serverName,
        serverVersion: info.serverVersion,
        toolCount: info.tools.length,
        supported,
        missingTools: [...missingTools],
        pid: activeClient.pid,
        message: supported
          ? null
          : `Studio MCP is missing required cockpit tools: ${missingTools.join(', ')}. This Studio version is not supported.`
      }
      if (!supported) {
        return { mcp, studios: [] }
      }

      const listResult = await activeClient.callTool('list_roblox_studios', {}, 10_000)
      let studios = parseStudioList(listResult)
      if (studios.length > 0) {
        const detailed = await Promise.all(
          studios.slice(0, MAX_STUDIO_STATE_LOOKUPS).map(async (studio) => {
            try {
              const stateResult = await activeClient.callTool(
                'get_studio_state',
                { studio_id: studio.id },
                8_000
              )
              return mergeStudioState(studio, stateResult)
            } catch {
              return studio
            }
          })
        )
        studios = [...detailed, ...studios.slice(MAX_STUDIO_STATE_LOOKUPS)]
      }
      return { mcp, studios }
    } catch (error) {
      const transportError = isStudioMcpTransportError(error)
      if (transportError && client) {
        await this.resetMcp(client)
      }
      const detail = error instanceof Error ? error.message : String(error)
      const message = transportError
        ? `Could not connect to Roblox Studio MCP: ${detail}`
        : `Roblox Studio MCP request failed: ${detail}`
      return {
        mcp: { ...baseMcp, state: 'error', message },
        studios: []
      }
    }
  }

  private ensureMcpClient(mcpPath: string): Promise<StudioMcpClient> {
    if (this.mcpClient && this.mcpPath === mcpPath && this.mcpClient.isAlive) {
      return Promise.resolve(this.mcpClient)
    }
    if (this.mcpConnecting) {
      if (this.mcpConnecting.path === mcpPath) {
        return this.mcpConnecting.promise
      }
      const previous = this.mcpConnecting.promise
      return previous
        .catch(() => undefined)
        .then(() => this.ensureMcpClient(mcpPath))
    }
    const entry: { path: string; promise: Promise<StudioMcpClient> } = {
      path: mcpPath,
      promise: Promise.resolve(null as unknown as StudioMcpClient)
    }
    const promise = this.openMcpClient(mcpPath).finally(() => {
      if (this.mcpConnecting === entry) {
        this.mcpConnecting = null
      }
    })
    entry.promise = promise
    this.mcpConnecting = entry
    return promise
  }

  private async openMcpClient(mcpPath: string): Promise<StudioMcpClient> {
    const previous = this.mcpClient
    const previousPath = this.mcpPath
    if (previous && (previousPath !== mcpPath || !previous.isAlive)) {
      this.mcpClient = null
      this.mcpPath = null
      try {
        await previous.close()
      } catch {
        // Ignore cleanup errors for a broken MCP connection.
      }
    }
    const client = new StudioMcpClient({
      commandPath: mcpPath,
      env: this.env,
      clientName: 'placewright',
      clientVersion: this.appVersion,
      logger: this.logger,
      supervisor: this.options.supervisor,
      processId: STUDIO_MCP_PROCESS_ID
    })
    this.mcpClient = client
    this.mcpPath = mcpPath
    try {
      await client.connect()
      return client
    } catch (error) {
      if (this.mcpClient === client) {
        this.mcpClient = null
        this.mcpPath = null
      }
      try {
        await client.close()
      } catch {
        // Ignore cleanup errors for a failed MCP connection.
      }
      throw error
    }
  }

  private async resetMcp(expected?: StudioMcpClient | null): Promise<void> {
    if (expected && this.mcpClient !== expected) {
      return
    }
    const client = this.mcpClient
    this.mcpClient = null
    this.mcpPath = null
    if (client) {
      try {
        await client.close()
      } catch {
        // Ignore cleanup errors for a broken MCP connection.
      }
    }
  }

  private async requireStudioClient(projectId: string): Promise<StudioMcpClient> {
    const project = this.requireProject(projectId)
    const discovery = await this.discoverStudioInstallation()
    if (discovery.error) {
      throw new Error(discovery.error)
    }
    const mcpPath = discovery.info.mcpExecutable
    if (!mcpPath) {
      throw new Error(
        discovery.info.installed
          ? 'StudioMCP.exe was not found in the Roblox Studio installation.'
          : 'Roblox Studio was not found. Install Roblox Studio to use the cockpit.'
      )
    }
    let client: StudioMcpClient
    try {
      client = await this.ensureMcpClient(mcpPath)
    } catch (error) {
      throw new Error(
        `Could not connect to Roblox Studio MCP for project "${project.name}": ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
    let info = client.info
    if (!info) {
      try {
        info = await client.connect()
      } catch (error) {
        throw new Error(
          `Could not connect to Roblox Studio MCP for project "${project.name}": ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
    const toolNames = new Set(info.tools.map((tool) => tool.name))
    const missing = REQUIRED_STUDIO_TOOLS.filter((name) => !toolNames.has(name))
    if (missing.length > 0) {
      throw new Error(
        `Studio MCP is missing required cockpit tools: ${missing.join(', ')}.`
      )
    }
    return client
  }

  private async callStudioTool(
    client: StudioMcpClient,
    name: string,
    args: Record<string, unknown>,
    timeoutMs: number
  ): Promise<McpCallToolResult> {
    try {
      return await client.callTool(name, args, timeoutMs)
    } catch (error) {
      if (isStudioMcpTransportError(error)) {
        await this.resetMcp(client)
      }
      throw error
    }
  }

  private async detectStudioProcess(
    refresh = false,
    mcpStudioCount = 0
  ): Promise<boolean | null> {
    if (mcpStudioCount > 0) {
      return true
    }
    if (this.platform !== 'win32') {
      return null
    }
    const now = Date.now()
    if (
      !refresh &&
      this.studioProcessCache &&
      now - this.studioProcessCache.at < STUDIO_CACHE_TTL_MS
    ) {
      return this.studioProcessCache.value
    }
    const systemRoot = envValue(this.env, 'SystemRoot') ?? envValue(this.env, 'WINDIR') ?? 'C:\\Windows'
    const tasklist = path.join(systemRoot, 'System32', 'tasklist.exe')
    if (!isFile(tasklist)) {
      return null
    }
    const result = await captureCommand(
      tasklist,
      ['/FI', 'IMAGENAME eq RobloxStudioBeta.exe', '/FO', 'CSV', '/NH'],
      { timeoutMs: 4000, env: this.commandEnv() }
    )
    const value =
      result.error || result.code !== 0
        ? null
        : /RobloxStudioBeta\.exe/i.test(result.stdout)
    this.studioProcessCache = { value, at: Date.now() }
    return value
  }

  private resolveRojoLauncher(): {
    launcher: string | null
    missingOverride: string | null
  } {
    const override = envValue(this.env, 'PLACEWRIGHT_ROJO_PATH')?.trim()
    if (override) {
      const resolved = path.resolve(override)
      if (!isFile(resolved)) {
        return { launcher: null, missingOverride: resolved }
      }
      return { launcher: resolved, missingOverride: null }
    }
    const pathValue = envValue(this.env, 'PATH') ?? ''
    const delimiter = this.platform === 'win32' ? ';' : ':'
    const names =
      this.platform === 'win32'
        ? ['rojo.exe', 'rojo.cmd', 'rojo.bat', 'rojo']
        : ['rojo']
    for (const rawEntry of pathValue.split(delimiter)) {
      const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
      if (!entry) continue
      for (const name of names) {
        const candidate = path.join(entry, name)
        if (isFile(candidate)) {
          return { launcher: path.resolve(candidate), missingOverride: null }
        }
      }
    }
    const home =
      envValue(this.env, 'USERPROFILE') ??
      envValue(this.env, 'HOME') ??
      ''
    if (home) {
      for (const name of names) {
        const candidate = path.join(home, '.rokit', 'bin', name)
        if (isFile(candidate)) {
          return { launcher: path.resolve(candidate), missingOverride: null }
        }
      }
    }
    return { launcher: null, missingOverride: null }
  }

  private findRojoProjectFile(project: Project): {
    file: string | null
    message: string | null
  } {
    let entries: string[] = []
    try {
      entries = readdirSync(project.path)
    } catch {
      entries = []
    }
    const files = entries
      .filter((name) => name.endsWith('.project.json') && isFile(path.join(project.path, name)))
      .sort((left, right) => left.localeCompare(right))
    if (files.includes('default.project.json')) {
      return { file: 'default.project.json', message: null }
    }
    if (files.length === 1) {
      return { file: files[0], message: null }
    }
    if (files.length > 1) {
      return {
        file: null,
        message:
          'Multiple *.project.json files were found. Rename the project to serve to default.project.json so the cockpit knows which one to use.'
      }
    }
    return {
      file: null,
      message:
        'No Rojo project file (*.project.json) was found in this folder. Create a scaffolded project first (New project), or add default.project.json.'
    }
  }

  private async probeRojo(project: Project, refresh = false): Promise<RojoProbe> {
    if (!refresh) {
      const cached = this.rojoProbes.get(project.id)
      if (cached) return cached
    }

    const fileInfo = this.findRojoProjectFile(project)
    const { launcher, missingOverride } = this.resolveRojoLauncher()
    if (!fileInfo.file) {
      const probe: RojoProbe = {
        available: false,
        launcher,
        version: null,
        projectFile: null,
        message: fileInfo.message
      }
      this.rojoProbes.set(project.id, probe)
      return probe
    }
    if (missingOverride) {
      const probe: RojoProbe = {
        available: false,
        launcher: null,
        version: null,
        projectFile: fileInfo.file,
        message: `PLACEWRIGHT_ROJO_PATH points to a file that does not exist: ${missingOverride}`
      }
      this.rojoProbes.set(project.id, probe)
      return probe
    }
    if (!launcher) {
      const probe: RojoProbe = {
        available: false,
        launcher: null,
        version: null,
        projectFile: fileInfo.file,
        message:
          'Rojo was not found. Scaffold a project with rokit.toml pinned to Rojo, or install Rojo on PATH.'
      }
      this.rojoProbes.set(project.id, probe)
      return probe
    }

    const versionResult = await captureCommand(launcher, ['--version'], {
      cwd: project.path,
      env: this.commandEnv(),
      timeoutMs: 8000
    })
    if (versionResult.error || versionResult.code !== 0) {
      const detail = stripAnsi(
        versionResult.stderr || versionResult.stdout || versionResult.error?.message || ''
      )
        .trim()
        .slice(0, 400)
      const probe: RojoProbe = {
        available: false,
        launcher,
        version: null,
        projectFile: fileInfo.file,
        message: `Rojo was found at ${launcher} but could not run in this project${
          detail ? `: ${detail}` : ''
        }. Run "rokit install" in the project or verify rokit.toml pins Rojo.`
      }
      this.rojoProbes.set(project.id, probe)
      return probe
    }
    const version =
      stripAnsi(versionResult.stdout)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? null
    const probe: RojoProbe = {
      available: true,
      launcher,
      version,
      projectFile: fileInfo.file,
      message: null
    }
    this.rojoProbes.set(project.id, probe)
    return probe
  }

  private async buildRojoStatus(project: Project, refresh: boolean): Promise<RojoServerStatus> {
    const activeState = this.rojoStatus.state
    if (
      (activeState === 'running' || activeState === 'starting') &&
      this.rojoStatus.projectId &&
      this.rojoStatus.projectId !== project.id
    ) {
      return { ...this.rojoStatus, output: [...this.rojoStatus.output] }
    }
    if (
      this.rojoStatus.projectId === project.id &&
      (activeState === 'running' ||
        activeState === 'starting' ||
        activeState === 'error')
    ) {
      return { ...this.rojoStatus, output: [...this.rojoStatus.output] }
    }

    const probe = await this.probeRojo(project, refresh)
    if (!probe.available) {
      return emptyRojoStatus({
        state: 'unavailable',
        launcher: probe.launcher,
        version: probe.version,
        projectFile: probe.projectFile,
        message: probe.message
      })
    }
    return emptyRojoStatus({
      state: 'stopped',
      launcher: probe.launcher,
      version: probe.version,
      projectFile: probe.projectFile,
      message: null
    })
  }

  private attachRojoOutput(
    child: ReturnType<ProcessSupervisor['spawn']>,
    streamName: 'stdout' | 'stderr'
  ): void {
    const stream = streamName === 'stdout' ? child.stdout : child.stderr
    if (!stream) return
    stream.setEncoding('utf8')
    let buffer = ''
    stream.on('data', (chunk: string) => {
      buffer += chunk
      let newlineIndex
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const rawLine = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        this.pushRojoOutput(stripAnsi(rawLine).trimEnd())
      }
      if (buffer.length > MAX_ROJO_LINE_BUFFER_CHARS) {
        buffer = buffer.slice(-MAX_ROJO_LINE_BUFFER_CHARS)
      }
    })
    stream.on('end', () => {
      if (buffer.trim()) {
        this.pushRojoOutput(stripAnsi(buffer).trimEnd())
      }
      buffer = ''
    })
  }

  private pushRojoOutput(line: string): void {
    if (!line.trim()) return
    this.rojoStatus.output = [...this.rojoStatus.output, line].slice(
      -MAX_ROJO_OUTPUT_LINES
    )
    this.logger?.debug('Rojo output', { line })
  }

  private handleRojoProcessEnd(
    child: ReturnType<ProcessSupervisor['spawn']>,
    code: number | null,
    fallbackMessage: string
  ): void {
    if (this.rojoChild !== child) {
      return
    }
    this.rojoChild = null
    if (this.rojoStopping || this.rojoStatus.state === 'stopped') {
      return
    }
    const lastOutput = this.rojoStatus.output[this.rojoStatus.output.length - 1]
    const message = `${fallbackMessage}${
      code !== null ? ` (exit ${code})` : ''
    }${lastOutput ? ` — ${lastOutput}` : ''}`
    this.rojoStatus = {
      ...this.rojoStatus,
      state: 'error',
      port: null,
      url: null,
      pid: null,
      message
    }
    this.logger?.warn('Rojo server stopped unexpectedly', {
      projectId: this.rojoStatus.projectId,
      code,
      message
    })
  }
}

function findAvailablePort(start: number, attempts: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let current = start
    const tryPort = (): void => {
      if (current >= start + attempts) {
        reject(new Error('No available port found.'))
        return
      }
      const port = current
      current += 1
      const server = net.createServer()
      server.unref()
      server.once('error', () => {
        tryPort()
      })
      server.once('listening', () => {
        server.close(() => resolve(port))
      })
      server.listen(port, '127.0.0.1')
    }
    tryPort()
  })
}

function probeRojoHttp(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let request: http.ClientRequest | null = null
    const finish = (ready: boolean): void => {
      if (settled) return
      settled = true
      try {
        request?.destroy()
      } catch {
        // Ignore socket teardown failures.
      }
      resolve(ready)
    }
    try {
      request = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/api/rojo',
          timeout: timeoutMs,
          headers: { accept: 'application/json' }
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => {
            if (body.length < 4096) body += chunk
          })
          response.on('end', () => {
            const status = response.statusCode ?? 0
            if (status < 200 || status >= 300) {
              finish(false)
              return
            }
            const record = asRecord(parseJsonLoose(body))
            // Real Rojo returns MessagePack here; the fake/alternate servers return JSON.
            finish(
              Boolean(record && typeof record.version === 'string') ||
                /serverVersion/i.test(body)
            )
          })
          response.on('error', () => finish(false))
        }
      )
    } catch {
      finish(false)
      return
    }
    request.on('timeout', () => {
      request?.destroy()
      finish(false)
    })
    request.on('error', () => finish(false))
  })
}

async function waitForPort(
  port: number,
  child: ReturnType<ProcessSupervisor['spawn']>,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return false
    }
    if (await probeRojoHttp(port, 400)) {
      return true
    }
    await sleep(140)
  }
  return false
}

export const STUDIO_COCKPIT_REQUIRED_TOOLS = REQUIRED_STUDIO_TOOLS
