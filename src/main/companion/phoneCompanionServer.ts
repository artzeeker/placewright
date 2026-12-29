import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import type {
  ChatEvent,
  LanInterfaceOption,
  PhoneCompanionStatus
} from '@shared/contracts'
import { renderQrSvg } from '@shared/qrSvg'
import type { ChatService } from '../chat/chatService'
import { redactText, type Logger } from '../logging/logger'
import type { ProjectService } from '../projects/projectService'
import { buildCompanionHtml } from './companionWebUi'

const MAX_BODY_BYTES = 64 * 1024
const MAX_POSTS_PER_MINUTE = 30
const HEARTBEAT_MS = 15_000
const COOKIE_NAME = 'roblue_companion'

export function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false
  }
  if (parts[0] === 10) return true
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
  if (parts[0] === 192 && parts[1] === 168) return true
  return false
}

export function listLanInterfaces(): LanInterfaceOption[] {
  const result: LanInterfaceOption[] = []
  const nets = os.networkInterfaces()
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue
    for (const entry of addrs) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      if (isPrivateIpv4(entry.address)) {
        result.push({ name, address: entry.address, isPrivate: true })
      }
    }
  }
  if (result.length === 0) {
    result.push({ name: 'Loopback (local only)', address: '127.0.0.1', isPrivate: true })
  }
  return result
}

function tokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function parseCookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null
  for (const pair of header.split(';')) {
    const idx = pair.indexOf('=')
    if (idx < 0) continue
    if (pair.slice(0, idx).trim() === name) {
      return pair.slice(idx + 1).trim()
    }
  }
  return null
}

export interface PhoneCompanionServerDeps {
  chatService: Pick<
    ChatService,
    | 'listSessions'
    | 'getSession'
    | 'sendMessage'
    | 'respondPermission'
    | 'decideChanges'
  >
  projectService: Pick<ProjectService, 'list'>
  logger?: Logger
  listInterfacesFn?: () => LanInterfaceOption[]
}

export class PhoneCompanionServer {
  private server: http.Server | null = null
  private bindAddress: string | null = null
  private port: number | null = null
  private token: string | null = null
  private readonly sseClients = new Set<http.ServerResponse>()
  private heartbeatTimer: NodeJS.Timeout | null = null
  private readonly postTimestamps = new Map<string, number[]>()
  private readonly listInterfacesFn: () => LanInterfaceOption[]
  private warning: string | null = null

  constructor(private readonly deps: PhoneCompanionServerDeps) {
    this.listInterfacesFn = deps.listInterfacesFn ?? listLanInterfaces
  }

  private get pairingUrl(): string | null {
    if (!this.bindAddress || !this.port || !this.token) return null
    return `http://${this.bindAddress}:${this.port}/#token=${this.token}`
  }

  getStatus(): PhoneCompanionStatus {
    const interfaces = this.listInterfacesFn()
    const url =
      this.bindAddress && this.port
        ? `http://${this.bindAddress}:${this.port}`
        : null
    const pairingUrl = this.pairingUrl
    return {
      enabled: this.server !== null,
      listening: this.server !== null && this.port !== null,
      bindAddress: this.bindAddress,
      port: this.port,
      url,
      pairingUrl,
      qrSvg: pairingUrl ? renderQrSvg(pairingUrl) : null,
      connectedClients: this.sseClients.size,
      interfaces,
      warning: this.warning
    }
  }

