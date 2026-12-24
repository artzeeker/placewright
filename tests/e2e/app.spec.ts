import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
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
      PLACEWRIGHT_USER_DATA: userDataDir,
      PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

test('registers a project, persists it after relaunch, and exposes agent settings', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectDir = path.join(tempRoot, 'My Game')
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  const canonicalProjectDir = realpathSync.native(projectDir)

  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(userDataDir))

    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
    await expect(page.getByText('No projects yet')).toBeVisible()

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

    const card = page.getByTestId('project-card').filter({ hasText: 'My Game' })
    await expect(card).toBeVisible()
    await expect(card.getByText('Git repository')).toBeVisible()
    await expect(card.getByText('Active')).toBeVisible()
    await expect(page.getByText('Active project')).toBeVisible()
    await expect(page.getByText(canonicalProjectDir, { exact: true }).first()).toBeVisible()

    await page.getByRole('button', { name: 'Agent & Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Agent & Settings' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'DeepSeek Harness' })).toBeVisible()
    await expect(page.getByLabel('Custom launcher path (optional)')).toBeVisible()

    const agentCard = page.locator('.settings-card').first()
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

    await app.close()
    ;({ app, page } = await launchApp(userDataDir))

    await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
    const persistedCard = page.getByTestId('project-card').filter({ hasText: 'My Game' })
    await expect(persistedCard).toBeVisible()
    await expect(persistedCard.getByText('Git repository')).toBeVisible()
    await expect(persistedCard.getByText('Active')).toBeVisible()
    await expect(page.getByText('Active project')).toBeVisible()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
