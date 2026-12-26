import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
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
  projectDir: string
  projectName: string
  fakeBin: string
  fakeStudioMcp: string
}

function writeCommandWrapper(
  binDir: string,
  name: string,
  scriptPath: string,
  scriptArgs: string[]
): void {
  if (process.platform === 'win32') {
    const args = scriptArgs.map((arg) => `"${arg}"`).join(' ')
    writeFileSync(
      path.join(binDir, `${name}.cmd`),
      `@echo off\r\n"${process.execPath}" "${scriptPath}" ${args} %*\r\n`
    )
  } else {
    const args = scriptArgs.map((arg) => `"${arg}"`).join(' ')
    const wrapper = path.join(binDir, name)
    writeFileSync(
      wrapper,
      `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" ${args} "$@"\n`
    )
    // The app resolves executable names without extension on POSIX.
    chmodSync(wrapper, 0o755)
  }
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-env-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const homeDir = path.join(tempRoot, 'home')
  const projectName = 'Env Demo'
  const projectDir = path.join(tempRoot, projectName)
  const fakeBin = path.join(tempRoot, 'fake-bin')
  const fakeStudioMcp = path.join(tempRoot, 'StudioMCP.exe')
  const robloxDir = path.join(homeDir, 'AppData', 'Local', 'Roblox')

  mkdirSync(homeDir, { recursive: true })
  mkdirSync(path.join(robloxDir, 'Plugins'), { recursive: true })
  writeFileSync(path.join(robloxDir, 'Plugins', 'Rojo.rbxm'), 'plugin')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  mkdirSync(path.join(projectDir, 'src'), { recursive: true })
  mkdirSync(fakeBin, { recursive: true })
  writeFileSync(fakeStudioMcp, '')
  writeFileSync(
    path.join(projectDir, 'default.project.json'),
    '{"name":"Env Demo","tree":{"$className":"DataModel"}}\n'
  )
  writeFileSync(
    path.join(projectDir, 'rokit.toml'),
    '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n'
  )
  writeFileSync(path.join(projectDir, '.git', 'config'), '[core]\n')
  writeFileSync(
    path.join(projectDir, 'src', 'init.luau'),
    'local version = 1\nprint(version)\n'
  )

  const toolScript = path.join(fakeBin, 'fake-tool.mjs')
  writeFileSync(
    toolScript,
    `import fs from 'node:fs'
const [tool, ...args] = process.argv.slice(2)
if (args.includes('--version')) {
  if (tool === 'stylua') {
    console.error('stylua failed to start')
    process.exit(1)
  }
  const versions = { rokit: 'rokit 1.2.0', rojo: 'Rojo 7.7.1', lune: 'lune 0.11.2' }
  console.log(versions[tool] ?? tool + ' 1.0.0')
  process.exit(0)
}
if (tool === 'rokit' && args[0] === 'install') {
  console.log('Installed pinned tools')
  process.exit(0)
}
if (tool === 'rojo' && args[0] === 'build') {
  const outputIndex = args.indexOf('-o')
  if (outputIndex < 0 || !args[outputIndex + 1]) {
    console.error('missing -o')
    process.exit(1)
  }
  fs.writeFileSync(args[outputIndex + 1], '<roblox/>')
  console.log('built starter place')
  process.exit(0)
}
console.error('unexpected fake tool call: ' + tool + ' ' + args.join(' '))
process.exit(1)
`
  )

  writeCommandWrapper(fakeBin, 'rokit', toolScript, ['rokit'])
  writeCommandWrapper(fakeBin, 'rojo', toolScript, ['rojo'])
  writeCommandWrapper(fakeBin, 'stylua', toolScript, ['stylua'])
  writeCommandWrapper(fakeBin, 'lune', toolScript, ['lune'])

  return {
    tempRoot,
    userDataDir,
    homeDir,
    projectDir,
    projectName,
    fakeBin,
    fakeStudioMcp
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
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = `${fixture.fakeBin}${path.delimiter}${env[pathKey] ?? ''}`
  env.HOME = fixture.homeDir
  env.USERPROFILE = fixture.homeDir
  env.ROKIT_HOME = path.join(fixture.homeDir, 'rokit')
  env.PLACEWRIGHT_ROBLOX_DIR = path.join(fixture.homeDir, 'AppData', 'Local', 'Roblox')
  env.PLACEWRIGHT_USER_DATA = fixture.userDataDir
  env.PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES = '1'
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'
  env.PLACEWRIGHT_STUDIO_MCP_PATH = fixture.fakeStudioMcp

  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('checks the project environment, opens the checklist, runs setup, and blocks missing-tool features', async () => {
  test.setTimeout(120_000)
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture))
    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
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
    await expect(
      page.getByTestId('project-card').filter({ hasText: fixture.projectName })
    ).toBeVisible()

    // The top bar exposes the environment checklist once an active project exists.
    const environmentButton = page.getByTestId('topbar-environment')
    await expect(environmentButton).toBeVisible({ timeout: 20_000 })
    await environmentButton.click()
    const dialog = page.getByTestId('environment-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('environment-overall')).toContainText(
      'Project environment is ready.'
    )
    await expect(page.getByTestId('environment-tool-rokit')).toContainText('Ready')
    await expect(page.getByTestId('environment-tool-rojo')).toContainText('7.7.1')
    await expect(page.getByTestId('environment-tool-stylua')).toContainText('Problem')
    const formatGate = page.getByTestId('environment-feature-code.format')
    await expect(formatGate).toContainText('Blocked')
    await expect(formatGate).toContainText('StyLua')

    // Run the one-click project setup against the fake Rokit/Rojo toolchain.
    const setupButton = page.getByTestId('environment-run-setup')
    await expect(setupButton).toBeEnabled()
    await setupButton.click()
    await expect(page.getByTestId('environment-setup-result')).toContainText(
      'Project setup complete.',
      { timeout: 30_000 }
    )
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    // Code formatting is blocked in the UI because StyLua is broken.
    await page.getByRole('button', { name: 'Code', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Code', exact: true })).toBeVisible()
    const tree = page.getByRole('tree', { name: 'Files' })
    await expect(tree).toBeVisible({ timeout: 15_000 })
    await tree.locator('.file-row[title="src/init.luau"]').click()
    const formatButton = page.getByRole('button', { name: 'Format', exact: true })
    await expect(formatButton).toBeDisabled()
    await expect(formatButton).toHaveAttribute('title', /StyLua/i)
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
