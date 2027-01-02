import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'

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

async function launchApp(
  userDataDir: string,
  studioMcpPath: string
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      ROBLUE_USER_DATA: userDataDir,
      ROBLUE_STUDIO_MCP_PATH: studioMcpPath,
      ROBLUE_ALLOW_MULTIPLE_INSTANCES: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('shares built-in required Roblox Studio MCP and custom HTTP MCP across all agents', async () => {
  test.setTimeout(90_000)
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-mcp-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectDir = path.join(tempRoot, 'MCP Game')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })

  const mockAgentScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
  const fakeStudioMcpScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'fake-studio-mcp.mjs')
  const dshLauncher = createLauncher(tempRoot, 'mock-dsh', mockAgentScript)
  const ompLauncher = createLauncher(tempRoot, 'mock-omp', mockAgentScript)
  const studioMcpLauncher = createLauncher(tempRoot, 'fake-studio-mcp', fakeStudioMcpScript)

  const httpServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      const msg = JSON.parse(body || '{}') as { id?: number; method?: string }
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              serverInfo: { name: 'e2e-http-mcp', version: '1.0.0' }
            }
          })
        )
      } else if (msg.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              tools: [{ name: 'e2e_lookup', description: 'E2E tool' }]
            }
          })
        )
      } else {
        res.writeHead(202)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  const port = (httpServer.address() as { port: number }).port
  const httpUrl = `http://127.0.0.1:${port}/mcp`

  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(userDataDir, studioMcpLauncher))

    // Register project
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

    // Open Settings -> Agents, configure both agents, then inspect MCP & Cloud tab
    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-agents').click()
    await page.getByLabel('Custom launcher path (optional)').fill(dshLauncher)
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(
      page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
    ).toBeVisible({ timeout: 15_000 })

    await page.getByTestId('agent-choice-omp').click()
    await page.getByLabel('Custom launcher path (optional)').fill(ompLauncher)
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(
      page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
    ).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('agent-choice-deepseek-harness').click()

    await page.getByTestId('settings-tab-integrations').click()
    // Built-in required Roblox Studio MCP
    const mcpCard = page.getByTestId('mcp-servers-card')
    await expect(mcpCard).toBeVisible()
    const robloxRow = page.getByTestId('mcp-server-roblox-studio')
    await expect(robloxRow).toContainText('Roblox Studio MCP')
    await expect(robloxRow).toContainText('Required')
    await expect(robloxRow).toContainText('Built-in')
    await expect(robloxRow).toContainText('Ready')
    const robloxToggle = robloxRow.locator('input[type="checkbox"]')
    await expect(robloxToggle).toBeChecked()
    await expect(robloxToggle).toBeDisabled()

    await page.getByTestId('mcp-test-roblox-studio').click()
    const robloxProbe = page.getByTestId('mcp-probe-roblox-studio')
    await expect(robloxProbe).toContainText('5 tools', { timeout: 15_000 })
    await expect(robloxProbe).toContainText('list_roblox_studios')

    // Add custom HTTP MCP server and probe it
    await page.getByTestId('mcp-add-btn').click()
    const form = page.getByTestId('mcp-editor-form')
    await form.getByLabel('MCP server name').fill('custom-http')
    await form.getByLabel('MCP transport').selectOption('http')
    await form.getByLabel('MCP server URL').fill(httpUrl)
    await form.getByRole('button', { name: 'Save server' }).click()

    const customRow = page.getByTestId('mcp-server-list').locator('.mcp-server-item').filter({
      hasText: 'custom-http'
    })
    await expect(customRow).toBeVisible()
    await customRow.getByRole('button', { name: 'Test' }).click()
    await expect(customRow).toContainText('1 tool', { timeout: 15_000 })
    await expect(customRow).toContainText('e2e_lookup')

    // Open Workspace (Chat pane), verify MCP badge lives only in the bottom status bar and opens McpDialog
    await page.getByTestId('tab-workspace').click()
    await expect(page.getByTestId('chat-mcp-indicator')).toHaveCount(0)
    const statusbarMcp = page.getByTestId('statusbar-mcp')
    await expect(statusbarMcp).toContainText('MCP 2', { timeout: 10_000 })
    await statusbarMcp.click()
    const mcpDialog = page.getByTestId('mcp-dialog')
    await expect(mcpDialog).toBeVisible()
    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await expect(page.getByTestId('mcp-dialog-server-roblox-studio')).toBeVisible()
    await expect(mcpDialog).toContainText('custom-http')
    const testRobloxBtn = page.getByTestId('mcp-dialog-test-roblox-studio')
    await testRobloxBtn.click()
    await expect(testRobloxBtn).toHaveText('Test', { timeout: 15_000 })
    await expect(testRobloxBtn).toBeEnabled()
    await expect(page.getByTestId('mcp-dialog-probe-roblox-studio')).toContainText('5 tools', {
      timeout: 15_000
    })
    await page.keyboard.press('Escape')
    await expect(mcpDialog).toHaveCount(0)

    // Open MCP Settings routes directly to MCP & Cloud tab
    await statusbarMcp.click()
    await expect(mcpDialog).toBeVisible()
    await page.getByTestId('mcp-dialog-open-settings').click()
    await expect(mcpDialog).toHaveCount(0)
    await expect(page.getByTestId('settings-tab-integrations')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('mcp-servers-card')).toBeVisible()
    await page.getByTestId('tab-workspace').click()
    await expect(page.getByTestId('workspace-view')).toBeVisible()

    await page.getByRole('button', { name: 'New chat' }).first().click()
    const dshComposer = page.getByLabel('Message DeepSeek Harness')
    await dshComposer.fill('echo-mcp')
    await page.getByRole('button', { name: 'Send' }).click()
    const dshTimeline = page.getByTestId('chat-timeline')
    await expect(dshTimeline).toContainText('roblox-studio', { timeout: 15_000 })
    await expect(dshTimeline).toContainText('custom-http')

    // Start a new draft chat, switch it to omp, and confirm omp also receives both MCP servers
    await page.getByRole('button', { name: 'New chat' }).first().click()
    await page.getByTestId('composer-model-trigger').click()
    await page.getByTestId('model-picker-agent-omp').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('composer-model-popover')).toHaveCount(0)
    const ompComposer = page.getByLabel('Message omp')
    await expect(ompComposer).toBeEnabled()
    await ompComposer.fill('echo-mcp')
    await page.getByRole('button', { name: 'Send' }).click()
    const ompTimeline = page.getByTestId('chat-timeline')
    await expect(ompTimeline).toContainText('roblox-studio', { timeout: 15_000 })
    await expect(ompTimeline).toContainText('custom-http')

    // Relaunch and confirm custom HTTP MCP server persisted
    await app.close()
    ;({ app, page } = await launchApp(userDataDir, studioMcpLauncher))
    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-integrations').click()
    await expect(page.getByTestId('mcp-server-roblox-studio')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('mcp-servers-card')).toContainText('custom-http', {
      timeout: 10_000
    })
    await expect(page.getByTestId('mcp-servers-card')).toContainText('Roblox Studio MCP')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
