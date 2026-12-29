import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'

async function launchApp(
  userDataDir: string
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      ROBLUE_USER_DATA: userDataDir,
      ROBLUE_ALLOW_MULTIPLE_INSTANCES: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('registers a project, persists it after relaunch, and exposes agent settings', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectDir = path.join(tempRoot, 'My Game')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  const canonicalProjectDir = realpathSync.native(projectDir)

  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(userDataDir))

    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
    await expect(page.getByText('No projects yet')).toBeVisible()

    // Confirm Noto Sans Thai is configured on body font stack.
    const bodyFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily)
    expect(bodyFont.toLowerCase()).toContain('noto sans thai')

    await app.evaluate(
      ({ dialog }, folder) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [folder]
        })) as typeof dialog.showOpenDialog
      },
      projectDir
    )

    await page.getByRole('button', { name: 'Add project' }).click()

    // Adding a project opens it immediately in the unified 3-pane Workspace.
    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await expect(page.getByTestId('project-switcher')).toContainText('My Game')
    await expect(page.getByTestId('chat-sessions-pane')).toBeVisible()
    await expect(page.getByTestId('center-tab-chat')).toBeVisible()
    await expect(page.getByTestId('center-tab-chat')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('center-tab-editor')).toBeVisible()
    await expect(page.getByTestId('center-tab-diff')).toBeVisible()
    await expect(page.getByTestId('right-tab-explorer')).toBeVisible()
    await expect(page.getByTestId('right-tab-git')).toBeVisible()

    // Return to Starter via the unobtrusive top-left project switcher.
    await page.getByTestId('project-switcher').click()
    await page.getByTestId('switch-to-starter').click()
    await expect(page.getByTestId('starter-view')).toBeVisible()

    const card = page.getByTestId('project-card').filter({ hasText: 'My Game' })
    await expect(card).toBeVisible()
    await expect(card.getByText('Git', { exact: true })).toBeVisible()
    await expect(card.getByText('Last opened')).toBeVisible()
    await expect(card.getByText(canonicalProjectDir, { exact: true })).toBeVisible()

    // Re-enter the project directly by clicking the card (no Open button).
    await expect(card.getByRole('button', { name: 'Open' })).toHaveCount(0)
    await card.click()
    await expect(page.getByTestId('workspace-view')).toBeVisible()

    // Unified Settings opens from the subtle gear icon with tabbed sections.
    await page.getByTestId('topbar-settings').click()
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expect(page.getByTestId('settings-tab-general')).toBeVisible()
    await page.getByTestId('settings-tab-agents').click()
    await expect(page.getByRole('heading', { name: 'DeepSeek Harness' })).toBeVisible()
    await expect(page.getByLabel('Custom launcher path (optional)')).toBeVisible()

    const agentCard = page.getByTestId('active-agent-details')
    const isReady = (await agentCard.locator('.pill--success').count()) > 0

    if (isReady) {
      await page.getByRole('button', { name: 'Test ACP connection' }).click()
      const probeResult = page.getByTestId('probe-result')
      await expect(probeResult).toBeVisible({ timeout: 30_000 })
      await expect(probeResult).toContainText('Connected')
      await expect(probeResult).toContainText('ACP v1')
      await expect(probeResult).toContainText('Created')
    } else {
      test.info().annotations.push({
        type: 'note',
        description: 'DeepSeek Harness was not detected in this environment; skipped live ACP probe.'
      })
    }

    await page.getByTestId('settings-tab-updates').click()
    const updatesCard = page.getByTestId('updates-card')
    await expect(updatesCard).toBeVisible()
    await expect(updatesCard).toContainText('Unavailable')
    await expect(updatesCard).toContainText(
      'Automatic updates are only available in installed Roblue builds.'
    )
    const autoCheckToggle = page.getByLabel('Automatically check for updates')
    await expect(autoCheckToggle).toBeChecked()
    await autoCheckToggle.click({ force: true })
    await expect(autoCheckToggle).not.toBeChecked()
    await autoCheckToggle.click({ force: true })
    await expect(autoCheckToggle).toBeChecked()

    await app.close()
    ;({ app, page } = await launchApp(userDataDir))

    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
    const persistedCard = page.getByTestId('project-card').filter({ hasText: 'My Game' })
    await expect(persistedCard).toBeVisible()
    await expect(persistedCard.getByText('Git', { exact: true })).toBeVisible()
    await expect(persistedCard.getByText('Last opened')).toBeVisible()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('rejects unapproved folder registration, enforces CSP, and blocks external navigation', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-security-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  let requestCount = 0
  const server = createServer((req, res) => {
    requestCount += 1
    if (req.url?.startsWith('/probe.js')) {
      res.writeHead(200, { 'Content-Type': 'application/javascript' })
      res.end('window.__cspProbe = true')
      return
    }
    res.writeHead(200, { 'Content-Type': 'image/png' })
    res.end(png)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}`

  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(userDataDir))
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()

    const registration = await page.evaluate(async () => {
      const api = (
        globalThis as unknown as {
          roblue: {
            projects: {
              register: (folderPath: string) => Promise<unknown>
              list: () => Promise<unknown>
            }
          }
        }
      ).roblue
      const result = await api.projects.register('C:\\Windows')
      const list = await api.projects.list()
      return { result, list }
    })
    expect(registration.result).toMatchObject({ ok: false })
    expect(registration.result).toMatchObject({
      error: expect.stringContaining('Folder must be selected using the native folder picker')
    })
    expect(registration.list).toMatchObject({ ok: true, value: [] })
    await expect(page.getByText('No projects yet')).toBeVisible()

    const csp = await page.evaluate(async (serverUrl) => {
      interface ViolationEvent {
        effectiveDirective: string
        violatedDirective: string
        blockedURI: string
        originalPolicy: string
      }
      interface ProbeElement {
        onload: (() => void) | null
        onerror: (() => void) | null
        src: string
      }
      type ImageElement = ProbeElement
      type ScriptElement = ProbeElement
      const dom = globalThis as unknown as {
        document: {
          addEventListener: (type: string, listener: (event: unknown) => void) => void
          removeEventListener: (type: string, listener: (event: unknown) => void) => void
          createElement: (tag: string) => unknown
          body: { appendChild: (node: unknown) => void }
          head: { appendChild: (node: unknown) => void }
          querySelector: (
            selector: string
          ) => { getAttribute: (name: string) => string | null } | null
        }
        __cspProbe?: boolean
      }
      const violations: Array<{
        effectiveDirective: string
        violatedDirective: string
        blockedURI: string
        originalPolicy: string
      }> = []
      const onViolation = (event: unknown): void => {
        const violation = event as ViolationEvent
        violations.push({
          effectiveDirective: violation.effectiveDirective,
          violatedDirective: violation.violatedDirective,
          blockedURI: violation.blockedURI,
          originalPolicy: violation.originalPolicy
        })
      }
      dom.document.addEventListener('securitypolicyviolation', onViolation)

      const imageOutcome = await new Promise<'loaded' | 'blocked' | 'timeout'>((resolve) => {
        const image = dom.document.createElement('img') as ImageElement
        const timer = setTimeout(() => resolve('timeout'), 4_000)
        image.onload = () => {
          clearTimeout(timer)
          resolve('loaded')
        }
        image.onerror = () => {
          clearTimeout(timer)
          resolve('blocked')
        }
        image.src = `${serverUrl}/pixel.png`
        dom.document.body.appendChild(image)
      })

      const scriptOutcome = await new Promise<'loaded' | 'blocked' | 'timeout'>((resolve) => {
        const script = dom.document.createElement('script') as ScriptElement
        const timer = setTimeout(() => resolve('timeout'), 4_000)
        script.onload = () => {
          clearTimeout(timer)
          resolve('loaded')
        }
        script.onerror = () => {
          clearTimeout(timer)
          resolve('blocked')
        }
        script.src = `${serverUrl}/probe.js`
        dom.document.head.appendChild(script)
      })

      await new Promise((resolve) => setTimeout(resolve, 100))
      dom.document.removeEventListener('securitypolicyviolation', onViolation)
      const meta =
        dom.document
          .querySelector('meta[http-equiv="Content-Security-Policy"]')
          ?.getAttribute('content') ?? null
      return {
        imageOutcome,
        scriptOutcome,
        violations,
        meta,
        scriptRan: Boolean(dom.__cspProbe)
      }
    }, baseUrl)

    expect(csp.imageOutcome).toBe('blocked')
    expect(csp.scriptOutcome).toBe('blocked')
    expect(csp.scriptRan).toBe(false)
    expect(csp.violations.some((item) => item.effectiveDirective.startsWith('img-src'))).toBe(
      true
    )
    expect(
      csp.violations.some((item) => item.effectiveDirective.startsWith('script-src'))
    ).toBe(true)
    const policy = csp.meta ?? csp.violations[0]?.originalPolicy ?? ''
    expect(policy).toContain("default-src 'self'")
    expect(policy).toContain("img-src 'self' data:")
    expect(policy).toContain("script-src 'self'")
    expect(requestCount).toBe(0)

    const initialUrl = page.url()
    await page
      .evaluate(() => {
        const dom = globalThis as unknown as { location: { href: string } }
        dom.location.href = 'https://example.com/'
      })
      .catch(() => undefined)
    await page.waitForTimeout(750)
    expect(page.url()).toBe(initialUrl)
    const stillOnProjects = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (!window) {
        return null
      }
      return (await window.webContents.executeJavaScript(
        'JSON.stringify({ url: location.href, heading: document.querySelector("h1")?.textContent ?? null })'
      )) as string
    })
    expect(JSON.parse(stillOnProjects ?? '{}')).toEqual({
      url: initialUrl,
      heading: 'Projects'
    })
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
