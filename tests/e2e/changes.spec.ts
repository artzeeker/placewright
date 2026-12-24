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
  type Locator,
  type Page
} from '@playwright/test'

interface Fixture {
  tempRoot: string
  userDataDir: string
  projectDir: string
  projectName: string
  launcher: string
  initPath: string
  localEditPath: string
  obsoletePath: string
  notesPath: string
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-changes-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectName = 'Neon Runners'
  const projectDir = path.join(tempRoot, projectName)
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  mkdirSync(path.join(projectDir, 'src'), { recursive: true })

  const initPath = path.join(projectDir, 'src', 'init.luau')
  const localEditPath = path.join(projectDir, 'local-edit.luau')
  const obsoletePath = path.join(projectDir, 'obsolete.luau')
  const notesPath = path.join(projectDir, 'notes.luau')

  writeFileSync(initPath, 'local version = 1\nprint(version)\n')
  writeFileSync(localEditPath, '-- user local edit\nlocal value = 10\n')
  writeFileSync(obsoletePath, '-- remove me\n')

  const mockScript = path.resolve(process.cwd(), 'tests', 'fixtures', 'mock-acp-agent.mjs')
  let launcher: string
  if (process.platform === 'win32') {
    launcher = path.join(tempRoot, 'mock-dsh.cmd')
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`)
  } else {
    launcher = path.join(tempRoot, 'mock-dsh.sh')
    writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`)
    chmodSync(launcher, 0o755)
  }

  return {
    tempRoot,
    userDataDir,
    projectDir,
    projectName,
    launcher,
    initPath,
    localEditPath,
    obsoletePath,
    notesPath
  }
}

async function launchApp(userDataDir: string): Promise<{ app: ElectronApplication; page: Page }> {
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

async function setupApp(
  app: ElectronApplication,
  page: Page,
  fixture: Fixture
): Promise<void> {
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

  await page.getByRole('button', { name: 'Agent & Settings' }).click()
  await page.getByLabel('Custom launcher path (optional)').fill(fixture.launcher)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(
    page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
  ).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: 'Chat', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'New chat' }).first().click()
  await expect(page.getByLabel('Message DeepSeek Harness')).toBeEnabled()
}

async function clickAndAcceptDialog(
  page: Page,
  locator: Locator,
  expectedMessagePart: string
): Promise<void> {
  await locator.click()
  const dialog = page.getByTestId('confirm-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('role', 'alertdialog')
  await expect(dialog).toContainText(expectedMessagePart)
  await dialog.getByTestId('confirm-dialog-confirm').click()
  await expect(dialog).toHaveCount(0)
}

test('reviews per-turn changes with diffs, accept/revert actions, and persistence after relaunch', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await setupApp(app, page, fixture)

    const textarea = page.getByLabel('Message DeepSeek Harness')
    await textarea.fill('edit-files')
    await page.getByRole('button', { name: 'Send' }).click()

    const timeline = page.getByTestId('chat-timeline')
    await expect(timeline.getByText('Files updated.')).toBeVisible({ timeout: 15_000 })
    await expect(textarea).toBeEnabled()

    const changes = page.getByTestId('changes-part')
    await expect(changes).toBeVisible()
    await expect(changes).toContainText('4 files changed')

    const row = (filePath: string) =>
      changes.locator(`[data-testid="change-file"][data-path="${filePath}"]`)

    const initRow = row('src/init.luau')
    const localEditRow = row('local-edit.luau')
    const obsoleteRow = row('obsolete.luau')
    const notesRow = row('notes.luau')

    await expect(initRow).toContainText('Modified')
    await expect(initRow).toContainText('Pending')
    await expect(localEditRow).toContainText('Modified')
    await expect(obsoleteRow).toContainText('Deleted')
    await expect(notesRow).toContainText('Added')

    // Diff preview
    await initRow.getByRole('button', { name: 'View diff', exact: true }).click()
    const diff = initRow.locator('.change-diff')
    await expect(diff).toBeVisible()
    await expect(diff).toContainText('-local version = 1')
    await expect(diff).toContainText('+local version = 2')
    await expect(
      initRow.locator('.change-diff__line--del').filter({ hasText: '-local version = 1' })
    ).toBeVisible()
    await expect(
      initRow.locator('.change-diff__line--add').filter({ hasText: '+local version = 2' })
    ).toBeVisible()
    await initRow.getByRole('button', { name: 'Hide diff', exact: true }).click()

    // Accept one file: changes stay on disk without committing.
    await initRow.getByRole('button', { name: 'Accept', exact: true }).click()
    await expect(initRow).toContainText('Accepted')
    await expect(initRow.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
    expect(readFileSync(fixture.initPath, 'utf8')).toBe(
      'local version = 2\nprint(version)\n'
    )

    // Revert an added file: confirmation mentions deletion, then the file is removed.
    await clickAndAcceptDialog(
      page,
      notesRow.getByRole('button', { name: 'Revert', exact: true }),
      'will be deleted'
    )
    await expect(notesRow).toContainText('Reverted')
    await expect.poll(() => existsSync(fixture.notesPath)).toBe(false)

    // Revert all remaining: restores modified/deleted files to pre-turn content,
    // including the user's pre-existing edit.
    await clickAndAcceptDialog(
      page,
      changes.getByRole('button', { name: 'Revert all', exact: true }),
      'Revert 2 pending changes'
    )

    await expect(localEditRow).toContainText('Reverted')
    await expect(obsoleteRow).toContainText('Reverted')
    await expect(changes).not.toContainText('Pending')
    await expect(changes.getByRole('button', { name: 'Revert all', exact: true })).toHaveCount(0)
    await expect(changes.getByRole('button', { name: 'Accept all', exact: true })).toHaveCount(0)
    expect(readFileSync(fixture.initPath, 'utf8')).toBe(
      'local version = 2\nprint(version)\n'
    )
    expect(readFileSync(fixture.localEditPath, 'utf8')).toBe(
      '-- user local edit\nlocal value = 10\n'
    )
    expect(readFileSync(fixture.obsoletePath, 'utf8')).toBe('-- remove me\n')
    expect(existsSync(fixture.notesPath)).toBe(false)

    // Diff remains viewable after the decision.
    await localEditRow.getByRole('button', { name: 'View diff', exact: true }).click()
    const localDiff = localEditRow.locator('.change-diff')
    await expect(localDiff).toContainText('-- user local edit')
    await expect(localDiff).toContainText('-- agent overwrote')

    // Relaunch: decisions and diffs are persisted in detached history.
    await app.close()
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
    await expect(page.getByTestId('chat-timeline').getByText('Files updated.')).toBeVisible()

    const persistedChanges = page.getByTestId('changes-part')
    await expect(persistedChanges).toBeVisible()
    const persistedRow = (filePath: string) =>
      persistedChanges.locator(`[data-testid="change-file"][data-path="${filePath}"]`)
    await expect(persistedRow('src/init.luau')).toContainText('Accepted')
    await expect(persistedRow('local-edit.luau')).toContainText('Reverted')
    await expect(persistedRow('obsolete.luau')).toContainText('Reverted')
    await expect(persistedRow('notes.luau')).toContainText('Reverted')
    await persistedRow('local-edit.luau')
      .getByRole('button', { name: 'View diff', exact: true })
      .click()
    await expect(persistedRow('local-edit.luau').locator('.change-diff')).toContainText(
      '-- agent overwrote'
    )
    await expect(page.getByLabel('Message DeepSeek Harness')).toBeDisabled()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
