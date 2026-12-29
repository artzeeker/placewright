import http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PhoneCompanionServer,
  isPrivateIpv4
} from '../../src/main/companion/phoneCompanionServer'

describe('PhoneCompanionServer', () => {
  let server: PhoneCompanionServer | null = null

  afterEach(async () => {
    if (server) {
      await server.stop()
      server = null
    }
  })

  it('identifies RFC1918 private IPv4 addresses correctly', () => {
    expect(isPrivateIpv4('192.168.1.10')).toBe(true)
    expect(isPrivateIpv4('10.0.0.5')).toBe(true)
    expect(isPrivateIpv4('172.16.4.2')).toBe(true)
    expect(isPrivateIpv4('172.32.0.1')).toBe(false)
    expect(isPrivateIpv4('8.8.8.8')).toBe(false)
  })

  it('starts disabled, enforces auth/CSRF/route allowlist, streams SSE, and terminates on rotate', async () => {
    const sendMessage = vi.fn(async () => undefined)
    const respondPermission = vi.fn()
    const decideChanges = vi.fn(async () => ({
      id: 'cp1',
      sessionId: 's1',
      seq: 1,
      kind: 'changes' as const,
      turnId: 't1',
      snapshotDir: null,
      files: [],
      createdAt: '',
      updatedAt: ''
    }))

    server = new PhoneCompanionServer({
      listInterfacesFn: () => [{ name: 'Loopback', address: '127.0.0.1', isPrivate: true }],
      projectService: {
        list: () => [
          {
            id: 'p1',
            name: 'Obby',
            path: '/tmp/obby',
            exists: true,
            createdAt: '',
            lastOpenedAt: '',
            isGitRepo: false
          }
        ]
      },
      chatService: {
        listSessions: () => [],
        getSession: () => ({
          id: 's1',
          projectId: 'p1',
          title: 'Chat',
          agentId: 'deepseek-harness',
          createdAt: '',
          updatedAt: '',
          state: 'ready',
          error: null,
          pinned: false,
          permissionMode: 'ask',
          modelId: null,
          effort: null,
          usage: null,
          configOptions: [],
          parts: []
        }),
        sendMessage,
        respondPermission,
        decideChanges
      }
    })

    // Disabled by default.
    expect(server.getStatus().listening).toBe(false)

    const status = await server.enable('127.0.0.1')
    expect(status.listening).toBe(true)
    expect(status.qrSvg).toContain('<svg')
    const baseUrl = status.url!
    const token = new URLSearchParams(status.pairingUrl!.split('#')[1]).get('token')!

    // Root HTML works without token and includes security headers + CSP.
    const rootRes = await fetch(`${baseUrl}/`)
    expect(rootRes.status).toBe(200)
    expect(rootRes.headers.get('x-frame-options')).toBe('DENY')
    expect(rootRes.headers.get('content-security-policy')).toContain("default-src 'self'")

    // Unauthorized access blocked.
    expect((await fetch(`${baseUrl}/api/state`)).status).toBe(401)
    expect((await fetch(`${baseUrl}/api/settings`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404)

    // Authorized state & cookie exchange.
    const authRes = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    })
    expect(authRes.status).toBe(200)
    expect(authRes.headers.get('set-cookie')).toContain('HttpOnly')

    const stateRes = await fetch(`${baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    expect(stateRes.status).toBe(200)
    expect(((await stateRes.json()) as { projects: Array<{ name: string }> }).projects[0].name).toBe('Obby')

    // Cross-origin POST rejected.
    const csrfRes = await fetch(`${baseUrl}/api/sessions/s1/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ text: 'hello' })
    })
    expect(csrfRes.status).toBe(403)

    // Valid POSTs forward to ChatService.
    const msgRes = await fetch(`${baseUrl}/api/sessions/s1/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Check coins' })
    })
    expect(msgRes.status).toBe(200)
    expect(sendMessage).toHaveBeenCalledWith('s1', 'Check coins')

    // Connect SSE, verify live push, then rotate token and confirm disconnect + 401.
    const parsedUrl = new URL(`${baseUrl}/api/events`)
    const sseClosed = new Promise<void>((resolve) => {
      const req = http.request(
        {
          hostname: parsedUrl.hostname,
          port: Number(parsedUrl.port),
          path: parsedUrl.pathname,
          headers: { Authorization: `Bearer ${token}` }
        },
        (res) => {
          let received = ''
          res.on('data', (chunk) => {
            received += String(chunk)
            if (received.includes(': connected')) {
              server?.pushChatEvent({ type: 'session_removed', sessionId: 's-live' })
            }
            if (received.includes('s-live')) {
              server?.rotateToken()
            }
          })
          res.on('close', () => resolve())
          res.on('end', () => resolve())
        }
      )
      req.end()
    })
    await sseClosed

    expect((await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401)
  })
})
