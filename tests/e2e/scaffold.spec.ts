import { execFileSync } from 'node:child_process'
import {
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
  parentDir: string
  projectName: string
  targetDir: string
  fakeBin: string
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-scaffold-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  // Isolate the app from any real Rokit install under the user's home so the
  // fake toolchain on PATH is always what the wizard discovers.
  const homeDir = path.join(tempRoot, 'home')
  const parentDir = path.join(tempRoot, 'projects')
  const projectName = 'เกม นักผจญภัย'
  const targetDir = path.join(parentDir, projectName)
  const fakeBin = path.join(tempRoot, 'fake-tools')

  mkdirSync(homeDir, { recursive: true })
  mkdirSync(parentDir, { recursive: true })
  mkdirSync(fakeBin, { recursive: true })

  const fakeToolScript = path.join(fakeBin, 'fake-tool.mjs')
  writeFileSync(
    fakeToolScript,
    `import fs from 'node:fs'
const [tool, ...args] = process.argv.slice(2)
if (args.includes('--version')) {
  const versions = {
    rokit: 'rokit 1.2.0',
    rojo: 'Rojo 7.8.1',
    wally: 'wally 0.3.2',
    selene: 'selene 0.33.0',
    stylua: 'stylua 2.7.0',
    lune: 'lune 0.11.2'
  }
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

  if (process.platform === 'win32') {
    for (const tool of ['rokit', 'rojo', 'wally', 'selene', 'stylua', 'lune']) {
      writeFileSync(
        path.join(fakeBin, `${tool}.cmd`),
        `@echo off\r\n"${process.execPath}" "${fakeToolScript}" ${tool} %*\r\n`
      )
    }
  } else {
    for (const tool of ['rokit', 'rojo', 'wally', 'selene', 'stylua', 'lune']) {
      const wrapper = path.join(fakeBin, tool)
      writeFileSync(
        wrapper,
        `#!/bin/sh\nexec "${process.execPath}" "${fakeToolScript}" ${tool} "$@"\n`
      )
      execFileSync('chmod', ['+x', wrapper])
    }
  }

  return { tempRoot, userDataDir, homeDir, parentDir, projectName, targetDir, fakeBin }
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
  env.PLACEWRIGHT_USER_DATA = fixture.userDataDir
  env.PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES = '1'
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'

  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function fillWizardBasics(
  app: ElectronApplication,
  page: Page,
  fixture: Fixture
): Promise<void> {
  await app.evaluate(
    ({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder]
      })) as typeof dialog.showOpenDialog
    },
    fixture.parentDir
  )

  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Project name').fill(fixture.projectName)
  await dialog.getByRole('button', { name: 'Browse…' }).click()
  await expect(dialog.getByLabel('Parent folder')).toHaveValue(fixture.parentDir)
}

