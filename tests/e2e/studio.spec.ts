import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'

interface Fixture {
  tempRoot: string
  userDataDir: string
  projectDir: string
  projectName: string
  stateFile: string
  fakeMcp: string
  fakeRojo: string
}

function createCommandWrapper(root: string, name: string, fixtureFile: string): string {
  const script = path.resolve(process.cwd(), 'tests', 'fixtures', fixtureFile)
  if (process.platform === 'win32') {
    const launcher = path.join(root, `${name}.cmd`)
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
    return launcher
  }
  const launcher = path.join(root, name)
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(launcher, 0o755)
  return launcher
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-studio-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectName = 'Studio Demo'
  const projectDir = path.join(tempRoot, projectName)
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(
    path.join(projectDir, 'default.project.json'),
    '{"name":"Studio Demo","tree":{"$className":"DataModel"}}\n'
  )
  writeFileSync(
    path.join(projectDir, 'rokit.toml'),
    '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n'
  )
  const stateFile = path.join(tempRoot, 'studio-state.json')
  writeFileSync(stateFile, JSON.stringify({ studioOpen: false }), 'utf8')
  const fakeMcp = createCommandWrapper(tempRoot, 'fake-studio-mcp', 'fake-studio-mcp.mjs')
  const fakeRojo = createCommandWrapper(tempRoot, 'fake-rojo', 'fake-rojo.mjs')
  const robloxDir = path.join(tempRoot, 'Roblox')
  mkdirSync(path.join(robloxDir, 'Plugins'), { recursive: true })
  writeFileSync(path.join(robloxDir, 'Plugins', 'Rojo.rbxm'), 'plugin')
  return { tempRoot, userDataDir, projectDir, projectName, stateFile, fakeMcp, fakeRojo }
}

function writeState(stateFile: string, state: Record<string, unknown>): void {
  writeFileSync(stateFile, JSON.stringify(state), 'utf8')
}

function readState(stateFile: string): Record<string, unknown> {
  return JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>
}

async function launchApp(
  fixture: Fixture
): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.ROBLUE_USER_DATA = fixture.userDataDir
  env.ROBLUE_ALLOW_MULTIPLE_INSTANCES = '1'
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'
  env.ROBLUE_STUDIO_MCP_PATH = fixture.fakeMcp
  env.ROBLUE_ROJO_PATH = fixture.fakeRojo
  env.ROBLUE_ROBLOX_DIR = path.join(fixture.tempRoot, 'Roblox')
  env.FAKE_STUDIO_STATE_FILE = fixture.stateFile

  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function addProject(
  app: ElectronApplication,
  page: Page,
  fixture: Fixture
): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible({
    timeout: 20_000
  })
  await app.evaluate(
    ({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder]
      })) as typeof dialog.showOpenDialog
    },
    fixture.projectDir
  )
  await page.getByRole('button', { name: 'Add project' }).click()
  await expect(page.getByTestId('workspace-view')).toBeVisible()
}

