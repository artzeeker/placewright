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
  notesPath: string
  obsoletePath: string
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-code-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectName = 'Neon Runners'
  const projectDir = path.join(tempRoot, projectName)
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  mkdirSync(path.join(projectDir, 'src'), { recursive: true })
  mkdirSync(path.join(projectDir, 'node_modules', 'pkg'), { recursive: true })

  const initPath = path.join(projectDir, 'src', 'init.luau')
  const localEditPath = path.join(projectDir, 'local-edit.luau')
  const notesPath = path.join(projectDir, 'notes.luau')
  const obsoletePath = path.join(projectDir, 'obsolete.luau')

  writeFileSync(path.join(projectDir, '.git', 'config'), '[core]\n')
  writeFileSync(path.join(projectDir, 'node_modules', 'pkg', 'index.js'), '')
  writeFileSync(path.join(projectDir, '.gitignore'), 'node_modules\n')
  writeFileSync(path.join(projectDir, 'default.project.json'), '{"name":"Neon Runners"}\n')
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
    notesPath,
    obsoletePath
  }
}

async function launchApp(
  userDataDir: string
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...process.env,
      ROBLUE_USER_DATA: userDataDir,
      ROBLUE_ALLOW_MULTIPLE_INSTANCES: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function addProject(
  app: ElectronApplication,
  page: Page,
  fixture: Fixture
): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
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

async function openCodeView(page: Page): Promise<void> {
  await page.getByTestId('tab-workspace').click()
  await page.getByTestId('right-tab-explorer').click()
  await page.getByTestId('center-tab-editor').click()
  await expect(page.getByTestId('workspace-view')).toBeVisible()
}

async function configureMockAgent(page: Page, fixture: Fixture): Promise<void> {
  await page.getByTestId('topbar-settings').click()
  await page.getByTestId('settings-tab-agents').click()
  await page.getByLabel('Custom launcher path (optional)').fill(fixture.launcher)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(
    page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
  ).toBeVisible({ timeout: 15_000 })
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

test('explores files, edits Luau in Monaco, saves, and guards unsaved navigation', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await openCodeView(page)

    const explorer = page.getByLabel('Project files')
    await expect(explorer).toBeVisible()
    const tree = explorer.getByRole('tree', { name: 'Files' })
    await expect(tree).toBeVisible({ timeout: 15_000 })
    await expect(tree.getByRole('button', { name: '.gitignore' })).toBeVisible()
    await expect(tree.getByText('.git', { exact: true })).toHaveCount(0)
    await expect(tree.getByText('node_modules', { exact: true })).toHaveCount(0)

    // Directories start expanded; collapsing toggles their children.
    const srcDirectory = tree.locator('.file-row[title="src"]')
    const initRow = tree.locator('.file-row[title="src/init.luau"]')
    await expect(initRow).toBeVisible()
    await srcDirectory.click()
    await expect(initRow).toHaveCount(0)
    await srcDirectory.click()
    await expect(initRow).toBeVisible()

    await initRow.click()
    await expect(page.locator('.editor-filebar')).toContainText('src/init.luau')
    await expect(page.locator('.language-badge')).toHaveText('Luau')
    const monaco = page.locator('.monaco-editor').first()
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('local version = 1', {
      timeout: 10_000
    })

    const saveButton = page.getByRole('button', { name: 'Save', exact: true })
    await expect(saveButton).toBeDisabled()
    await monaco.locator('.view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('-- saved from editor')

    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible({
      timeout: 10_000
    })
    await expect(saveButton).toBeEnabled()
    await saveButton.click()
    await expect(page.locator('.save-note')).toContainText('Saved', { timeout: 10_000 })
    await expect(saveButton).toBeDisabled()
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
    const savedContent = readFileSync(fixture.initPath, 'utf8')
    expect(savedContent).toContain('local version = 1')
    expect(savedContent).toContain('-- saved from editor')

    // A second edit is guarded when navigating away from Code.
    await monaco.locator('.view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('-- unsaved local edit')
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()

    const leaveBtn = page.getByTestId('tab-assets')
    await leaveBtn.click()
    const guardDialog = page.getByTestId('confirm-dialog')
    await expect(guardDialog).toBeVisible()
    await expect(guardDialog).toHaveAttribute('role', 'alertdialog')
    await expect(guardDialog).toContainText('unsaved changes')
    await guardDialog.getByTestId('confirm-dialog-cancel').click()
    await expect(guardDialog).toHaveCount(0)
    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()

    await clickAndAcceptDialog(page, leaveBtn, 'unsaved changes')
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })
    expect(readFileSync(fixture.initPath, 'utf8')).toBe(savedContent)

    await openCodeView(page)
    // Returning to Code preserves open tabs, while the confirmed discard resets
    // the draft back to the saved baseline.
    await expect(page.locator('.editor-filebar')).toContainText('src/init.luau')
    await expect(page.locator('.editor-tabs')).toContainText('init.luau')
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('-- saved from editor', {
      timeout: 10_000
    })
    await expect(monaco.locator('.view-lines')).not.toContainText('-- unsaved local edit')
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0)

    // File CRUD: create a Luau file, edit and save it, rename it, then delete it.
    const createdPath = path.join(fixture.projectDir, 'src', 'created.luau')
    const renamedPath = path.join(fixture.projectDir, 'src', 'renamed.luau')
    await explorer.getByRole('button', { name: 'New file', exact: true }).click()
    const crudForm = page.locator('.explorer-crud')
    await page.getByLabel('New file path').fill('src/created.luau')
    await crudForm.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.locator('.editor-filebar')).toContainText('src/created.luau')
    await expect(tree.locator('.file-row[title="src/created.luau"]')).toBeVisible()
    expect(existsSync(createdPath)).toBe(true)

    const createdMonaco = page.locator('.monaco-editor').first()
    await expect(createdMonaco).toBeVisible({ timeout: 15_000 })
    await createdMonaco.locator('.view-lines').click()
    await page.keyboard.type('-- created from explorer')
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.save-note')).toContainText('Saved', { timeout: 10_000 })
    expect(readFileSync(createdPath, 'utf8')).toContain('-- created from explorer')

    await tree.locator('.file-row[title="src/created.luau"]').hover()
    await tree.locator('button[title="Rename created.luau"]').click()
    await page.getByLabel('Rename to').fill('src/renamed.luau')
    await crudForm.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect(page.locator('.editor-filebar')).toContainText('src/renamed.luau')
    await expect.poll(() => existsSync(createdPath)).toBe(false)
    expect(existsSync(renamedPath)).toBe(true)
    await expect(tree.locator('.file-row[title="src/renamed.luau"]')).toBeVisible()

    await tree.locator('.file-row[title="src/renamed.luau"]').hover()
    await clickAndAcceptDialog(
      page,
      tree.locator('button[title="Delete renamed.luau"]'),
      'Delete "src/renamed.luau"?'
    )
    await expect.poll(() => existsSync(renamedPath)).toBe(false)
    await expect(tree.locator('.file-row[title="src/renamed.luau"]')).toHaveCount(0)
    await expect(page.locator('.editor-filebar')).toContainText('src/init.luau')

    // Ctrl+W closes the active editor tab cleanly.
    await page.keyboard.press('Control+w')
    await expect(page.locator('.editor-tabs')).toHaveCount(0)
    await expect(page.locator('.editor-filebar')).toHaveCount(0)
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})

