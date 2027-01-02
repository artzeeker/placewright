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

    // Clutter controls (Filter, Files/Search tabs, toolbar New file/folder, Quick open, Collapse/Expand) are removed.
    await expect(explorer.getByRole('group', { name: 'Explorer mode' })).toHaveCount(0)
    await expect(explorer.getByLabel('Filter files')).toHaveCount(0)
    await expect(explorer.getByRole('button', { name: 'New file', exact: true })).toHaveCount(0)
    await expect(explorer.getByRole('button', { name: 'New folder', exact: true })).toHaveCount(0)
    await expect(explorer.getByRole('button', { name: 'Quick open', exact: true })).toHaveCount(0)
    await expect(explorer.getByRole('button', { name: 'Collapse all', exact: true })).toHaveCount(0)
    await expect(explorer.getByRole('button', { name: 'Expand top', exact: true })).toHaveCount(0)

    // Inline Orca-style search toggle keeps the file tree visible when empty and exposes match options + filters.
    await explorer.getByTestId('explorer-search-toggle').click()
    const inlineSearch = explorer.getByTestId('workspace-search')
    await expect(inlineSearch).toBeVisible()
    await expect(tree).toBeVisible()
    await inlineSearch.getByTestId('search-opt-filters').click()
    await expect(inlineSearch.getByTestId('search-filters-panel')).toContainText(
      'Filters and match options apply to Text results, not Files.'
    )
    await expect(inlineSearch.getByLabel('Files to include')).toBeVisible()
    await expect(inlineSearch.getByLabel('Files to exclude')).toBeVisible()
    await inlineSearch.getByLabel('Search workspace').fill('version')
    await expect(explorer.locator('.search-result', { hasText: 'src/init.luau' }).first()).toBeVisible({
      timeout: 10_000
    })
    await inlineSearch.getByTestId('search-opt-whole-word').click()
    await expect(inlineSearch.getByTestId('search-opt-whole-word')).toHaveAttribute('aria-pressed', 'true')
    await inlineSearch.getByTestId('search-opt-regex').click()
    await expect(inlineSearch.getByTestId('search-opt-regex')).toHaveAttribute('aria-pressed', 'true')
    await inlineSearch.getByTestId('search-opt-regex').click()
    await inlineSearch.getByTestId('search-opt-whole-word').click()
    await inlineSearch.getByLabel('Files to include').fill('*.luau')
    await expect(explorer.locator('.search-result', { hasText: 'src/init.luau' }).first()).toBeVisible({
      timeout: 10_000
    })
    await explorer.getByTestId('explorer-search-toggle').click()
    await expect(inlineSearch).toHaveCount(0)
    await expect(tree).toBeVisible()

    // Material icons distinguish folders and Luau files in Explorer.
    const srcDirectory = tree.locator('.file-row[title="src"]')
    const initRow = tree.locator('.file-row[title="src/init.luau"]')
    await expect(srcDirectory.locator('[data-folder-icon="src"]')).toBeVisible()
    await expect(initRow).toBeVisible()
    await expect(initRow.locator('[data-file-icon="luau"]')).toBeVisible()
    await srcDirectory.click()
    await expect(initRow).toHaveCount(0)
    await srcDirectory.click()
    await expect(initRow).toBeVisible()

    // Shift+Click on folder chevron recursively collapses and expands nested directories.
    mkdirSync(path.join(fixture.projectDir, 'src', 'nested', 'deep'), { recursive: true })
    writeFileSync(path.join(fixture.projectDir, 'src', 'nested', 'deep', 'file.luau'), 'return true\n')
    await explorer.getByRole('button', { name: 'Refresh files', exact: true }).click()
    const nestedDir = tree.locator('.file-row[title="src/nested"]')
    const deepFile = tree.locator('.file-row[title="src/nested/deep/file.luau"]')
    await expect(nestedDir).toBeVisible({ timeout: 10_000 })
    await srcDirectory.click({ modifiers: ['Shift'] })
    await expect(nestedDir).toHaveCount(0)
    await srcDirectory.click({ modifiers: ['Shift'] })
    await expect(deepFile).toBeVisible({ timeout: 10_000 })

    // Clicking a file opens Quick Editor modal matching Quick Diff size (never stretched full viewport).
    await initRow.click()
    const editorModal = page.getByTestId('quick-editor-modal')
    await expect(editorModal).toBeVisible()
    const viewport = page.viewportSize()
    const editorBox = await editorModal.boundingBox()
    expect(editorBox).not.toBeNull()
    if (viewport && editorBox) {
      expect(editorBox.width).toBeLessThanOrEqual(viewport.width * 0.94)
    }
    await expect(editorModal.locator('.editor-filebar')).toContainText('src/init.luau')
    await expect(editorModal.locator('.language-badge')).toHaveText('Luau')
    const monaco = editorModal.locator('.monaco-editor').first()
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('local version = 1', {
      timeout: 10_000
    })

    const saveButton = editorModal.getByRole('button', { name: 'Save', exact: true })
    await expect(saveButton).toBeDisabled()
    await monaco.locator('.view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('-- saved from editor')

    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toBeVisible({
      timeout: 10_000
    })
    await expect(saveButton).toBeEnabled()
    await saveButton.click()
    await expect(editorModal.locator('.save-note')).toContainText('Saved', { timeout: 10_000 })
    await expect(saveButton).toBeDisabled()
    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
    const savedContent = readFileSync(fixture.initPath, 'utf8')
    expect(savedContent).toContain('local version = 1')
    expect(savedContent).toContain('-- saved from editor')

    // A second edit soft-minimizes on Escape while keeping the draft and StatusBar Unsaved pill.
    await monaco.locator('.view-lines').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('-- unsaved local edit')
    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toBeVisible()

    // Collapse the editor modal via Escape — draft is preserved and resumable from StatusBar.
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)
    const unsavedPill = page.getByTestId('statusbar-unsaved')
    await expect(unsavedPill).toBeVisible()

    // Leaving Workspace still guards the minimized unsaved draft.
    const leaveBtn = page.getByTestId('tab-assets')
    await leaveBtn.click()
    const guardDialog = page.getByTestId('confirm-dialog')
    await expect(guardDialog).toBeVisible()
    await expect(guardDialog).toHaveAttribute('role', 'alertdialog')
    await expect(guardDialog).toContainText('unsaved changes')
    await guardDialog.getByTestId('confirm-dialog-cancel').click()
    await expect(guardDialog).toHaveCount(0)

    // Clicking Unsaved in StatusBar resumes Quick Editor with the unsaved draft intact.
    await unsavedPill.click()
    await expect(editorModal).toBeVisible()
    await expect(monaco.locator('.view-lines')).toContainText('-- unsaved local edit', {
      timeout: 10_000
    })
    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toBeVisible()

    // Minimize again, leave Workspace, confirm discard.
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)
    await clickAndAcceptDialog(page, leaveBtn, 'unsaved changes')
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })
    expect(readFileSync(fixture.initPath, 'utf8')).toBe(savedContent)

    await openCodeView(page)
    // Reopening the file after confirmed discard resets the draft back to the saved baseline.
    await initRow.click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('src/init.luau')
    await expect(editorModal.locator('.editor-tabs')).toContainText('init.luau')
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('-- saved from editor', {
      timeout: 10_000
    })
    await expect(monaco.locator('.view-lines')).not.toContainText('-- unsaved local edit')
    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)

    // File CRUD via Explorer context menu: verify exact 7 items, create, rename, and delete.
    const createdPath = path.join(fixture.projectDir, 'src', 'created.luau')
    const renamedPath = path.join(fixture.projectDir, 'src', 'renamed.luau')
    await srcDirectory.click({ button: 'right' })
    const contextMenu = page.getByTestId('explorer-context-menu')
    await expect(contextMenu).toBeVisible()
    const menuLabels = await contextMenu
      .getByRole('menuitem')
      .evaluateAll((els) => els.map((el) => el.querySelector('span')?.textContent?.trim() ?? ''))
    expect(menuLabels).toEqual([
      'New File',
      'New Folder',
      'Copy',
      'Copy Path',
      'Copy Relative Path',
      'Rename',
      'Delete'
    ])
    await contextMenu.getByRole('menuitem', { name: 'New File' }).click()
    const crudForm = page.locator('.explorer-crud')
    await expect(page.getByLabel('New file path')).toHaveValue('src/')
    await page.getByLabel('New file path').fill('src/created.luau')
    await crudForm.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('src/created.luau')
    // Clean src/init.luau tab was pruned when closing Quick Editor earlier.
    await expect(editorModal.locator('.editor-tabs')).toContainText('created.luau')
    await expect(editorModal.locator('.editor-tabs')).not.toContainText('init.luau')
    await expect(tree.locator('.file-row[title="src/created.luau"]')).toBeVisible()
    expect(existsSync(createdPath)).toBe(true)

    const createdMonaco = editorModal.locator('.monaco-editor').first()
    await expect(createdMonaco).toBeVisible({ timeout: 15_000 })
    await createdMonaco.locator('.view-lines').click()
    await page.keyboard.type('-- created from explorer')
    await expect(editorModal.getByText('Unsaved changes', { exact: true })).toBeVisible()
    await editorModal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorModal.locator('.save-note')).toContainText('Saved', { timeout: 10_000 })
    expect(readFileSync(createdPath, 'utf8')).toContain('-- created from explorer')
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)

    await tree.locator('.file-row[title="src/created.luau"]').click({ button: 'right' })
    await expect(contextMenu).toBeVisible()
    await contextMenu.getByRole('menuitem', { name: 'Copy Relative Path' }).click()
    await expect(contextMenu).toHaveCount(0)

    await tree.locator('.file-row[title="src/created.luau"]').click({ button: 'right' })
    await contextMenu.getByRole('menuitem', { name: 'Rename' }).click()
    await page.getByLabel('Rename to').fill('src/renamed.luau')
    await crudForm.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect.poll(() => existsSync(createdPath)).toBe(false)
    expect(existsSync(renamedPath)).toBe(true)
    await expect(tree.locator('.file-row[title="src/renamed.luau"]')).toBeVisible()

    await tree.locator('.file-row[title="src/renamed.luau"]').click({ button: 'right' })
    await clickAndAcceptDialog(
      page,
      contextMenu.getByRole('menuitem', { name: 'Delete' }),
      'Delete "src/renamed.luau"?'
    )
    await expect.poll(() => existsSync(renamedPath)).toBe(false)
    await expect(tree.locator('.file-row[title="src/renamed.luau"]')).toHaveCount(0)

    // Reopen init.luau, then Ctrl+W closes the last tab and auto-closes Quick Editor back to Chat.
    await initRow.click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('src/init.luau')
    await page.keyboard.press('Control+w')
    await expect(editorModal).toHaveCount(0)
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})

