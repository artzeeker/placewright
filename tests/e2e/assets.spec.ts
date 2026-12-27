import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'

function createLauncher(dir: string, name: string, scriptPath: string): string {
  if (process.platform === 'win32') {
    const file = path.join(dir, `${name}.cmd`)
    writeFileSync(file, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`)
    return file
  }
  const file = path.join(dir, `${name}.sh`)
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

test('Assets workspace creates template, generates AI procedural asset, validates Roblox readiness, and syncs Luau catalog', async () => {
  test.setTimeout(90_000)
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-assets-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectDir = path.join(tempRoot, 'Forge Game')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })

  const mockAgentScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
  const dshLauncher = createLauncher(tempRoot, 'mock-dsh', mockAgentScript)

  const app: ElectronApplication = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      PLACEWRIGHT_USER_DATA: userDataDir,
      PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page: Page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  try {
    // Register temp project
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
    await expect(page.getByTestId('workspace-view')).toBeVisible()

    // Configure mock ACP agent in Settings -> Agents
    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-agents').click()
    await page.getByLabel('Custom launcher path (optional)').fill(dshLauncher)
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByTestId('active-agent-details')).toContainText('Ready', { timeout: 15_000 })

    // Open Assets workspace via top tab bar
    await page.getByTestId('tab-assets').click()
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })

    // Create a starter template asset
    await page.getByTestId('assets-templates-btn').click()
    await page.getByTestId('template-card-wooden-crate').click()
    await expect(page.getByTestId('asset-item-wooden-crate')).toBeVisible({ timeout: 15_000 })

    // Switch to Roblox tab & verify Game-Ready status
    await page.getByRole('tab', { name: 'Roblox' }).click()
    await expect(page.getByTestId('roblox-readiness-card')).toContainText('Game-Ready')
    await expect(page.getByTestId('roblox-readiness-card')).toContainText('100')

    // Verify files written on disk
    expect(existsSync(path.join(projectDir, 'assets', 'models', 'wooden-crate', 'model.glb'))).toBe(true)
    expect(existsSync(path.join(projectDir, 'assets', 'catalog.json'))).toBe(true)
    const luauPath = path.join(projectDir, 'src', 'shared', 'AssetCatalog.luau')
    expect(existsSync(luauPath)).toBe(true)
    expect(readFileSync(luauPath, 'utf8')).toContain('wooden-crate')

    // Generate procedural 3D asset via connected mock ACP agent
    await page.getByLabel('3D asset prompt').fill('Wooden barrel prop with metal rim')
    await page.getByTestId('assets-generate-btn').click()
    await expect(page.getByTestId('asset-item-wooden-barrel-prop-with')).toBeVisible({ timeout: 25_000 })
    await expect(page.getByTestId('assets-session-messages')).toContainText('Wooden barrel prop with metal rim')
    await expect(page.getByTestId('assets-restore-rev-1')).toBeVisible()
    await page.getByRole('tab', { name: 'Roblox' }).click()
    await expect(page.getByTestId('roblox-readiness-card')).toContainText('Game-Ready')

    // Export PBR pack via stubbed dialog
    const pbrDir = path.join(tempRoot, 'exported-pbr')
    await app.evaluate(
      ({ dialog }, folder) => {
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [folder]
        })) as typeof dialog.showOpenDialog
      },
      pbrDir
    )
    await page.getByRole('tab', { name: 'Export' }).click()
    await page.getByTestId('assets-export-pbr-btn').click()
    await expect(page.getByRole('status')).toContainText('SurfaceAppearance PNG map', { timeout: 10_000 })
  } finally {
    await app.close()
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