test('reviews agent changes side by side and accepts or reverts from the Review surface', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await configureMockAgent(page, fixture)

    await page.getByTestId('tab-workspace').click()
    await page.getByRole('button', { name: 'New chat' }).first().click()
    const textarea = page.getByLabel('Message DeepSeek Harness')
    await expect(textarea).toBeEnabled()
    await textarea.fill('edit-files')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByTestId('chat-timeline').getByText('Files updated.')).toBeVisible({
      timeout: 15_000
    })
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready', {
      timeout: 15_000
    })

    await openCodeView(page)
    await page.getByTestId('center-tab-diff').click()
    const reviewPanel = page.getByTestId('review-panel')
    await expect(reviewPanel).toBeVisible()
    await expect(page.getByTestId('review-empty')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByTestId('review-file-local-edit.luau')).toBeVisible({
      timeout: 15_000
    })

    // Modified file: before/after content is aligned in two columns.
    await page.getByTestId('review-file-local-edit.luau').click()
    const detail = page.getByTestId('review-detail')
    await expect(detail).toHaveAttribute('data-path', 'local-edit.luau')
    const sideDiff = page.getByTestId('side-by-side-diff')
    await expect(sideDiff.locator('.side-diff__heads')).toContainText('Before')
    await expect(sideDiff.locator('.side-diff__heads')).toContainText('After')
    await expect(
      sideDiff.locator('.side-diff__cell--old').filter({ hasText: '-- user local edit' })
    ).toBeVisible()
    await expect(
      sideDiff.locator('.side-diff__cell--new').filter({ hasText: '-- agent overwrote' })
    ).toBeVisible()
    await expect(
      sideDiff.locator('.side-diff__cell--old').filter({ hasText: 'local value = 10' })
    ).toBeVisible()
    await expect(
      sideDiff.locator('.side-diff__cell--new').filter({ hasText: 'local value = 20' })
    ).toBeVisible()

    // Revert one modified file from the review surface.
    await clickAndAcceptDialog(
      page,
      detail.getByRole('button', { name: 'Revert', exact: true }),
      'restored to its state before this turn'
    )
    await expect(detail.getByText('Reverted', { exact: true })).toBeVisible()
    expect(readFileSync(fixture.localEditPath, 'utf8')).toBe(
      '-- user local edit\nlocal value = 10\n'
    )

    // Accept another modified file.
    await page.getByTestId('review-file-src/init.luau').click()
    await expect(detail).toHaveAttribute('data-path', 'src/init.luau')
    await expect(
      sideDiff.locator('.side-diff__cell--new').filter({ hasText: 'local version = 2' })
    ).toBeVisible()
    await detail.getByRole('button', { name: 'Accept', exact: true }).click()
    await expect(detail.getByText('Accepted', { exact: true })).toBeVisible()
    expect(readFileSync(fixture.initPath, 'utf8')).toBe(
      'local version = 2\nprint(version)\n'
    )

    // Revert an added file: the diff shows only the After column, and reverting removes it.
    await page.getByTestId('review-file-notes.luau').click()
    await expect(detail).toHaveAttribute('data-path', 'notes.luau')
    await expect(
      sideDiff.locator('.side-diff__row--add').filter({ hasText: '-- added by agent' })
    ).toBeVisible()
    await clickAndAcceptDialog(
      page,
      detail.getByRole('button', { name: 'Revert', exact: true }),
      'deleted from the project'
    )
    await expect(detail.getByText('Reverted', { exact: true })).toBeVisible()
    expect(existsSync(fixture.notesPath)).toBe(false)

    // Revert a deleted file: the After column is empty and reverting restores it.
    await page.getByTestId('review-file-obsolete.luau').click()
    await expect(detail).toHaveAttribute('data-path', 'obsolete.luau')
    await expect(
      sideDiff.locator('.side-diff__cell--old').filter({ hasText: '-- remove me' })
    ).toBeVisible()
    await clickAndAcceptDialog(
      page,
      detail.getByRole('button', { name: 'Revert', exact: true }),
      'restored to its state before this turn'
    )
    await expect(detail.getByText('Reverted', { exact: true })).toBeVisible()
    expect(readFileSync(fixture.obsoletePath, 'utf8')).toBe('-- remove me\n')
    await expect(page.getByTestId('review-set')).toContainText('All reviewed')

    // Ctrl+W closes the selected Agent Review file diff cleanly.
    await page.keyboard.press('Control+w')
    await expect(detail).toHaveAttribute('data-path', '')
    await expect(detail).toContainText('Select a changed file to view its side-by-side diff.')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