test('scaffolds a Rojo project through the wizard with toolchain install, Git, and overwrite protection', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture))
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'New project' }).first().click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'New project' })).toBeVisible()
    await fillWizardBasics(app, page, fixture)

    await expect(
      dialog.getByText(fixture.targetDir, { exact: true })
    ).toBeVisible()

    // Preflight resolves before the install/Git checkboxes become checked.
    await expect(dialog.getByText(/1\.2\.0/)).toBeVisible({ timeout: 15_000 })
    const gitCheckbox = dialog.getByRole('checkbox', {
      name: /Initialize a local Git repository/
    })
    const installCheckbox = dialog.getByRole('checkbox', {
      name: /Install pinned tools with Rokit now/
    })
    await expect(gitCheckbox).toBeChecked()
    await expect(installCheckbox).toBeChecked()

    // Add Lune on top of the default Selene + StyLua selection.
    await dialog.getByRole('checkbox', { name: /Lune/ }).check()
    await dialog.getByRole('button', { name: 'Create project' }).click()

    await expect(dialog.getByRole('heading', { name: 'Project created' })).toBeVisible({
      timeout: 20_000
    })
    await expect(dialog).toContainText('Luau + Rojo starter · v1')
    await expect(dialog).toContainText('.rbxsetup.json · schema v1')
    await expect(dialog).toContainText('Initialized locally')
    await expect(dialog).toContainText('Toolchain ready.')
    await expect(dialog).toContainText('passed the Rojo build check')
    await expect(dialog).toContainText('Selene, StyLua, Lune')
    await expect(dialog).toContainText('rojo-rbx/rojo@7.8.1')
    await expect(dialog).toContainText('UpliftGames/wally@0.3.2')
    await expect(dialog).toContainText('lune-org/lune@0.11.2')

    // Verify the scaffold, manifest, and Git repository on disk.
    for (const relativePath of [
      '.gitignore',
      '.git/HEAD',
      '.rbxsetup.json',
      'README.md',
      'default.project.json',
      'rokit.toml',
      'wally.toml',
      'selene.toml',
      'stylua.toml',
      'scripts/hello.luau',
      'src/client/init.client.luau',
      'src/server/init.server.luau',
      'src/shared/init.luau',
      `place/${fixture.projectName.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^[.\- ]+|[.\- ]+$/g, '').slice(0, 64) || 'game'}.rbxlx`
    ]) {
      expect(existsSync(path.join(fixture.targetDir, ...relativePath.split('/')))).toBe(true)
    }

    const manifestContent = readFileSync(
      path.join(fixture.targetDir, '.rbxsetup.json'),
      'utf8'
    )
    const manifest = JSON.parse(manifestContent) as {
      schemaVersion: number
      template: { id: string; version: number }
      project: { name: string }
      toolchain: { manager: string; tools: Record<string, string | null> }
      options: { gitInit: boolean }
    }
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      template: { id: 'luau-rojo-basic', version: 1 },
      project: { name: fixture.projectName },
      toolchain: {
        manager: 'rokit',
        tools: {
          rojo: 'rojo-rbx/rojo@7.8.1',
          wally: 'UpliftGames/wally@0.3.2',
          selene: 'Kampfkarren/selene@0.33.0',
          stylua: 'JohnnyMorganz/StyLua@2.7.0',
          lune: 'lune-org/lune@0.11.2'
        }
      },
      options: { gitInit: true }
    })

    const gitInside = execFileSync(
      'git',
      ['-C', fixture.targetDir, 'rev-parse', '--is-inside-work-tree'],
      { encoding: 'utf8', windowsHide: true }
    ).trim()
    expect(gitInside).toBe('true')

    const rokitManifest = readFileSync(path.join(fixture.targetDir, 'rokit.toml'), 'utf8')
    expect(rokitManifest).toContain('lune = "lune-org/lune@0.11.2"')
    const projectJson = JSON.parse(
      readFileSync(path.join(fixture.targetDir, 'default.project.json'), 'utf8')
    ) as { name: string }
    expect(projectJson.name).toBe(fixture.projectName)

    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toHaveCount(0)

    // Creating a project opens it immediately in Workspace.
    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await expect(page.getByTestId('project-switcher')).toContainText(fixture.projectName)

    // Return to Starter via the unobtrusive project switcher.
    await page.getByTestId('project-switcher').click()
    await page.getByTestId('switch-to-starter').click()
    const projectCard = page
      .getByTestId('project-card')
      .filter({ hasText: fixture.projectName })
    await expect(projectCard).toBeVisible()
    await expect(projectCard).toContainText('Last opened')
    await expect(projectCard).toContainText('Git')

    // Re-running the wizard against the same target must not overwrite files.
    const projectJsonBefore = readFileSync(
      path.join(fixture.targetDir, 'default.project.json'),
      'utf8'
    )
    await page.getByRole('button', { name: 'New project' }).first().click()
    const secondDialog = page.getByRole('dialog')
    await expect(secondDialog.getByRole('heading', { name: 'New project' })).toBeVisible()
    await fillWizardBasics(app, page, fixture)
    const createButton = secondDialog.getByRole('button', { name: 'Create project' })
    await expect(createButton).toBeEnabled({ timeout: 15_000 })
    await createButton.click()

    await expect(
      secondDialog.getByRole('alert').filter({ hasText: /not empty/i })
    ).toBeVisible({ timeout: 15_000 })
    expect(
      readFileSync(path.join(fixture.targetDir, '.rbxsetup.json'), 'utf8')
    ).toBe(manifestContent)
    expect(
      readFileSync(path.join(fixture.targetDir, 'default.project.json'), 'utf8')
    ).toBe(projectJsonBefore)

    await secondDialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(secondDialog).toHaveCount(0)
    await expect(projectCard).toBeVisible()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