  async enable(requestedAddress?: string): Promise<PhoneCompanionStatus> {
    if (this.server) {
      await this.stop()
    }
    const interfaces = this.listInterfacesFn()
    const allowed = new Set([...interfaces.map((i) => i.address), '127.0.0.1'])
    const chosen =
      requestedAddress && allowed.has(requestedAddress)
        ? requestedAddress
        : interfaces[0]?.address ?? '127.0.0.1'

    this.warning =
      chosen === '127.0.0.1'
        ? 'No private LAN Wi-Fi interface found; bound to 127.0.0.1 (local testing only).'
        : null

    this.token = randomBytes(32).toString('base64url')
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, chosen, () => resolve())
    })

    const addr = server.address() as AddressInfo | null
    if (!addr || typeof addr.port !== 'number') {
      server.close()
      this.token = null
      throw new Error('Could not bind LAN companion server.')
    }

    this.server = server
    this.bindAddress = chosen
    this.port = addr.port
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        try {
          client.write(': ping\n\n')
        } catch {
          this.sseClients.delete(client)
        }
      }
    }, HEARTBEAT_MS)
    this.heartbeatTimer.unref?.()

    this.deps.logger?.info('LAN Phone Companion enabled', {
      bindAddress: chosen,
      port: addr.port
    })
    return this.getStatus()
  }

  rotateToken(): PhoneCompanionStatus {
    if (!this.server) {
      return this.getStatus()
    }
    this.token = randomBytes(32).toString('base64url')
    this.closeAllSseClients()
    return this.getStatus()
  }

  async disable(): Promise<PhoneCompanionStatus> {
    await this.stop()
    return this.getStatus()
  }

  private closeAllSseClients(): void {
    for (const client of this.sseClients) {
      try {
        client.end()
        client.destroy()
      } catch {
        // Ignore teardown errors.
      }
    }
    this.sseClients.clear()
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.closeAllSseClients()
    const active = this.server
    this.server = null
    this.bindAddress = null
    this.port = null
    this.token = null
    this.warning = null
    this.postTimestamps.clear()
    if (!active) return
    await new Promise<void>((resolve) => {
      active.close(() => resolve())
    })
  }

  pushChatEvent(event: ChatEvent): void {
    if (this.sseClients.size === 0) return
    const payload = redactText(JSON.stringify(event))
    for (const client of this.sseClients) {
      try {
        client.write(`data: ${payload}\n\n`)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  private setSecurityHeaders(res: http.ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"
    )
  }

  private extractPresentedToken(req: http.IncomingMessage): string | null {
    const auth = req.headers.authorization
    if (typeof auth === 'string') {
      const m = /^Bearer\s+(.+)$/i.exec(auth.trim())
      if (m) return m[1].trim()
    }
    return parseCookieValue(req.headers.cookie, COOKIE_NAME)
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    if (!this.token) return false
    const presented = this.extractPresentedToken(req)
    if (!presented) return false
    return tokenEquals(presented, this.token)
  }

  private isRateLimited(req: http.IncomingMessage): boolean {
    const ip = req.socket.remoteAddress ?? 'unknown'
    const now = Date.now()
    const recent = (this.postTimestamps.get(ip) ?? []).filter((ts) => now - ts < 60_000)
    if (recent.length >= MAX_POSTS_PER_MINUTE) return true
    recent.push(now)
    this.postTimestamps.set(ip, recent)
    return false
  }

  private async readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    let raw = ''
    for await (const chunk of req) {
      raw += String(chunk)
      if (raw.length > MAX_BODY_BYTES) {
        throw new Error('Request body too large.')
      }
    }
    if (!raw.trim()) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object body.')
    }
    return parsed as Record<string, unknown>
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    this.setSecurityHeaders(res)
    const method = req.method ?? 'GET'
    const urlPath = (req.url ?? '/').split('?')[0]

    const sendJson = (status: number, body: unknown): void => {
      const data = JSON.stringify(body)
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      })
      res.end(data)
    }

    if (method === 'GET' && urlPath === '/') {
      const html = buildCompanionHtml()
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html)
      })
      res.end(html)
      return
    }

    // Strict Origin check on POSTs (CSRF defense).
    if (method === 'POST') {
      const origin = req.headers.origin
      const expectedOrigin = `http://${this.bindAddress}:${this.port}`
      if (typeof origin === 'string' && origin.trim() !== '' && origin !== expectedOrigin) {
        sendJson(403, { error: 'Forbidden cross-origin request.' })
        return
      }
      if (this.isRateLimited(req)) {
        sendJson(429, { error: 'Too many requests.' })
        return
      }
    }

    if (!this.isAuthorized(req)) {
      sendJson(401, { error: 'Unauthorized: invalid or rotated pairing token.' })
      return
    }

    if (method === 'POST' && urlPath === '/api/auth') {
      res.setHeader(
        'Set-Cookie',
        `${COOKIE_NAME}=${this.token}; HttpOnly; SameSite=Strict; Path=/`
      )
      sendJson(200, { ok: true })
      return
    }

    if (method === 'GET' && urlPath === '/api/state') {
      const projects = this.deps.projectService.list().map((p) => ({
        id: p.id,
        name: p.name
      }))
      const sessions = this.deps.chatService.listSessions().map((s) => ({
        id: s.id,
        projectId: s.projectId,
        title: s.title,
        state: s.state,
        updatedAt: s.updatedAt
      }))
      sendJson(200, { projects, sessions })
      return
    }

    if (method === 'GET' && urlPath === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache, no-store'
      })
      res.write(': connected\n\n')
      this.sseClients.add(res)
      req.once('close', () => {
        this.sseClients.delete(res)
      })
      return
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(urlPath)
    if (method === 'GET' && sessionMatch) {
      try {
        const sessionId = decodeURIComponent(sessionMatch[1])
        const detail = this.deps.chatService.getSession(sessionId)
        sendJson(200, detail)
      } catch (error) {
        sendJson(404, { error: error instanceof Error ? error.message : 'Session not found.' })
      }
      return
    }

    const msgMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(urlPath)
    if (method === 'POST' && msgMatch) {
      try {
        const sessionId = decodeURIComponent(msgMatch[1])
        const body = await this.readJsonBody(req)
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text || text.length > 8_000) {
          sendJson(400, { error: 'Message text must be 1..8000 characters.' })
          return
        }
        await this.deps.chatService.sendMessage(sessionId, text)
        sendJson(200, { ok: true })
      } catch (error) {
        sendJson(400, { error: error instanceof Error ? error.message : 'Send failed.' })
      }
      return
    }

    const permMatch = /^\/api\/permissions\/([^/]+)$/.exec(urlPath)
    if (method === 'POST' && permMatch) {
      try {
        const permissionId = decodeURIComponent(permMatch[1])
        const body = await this.readJsonBody(req)
        const optionId =
          body.optionId === null || typeof body.optionId === 'string'
            ? body.optionId
            : null
        this.deps.chatService.respondPermission(permissionId, optionId)
        sendJson(200, { ok: true })
      } catch (error) {
        sendJson(400, { error: error instanceof Error ? error.message : 'Permission failed.' })
      }
      return
    }

    const decideMatch = /^\/api\/sessions\/([^/]+)\/turns\/([^/]+)\/decide$/.exec(urlPath)
    if (method === 'POST' && decideMatch) {
      try {
        const sessionId = decodeURIComponent(decideMatch[1])
        const turnId = decodeURIComponent(decideMatch[2])
        const body = await this.readJsonBody(req)
        const action = body.action
        if (action !== 'accept' && action !== 'revert') {
          sendJson(400, { error: 'action must be accept or revert.' })
          return
        }
        const paths = Array.isArray(body.paths)
          ? body.paths.filter((p): p is string => typeof p === 'string')
          : null
        await this.deps.chatService.decideChanges(sessionId, turnId, action, paths)
        sendJson(200, { ok: true })
      } catch (error) {
        sendJson(400, { error: error instanceof Error ? error.message : 'Decision failed.' })
      }
      return
    }

    sendJson(404, { error: 'Not found.' })
  }
}
