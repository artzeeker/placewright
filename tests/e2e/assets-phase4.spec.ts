import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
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

test('Phase A4: Open Cloud upload, Studio Live Insert, LODs, Splitter, and Budget dashboard', async () => {
  test.setTimeout(90_000)
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-assets-p4-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectDir = path.join(tempRoot, 'Cloud Game')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })

  const stateFile = path.join(tempRoot, 'studio-state.json')
  writeFileSync(
    stateFile,
    JSON.stringify({ studioOpen: true, playing: false, name: 'Phase4 Place' })
  )
  const fakeMcpScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'fake-studio-mcp.mjs')
  const mcpLauncher = createLauncher(tempRoot, 'fake-studio-mcp', fakeMcpScript)

  // Local mock Roblox Open Cloud Assets API server
  let receivedApiKey = ''
  const server = http.createServer((req, res) => {
    receivedApiKey = String(req.headers['x-api-key'] ?? '')
    if (req.method === 'POST' && req.url === '/assets/v1/assets') {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            operationId: 'e2e-op-1',
            path: 'assets/v1/operations/e2e-op-1',
            done: false
          })
        )
      })
      return
    }
    if (req.method === 'GET' && req.url === '/assets/v1/operations/e2e-op-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          operationId: 'e2e-op-1',
          done: true,
          response: { assetId: '4455667788' }
        })
      )
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  const app: ElectronApplication = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      PLACEWRIGHT_USER_DATA: userDataDir,
      PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES: '1',
      PLACEWRIGHT_ALLOW_TEST_VAULT_FALLBACK: '1',
      PLACEWRIGHT_ROBLOX_OPEN_CLOUD_BASE_URL: `http://127.0.0.1:${port}`,
      PLACEWRIGHT_ROBLOX_POLL_INTERVAL_MS: '20',
      PLACEWRIGHT_STUDIO_MCP_PATH: mcpLauncher,
      FAKE_STUDIO_STATE_FILE: stateFile,
      FAKE_STUDIO_ENABLE_ASSET_TOOLS: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page: Page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  try {
    // 1. Register project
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

    // 2. Configure Roblox Open Cloud credentials in Settings -> MCP & Cloud
    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-integrations').click()
    const ocCard = page.getByTestId('roblox-open-cloud-card')
    await expect(ocCard).toBeVisible()
    await page.getByLabel('Roblox User ID').fill('123456')
    await page.getByLabel(/Open Cloud API Key/).fill('mock-open-cloud-key-7890')
    await page.getByTestId('oc-save-btn').click()
    await expect(ocCard).toContainText('Configured')
    await expect(ocCard).toContainText('••••7890')

    // Verify raw key is NOT stored in vault plaintext or SQLite
    const vaultRaw = readFileSync(path.join(userDataDir, 'secrets.vault.json'), 'utf8')
    expect(vaultRaw).not.toContain('mock-open-cloud-key-7890')

    // 3. Create Treasure Chest template in Assets workspace
    await page.getByTestId('tab-assets').click()
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('assets-templates-btn').click()
    await page.getByTestId('template-card-treasure-chest').click()
    await expect(page.getByTestId('asset-item-treasure-chest')).toBeVisible({ timeout: 15_000 })

    // 4. Generate LODs and toggle LOD1 / LOD2
    await page.getByTestId('assets-generate-lods-btn').click()
    await expect(page.getByTestId('assets-lod-1')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('assets-lod-1').click()
    await page.getByTestId('assets-lod-2').click()
    await page.getByTestId('assets-lod-0').click()

    // 5. Split a sub-mesh from Roblox tab
    await page.getByRole('tab', { name: 'Roblox' }).click()
    await page.getByTestId('assets-split-part-ChestBase').click()
    await expect(page.getByTestId('asset-item-treasure-chest-chestbase')).toBeVisible({
      timeout: 15_000
    })

    // 6. Open Project Budget Dashboard
    await page.getByTestId('assets-budget-btn').click()
    const budgetModal = page.getByTestId('assets-budget-modal')
    await expect(budgetModal).toBeVisible()
    await expect(budgetModal).toContainText('Total Triangles')
    await budgetModal.getByRole('button').first().click()

    // 7. Upload to mock Roblox Open Cloud API
    await page.getByRole('tab', { name: 'Export' }).click()
    await page.getByTestId('assets-upload-roblox-btn').click()
    await expect(page.getByRole('status')).toContainText('rbxassetid://4455667788', {
      timeout: 15_000
    })
    expect(receivedApiKey).toBe('mock-open-cloud-key-7890')

    const luauPath = path.join(projectDir, 'src', 'shared', 'AssetCatalog.luau')
    expect(readFileSync(luauPath, 'utf8')).toContain('rbxassetid://4455667788')

    // 8. Live Insert into Studio (permission-gated confirmation dialog)
    await page.getByTestId('assets-insert-studio-btn').click()
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).last()
    await dialog.getByRole('button', { name: 'Insert into Studio' }).click()
    await expect(page.getByRole('status')).toContainText('Inserted "Treasure Chest"', {
      timeout: 15_000
    })

    const studioState = JSON.parse(readFileSync(stateFile, 'utf8')) as {
      insertedAssets?: Array<{ assetId: string; parentPath: string }>
      executedLuau?: string[]
    }
    expect(studioState.insertedAssets?.[0]?.assetId).toBe('4455667788')
    expect(studioState.insertedAssets?.[0]?.parentPath).toBe('game.Workspace')
    expect(studioState.executedLuau?.length).toBeGreaterThanOrEqual(1)
  } finally {
    await app.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
