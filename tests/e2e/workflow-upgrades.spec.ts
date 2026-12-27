import { execFileSync } from 'node:child_process'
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

test('prefills default folder & name, creates unified scene project, runs AI commit, and syncs scene', async () => {
  test.setTimeout(120_000)
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-upgrades-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const defaultProjectsDir = path.join(tempRoot, 'Default Projects')
  const robloxDir = path.join(tempRoot, 'Roblox')
  const fakeBin = path.join(tempRoot, 'fake-bin')
  mkdirSync(defaultProjectsDir, { recursive: true })
  mkdirSync(path.join(robloxDir, 'Plugins'), { recursive: true })
  mkdirSync(fakeBin, { recursive: true })
  writeFileSync(path.join(robloxDir, 'Plugins', 'Rojo.rbxm'), 'plugin')

  const fakeRojoScript = path.join(fakeBin, 'fake-rojo.mjs')
  writeFileSync(
    fakeRojoScript,
    `import fs from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('Rojo 7.8.1'); process.exit(0) }
if (args[0] === 'build') {
  const i = args.indexOf('-o')
  fs.writeFileSync(args[i + 1], '<roblox version="4"/>')
  process.exit(0)
}
if (args[0] === 'syncback') {
  console.log('Write scene/Workspace/Baseplate.model.json')
  process.exit(0)
}
process.exit(1)
`
  )
  let fakeRojo: string
  if (process.platform === 'win32') {
    fakeRojo = path.join(fakeBin, 'rojo.cmd')
    writeFileSync(fakeRojo, `@echo off\r\n"${process.execPath}" "${fakeRojoScript}" %*\r\n`)
  } else {
    fakeRojo = path.join(fakeBin, 'rojo')
    writeFileSync(fakeRojo, `#!/bin/sh\nexec "${process.execPath}" "${fakeRojoScript}" "$@"\n`)
    chmodSync(fakeRojo, 0o755)
  }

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

  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value
    }
    env.PLACEWRIGHT_USER_DATA = userDataDir
    env.PLACEWRIGHT_DEFAULT_PROJECTS_DIR = defaultProjectsDir
    env.PLACEWRIGHT_ROBLOX_DIR = robloxDir
    env.PLACEWRIGHT_ROJO_PATH = fakeRojo
    env.PLACEWRIGHT_OFFLINE_TOOLCHAIN = '1'
    env.PLACEWRIGHT_SKIP_ONBOARDING = '1'
    env.PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES = '1'
    env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'

    app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // 1. New project wizard pre-fills default parent folder and suggested name.
    await page.getByRole('button', { name: 'New project' }).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByLabel('Parent folder')).toHaveValue(defaultProjectsDir, {
      timeout: 10_000
    })
    await expect(dialog.getByLabel('Project name')).toHaveValue('My Roblox Game', {
      timeout: 10_000
    })
    await expect(dialog).toContainText('7.8.1')
    await expect(dialog).toContainText('2.7.0')

    // Uncheck Rokit install so test uses fakeRojo directly, keep Git init.
    const installCheckbox = dialog.getByRole('checkbox', {
      name: /Install pinned tools with Rokit now/
    })
    if (await installCheckbox.isChecked()) {
      await installCheckbox.uncheck()
    }
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect(dialog.getByRole('heading', { name: 'Project created' })).toBeVisible({
      timeout: 20_000
    })
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()

    const projectDir = path.join(defaultProjectsDir, 'My Roblox Game')
    const placeFile = path.join(projectDir, 'place', 'My-Roblox-Game.rbxlx')
    expect(existsSync(placeFile)).toBe(true)
    const projectJson = JSON.parse(
      readFileSync(path.join(projectDir, 'default.project.json'), 'utf8')
    ) as {
      tree?: Record<string, unknown>
      syncbackRules?: unknown
    }
    expect(projectJson.tree?.Workspace).toBeUndefined()
    expect(projectJson.syncbackRules).toBeUndefined()

    // Set git identity so commit succeeds.
    execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: projectDir, windowsHide: true })
    execFileSync('git', ['config', 'user.email', 'tester@example.com'], {
      cwd: projectDir,
      windowsHide: true
    })

    // 2. Configure mock ACP agent so AI Draft / AI Commit work.
    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-agents').click()
    await page.getByLabel('Custom launcher path (optional)').fill(agentLauncher)
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(
      page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
    ).toBeVisible({ timeout: 15_000 })

    // 3. Test AI Commit in Workspace -> Git right pane.
    await page.getByTestId('tab-workspace').click()
    await page.getByTestId('right-tab-git').click()
    const aiCommitBtn = page.getByTestId('git-ai-commit')
    await expect(aiCommitBtn).toBeEnabled({ timeout: 15_000 })
    await aiCommitBtn.click()
    const confirmDialog = page.getByTestId('confirm-dialog')
    await expect(confirmDialog).toContainText('feat(scene): update starter layout and scripts', {
      timeout: 20_000
    })
    await confirmDialog.getByTestId('confirm-dialog-confirm').click()
    await expect(confirmDialog).toHaveCount(0)
    await expect(page.getByText('AI commit created')).toBeVisible({ timeout: 15_000 })

    // 4. Verify tracked place file card in StudioView (no syncback toggle/button).
    await page.getByTestId('tab-studio').click()
    await expect(page.getByTestId('studio-scene-card')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('studio-scene-card')).toContainText('Tracked in Git', {
      timeout: 15_000
    })
    await expect(page.getByTestId('studio-scene-card')).toContainText('place/My-Roblox-Game.rbxlx')
    await expect(page.getByTestId('studio-auto-sync-toggle')).toHaveCount(0)
    await expect(page.getByTestId('studio-sync-scene')).toHaveCount(0)

    const trackedFiles = execFileSync('git', ['ls-files', 'place/My-Roblox-Game.rbxlx'], {
      cwd: projectDir,
      encoding: 'utf8',
      windowsHide: true
    }).trim()
    expect(trackedFiles).toBe('place/My-Roblox-Game.rbxlx')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