test('reviews agent turn history side by side and reverts without accept/pending chrome', async () => {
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

    // No redundant pending badge in StatusBar.
    await expect(page.getByTestId('statusbar-changes')).toHaveCount(0)

    // Open Turn History directly by clicking a changed file in the chat ChangesCard.
    await page
      .locator('[data-testid="change-file"][data-path="local-edit.luau"] .change-file__trigger')
      .click()
    const quickDiff = page.getByTestId('quick-diff-modal')
    await expect(quickDiff).toBeVisible()
    await expect(quickDiff.getByTestId('diff-subtab-review')).toContainText('Turn History')
    const reviewPanel = quickDiff.getByTestId('review-panel')
    await expect(reviewPanel).toBeVisible()
    await expect(page.getByTestId('review-empty')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByTestId('review-file-local-edit.luau')).toBeVisible({
      timeout: 15_000
    })
    await expect(reviewPanel.getByRole('button', { name: 'Accept all', exact: true })).toHaveCount(0)
    await expect(reviewPanel.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
    await expect(reviewPanel.getByText('Pending', { exact: true })).toHaveCount(0)

    // Unified diff is shown by default with a toggle to Side-by-Side.
    await page.getByTestId('review-file-local-edit.luau').click()
    const detail = page.getByTestId('review-detail')
    await expect(detail).toHaveAttribute('data-path', 'local-edit.luau')
    await expect(quickDiff.getByTestId('diff-mode-unified')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await expect(detail.getByTestId('unified-diff')).toBeVisible()
    await expect(detail.getByTestId('unified-diff')).toContainText('-- agent overwrote')

    // Switch to Side-by-Side: before/after content is aligned in two columns.
    await quickDiff.getByTestId('diff-mode-split').click()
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

    // Revert one modified file from the Turn History surface.
    await clickAndAcceptDialog(
      page,
      detail.getByRole('button', { name: 'Revert', exact: true }),
      'restored to its state before this turn'
    )
    await expect(detail.getByText('Reverted', { exact: true })).toBeVisible()
    expect(readFileSync(fixture.localEditPath, 'utf8')).toBe(
      '-- user local edit\nlocal value = 10\n'
    )

    // Another modified file stays applied on disk without needing any Accept click.
    await page.getByTestId('review-file-src/init.luau').click()
    await expect(detail).toHaveAttribute('data-path', 'src/init.luau')
    await expect(
      sideDiff.locator('.side-diff__cell--new').filter({ hasText: 'local version = 2' })
    ).toBeVisible()
    await expect(detail.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0)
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
    await expect(page.getByTestId('review-set')).toContainText('3 reverted')

    // Ctrl+W closes the Quick Diff modal back to Chat.
    await page.keyboard.press('Control+w')
    await expect(quickDiff).toHaveCount(0)
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