test('operates the Studio cockpit: Rojo lifecycle, closed/open states, playtest, console, and screenshots', async () => {
  test.setTimeout(120_000)
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture))
    await addProject(app, page, fixture)
    await expect(page.getByTestId('tab-studio')).toHaveCount(0)
    await page.getByTestId('statusbar-studio').click()
    await expect(page.getByTestId('studio-dialog')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Studio', exact: true })).toBeVisible()
    await page.getByTestId('studio-dialog-close').click()
    await expect(page.getByTestId('studio-dialog')).toHaveCount(0)
    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await page.getByTestId('project-switcher').click()
    await page.getByTestId('menu-open-studio').click()
    await expect(page.getByTestId('studio-dialog')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Studio', exact: true })).toBeVisible()
    await expect(page.getByTestId('studio-rojo-card')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('studio-connection-card')).toBeVisible()

    // Top bar promotes Rojo and Open Studio and omits manual Playtest/Capture controls.
    await expect(page.getByTestId('topbar-rojo')).toBeVisible()
    await expect(page.getByTestId('topbar-open-studio')).toBeVisible()
    await expect(page.getByTestId('topbar-playtest')).toHaveCount(0)
    await expect(page.getByTestId('topbar-capture')).toHaveCount(0)
    await expect(page.getByTestId('studio-open-promo-btn')).toBeVisible()
    await expect(page.getByTestId('studio-open-thumbnail-btn')).toBeVisible()

    // Studio is closed at first: accurate state, no manual play/capture UI.
    await expect(page.getByTestId('studio-state-message')).toContainText(
      /Studio is closed|No active Roblox Studio/i,
      { timeout: 20_000 }
    )
    await expect(page.getByTestId('studio-instance')).toHaveCount(0)
    await expect(page.getByTestId('start-play')).toHaveCount(0)
    await expect(page.getByTestId('stop-play')).toHaveCount(0)
    await expect(page.getByTestId('capture-screenshot')).toHaveCount(0)
    await expect(page.getByTestId('studio-screenshot-card')).toHaveCount(0)
    await expect(page.getByTestId('refresh-console')).toBeDisabled()
    await expect(page.getByTestId('studio-rojo-card')).toContainText('Stopped')

    // Rojo start -> reachable HTTP server -> stop.
    await page.getByTestId('rojo-start').click()
    await expect(page.getByTestId('rojo-stop')).toBeEnabled({ timeout: 25_000 })
    await expect(page.getByTestId('studio-rojo-card')).toContainText('Running')
    await expect(page.getByTestId('studio-rojo-output')).toContainText(
      'Rojo server listening',
      { timeout: 15_000 }
    )
    const rojoText = await page.getByTestId('studio-rojo-card').innerText()
    const urlMatch = /http:\/\/127\.0\.0\.1:(\d+)/.exec(rojoText)
    expect(urlMatch).not.toBeNull()
    const rojoResponse = await fetch(`http://127.0.0.1:${urlMatch![1]}`)
    expect(await rojoResponse.json()).toMatchObject({ version: '7.7.1' })

    await page.getByTestId('rojo-stop').click()
    await expect(page.getByTestId('rojo-start')).toBeEnabled({ timeout: 25_000 })
    await expect(page.getByTestId('studio-rojo-card')).toContainText('Stopped')
    await expect(page.getByTestId('rojo-stop')).toBeDisabled()

    // Open Studio in the fixture and refresh: the cockpit becomes ready.
    writeState(fixture.stateFile, {
      studioOpen: true,
      playing: false,
      consoleText: '[Server] Booted from fixture\n'
    })
    await page.getByTestId('studio-refresh').click()
    const instance = page.getByTestId('studio-instance')
    await expect(instance).toBeVisible({ timeout: 20_000 })
    await expect(instance).toContainText('Neon Runners - Place1')
    await expect(page.getByTestId('studio-state-message')).toContainText(
      'active Studio instance is ready'
    )
    await expect(instance).toContainText('Editing')
    await expect(page.getByTestId('studio-console')).toContainText(
      'Booted from fixture',
      { timeout: 15_000 }
    )

    // External play state in Studio is reflected accurately in the cockpit.
    writeState(fixture.stateFile, {
      studioOpen: true,
      playing: true,
      consoleText: '[Server] Booted from fixture\n[Server] Playtest started\n'
    })
    await page.getByTestId('studio-refresh').click()
    await expect(instance).toContainText('Playing', { timeout: 15_000 })
    await expect(instance).toContainText('Mode: Play')

    // Console stream picks up new lines from the fixture.
    await expect(page.getByTestId('studio-console')).toContainText(
      'Playtest started',
      { timeout: 15_000 }
    )
    await page.getByTestId('refresh-console').click()
    await expect(page.getByTestId('studio-console')).toContainText('Playtest started')

    // Clear hides prior output, stays cleared across the next poll, and only
    // shows output appended after the clear.
    const consoleCard = page.getByTestId('studio-console-card')
    const clearConsole = consoleCard.getByRole('button', { name: 'Clear', exact: true })
    await expect(clearConsole).toBeEnabled()
    await clearConsole.click()
    await expect(clearConsole).toBeDisabled()
    await expect(page.getByTestId('studio-console')).toContainText('No console output yet')
    await expect(page.getByTestId('studio-console')).not.toContainText('Booted from fixture')
    await page.waitForTimeout(2_200)
    await expect(page.getByTestId('studio-console')).toContainText('No console output yet')
    await expect(page.getByTestId('studio-console')).not.toContainText('Playtest started')

    const postClearState = readState(fixture.stateFile)
    writeState(fixture.stateFile, {
      ...postClearState,
      consoleText: `${String(postClearState.consoleText ?? '')}[Server] After clear\n`
    })
    await expect(page.getByTestId('studio-console')).toContainText('After clear', {
      timeout: 15_000
    })
    await expect(page.getByTestId('studio-console')).not.toContainText('Booted from fixture')
    await expect(page.getByTestId('studio-console')).not.toContainText('Playtest started')

    // Returning to edit mode in Studio is reflected accurately.
    writeState(fixture.stateFile, {
      ...readState(fixture.stateFile),
      playing: false
    })
    await page.getByTestId('studio-refresh').click()
    await expect(instance).toContainText('Editing', { timeout: 15_000 })

    // Close Studio: return to accurate closed state and disable console refresh.
    writeState(fixture.stateFile, { studioOpen: false })
    await page.getByTestId('studio-refresh').click()
    await expect(page.getByTestId('studio-state-message')).toContainText(
      /Studio is closed|No active Roblox Studio/i,
      { timeout: 20_000 }
    )
    await expect(page.getByTestId('studio-instance')).toHaveCount(0)
    await expect(page.getByTestId('refresh-console')).toBeDisabled()
    await expect(page.getByTestId('studio-console')).toContainText('Console is unavailable')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
