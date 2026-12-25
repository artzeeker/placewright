import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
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
  homeDir: string
  localAppData: string
  defaultProjectsDir: string
  managedToolsDir: string
  robloxDir: string
  bareProjectDir: string
  agentLauncher: string
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-onboarding-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const homeDir = path.join(tempRoot, 'home')
  const localAppData = path.join(tempRoot, 'localappdata')
  const defaultProjectsDir = path.join(tempRoot, 'Placewright Projects')
  const managedToolsDir = path.join(tempRoot, 'managed-tools')
  const robloxDir = path.join(tempRoot, 'Roblox')
  const bareProjectDir = path.join(tempRoot, 'Existing Bare Game')

  mkdirSync(homeDir, { recursive: true })
  mkdirSync(localAppData, { recursive: true })
  mkdirSync(defaultProjectsDir, { recursive: true })
  mkdirSync(managedToolsDir, { recursive: true })
  mkdirSync(robloxDir, { recursive: true })
  mkdirSync(bareProjectDir, { recursive: true })
  writeFileSync(path.join(bareProjectDir, 'notes.txt'), 'keep me intact\n')

  const mockScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
  let agentLauncher: string
  if (process.platform === 'win32') {
    agentLauncher = path.join(tempRoot, 'mock-dsh.cmd')
    writeFileSync(agentLauncher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
  } else {
    agentLauncher = path.join(tempRoot, 'mock-dsh.sh')
    writeFileSync(agentLauncher, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`)
    chmodSync(agentLauncher, 0o755)
  }

  return {
    tempRoot,
    userDataDir,
    homeDir,
    localAppData,
    defaultProjectsDir,
    managedToolsDir,
    robloxDir,
    bareProjectDir,
    agentLauncher
  }
}

async function launchApp(
  fixture: Fixture
): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  env.PLACEWRIGHT_SKIP_ONBOARDING = '0'
  env.PLACEWRIGHT_USER_DATA = fixture.userDataDir
  env.PLACEWRIGHT_DEFAULT_PROJECTS_DIR = fixture.defaultProjectsDir
  env.PLACEWRIGHT_MANAGED_TOOLS_DIR = fixture.managedToolsDir
  env.PLACEWRIGHT_ROBLOX_DIR = fixture.robloxDir
  env.PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES = '1'
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'
  env.HOME = fixture.homeDir
  env.USERPROFILE = fixture.homeDir
  env.LOCALAPPDATA = fixture.localAppData
  env.ROKIT_HOME = path.join(fixture.homeDir, '.rokit')

  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('runs first-launch setup pipeline, creates project, hands off to AI Chat, fast-paths on relaunch, and auto-inits bare folders', async () => {
  test.setTimeout(120_000)
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture))

    // First launch automatically displays the Setup Pipeline.
    const pipeline = page.getByTestId('setup-pipeline')
    await expect(pipeline).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('heading', { name: /Check this PC/i })).toBeVisible()

    // Switch to Custom mode and walk through steps.
    await page.getByTestId('setup-custom-start').click()
    await expect(page.getByRole('heading', { name: 'Core CLI tools' })).toBeVisible()
    await page.getByTestId('setup-next-step').click()

    await expect(page.getByRole('heading', { name: /Roblox toolchain/i })).toBeVisible()
    await page.getByTestId('setup-next-step').click()

    // Soft gate lets user skip Studio & Plugin.
    await expect(
      page.getByRole('heading', { level: 2, name: 'Roblox Studio & Rojo plugin' })
    ).toBeVisible()
    await page.getByTestId('setup-next-step').click()

    // Configure mock ACP agent and run live handshake test.
    await expect(page.getByRole('heading', { level: 2, name: /AI agent/i })).toBeVisible()
    await page.getByLabel(/Custom launcher path/i).fill(fixture.agentLauncher)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const probeButton = page.getByTestId('setup-probe-agent')
    await expect(probeButton).toBeEnabled({ timeout: 15_000 })
    await probeButton.click()
    await expect(page.getByTestId('setup-probe-result')).toContainText('Connected', {
      timeout: 20_000
    })
    await page.getByTestId('setup-next-step').click()

    // Create a new project inside the auto-approved default projects folder.
    await expect(page.getByRole('heading', { name: /Create or open/i })).toBeVisible()
    await page.getByTestId('setup-project-name').fill('Starter Obby')
    await page.getByTestId('setup-project-create').click()

    await expect(page.getByTestId('setup-project-ready')).toContainText('Starter Obby', {
      timeout: 20_000
    })
    const createdDir = path.join(fixture.defaultProjectsDir, 'Starter Obby')
    expect(existsSync(path.join(createdDir, 'rokit.toml'))).toBe(true)
    expect(existsSync(path.join(createdDir, 'default.project.json'))).toBe(true)
    expect(existsSync(path.join(createdDir, 'AGENTS.md'))).toBe(true)
    expect(existsSync(path.join(createdDir, '.rbxsetup.json'))).toBe(true)

    // Hand off directly into AI Chat with a session ready to type.
    await page.getByTestId('setup-finish-chat').click()
    await expect(pipeline).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
    const composer = page.getByLabel('Message DeepSeek Harness')
    await expect(composer).toBeEnabled({ timeout: 20_000 })

    // Relaunch fast-paths straight into workspace without Setup Pipeline.
    await app.close()
    ;({ app, page } = await launchApp(fixture))
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
    await expect(page.getByTestId('setup-pipeline')).toHaveCount(0)

    // Re-open Setup Wizard from Settings and test non-destructive auto-init on a bare folder.
    await page.getByRole('button', { name: 'Agent & Settings' }).click()
    await page.getByTestId('settings-open-setup-wizard').click()
    await expect(page.getByTestId('setup-pipeline')).toBeVisible()
    await page.getByTestId('setup-rail-project').click()
    await page.getByTestId('setup-project-tab-open').click()

    await app.evaluate(
      ({ dialog }, folder) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [folder]
        })) as typeof dialog.showOpenDialog
      },
      fixture.bareProjectDir
    )
    await page.getByTestId('setup-project-open-existing').click()
    await expect(page.getByTestId('setup-project-init')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('setup-project-init-run').click()
    await expect(page.getByTestId('setup-project-init-result')).toContainText('Created', {
      timeout: 20_000
    })
    expect(existsSync(path.join(fixture.bareProjectDir, 'rokit.toml'))).toBe(true)
    expect(existsSync(path.join(fixture.bareProjectDir, 'default.project.json'))).toBe(true)
    expect(existsSync(path.join(fixture.bareProjectDir, 'AGENTS.md'))).toBe(true)
    expect(readFileSync(path.join(fixture.bareProjectDir, 'notes.txt'), 'utf8')).toBe(
      'keep me intact\n'
    )
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
