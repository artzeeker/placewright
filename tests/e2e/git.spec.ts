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
  type Locator,
  type Page
} from '@playwright/test'

interface Fixture {
  tempRoot: string
  userDataDir: string
  projectDir: string
  projectName: string
}

function createFixture(options: { repo?: boolean; files?: Record<string, string> } = {}): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-git-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectName = 'Neon Runners'
  const projectDir = path.join(tempRoot, projectName)
  mkdirSync(projectDir, { recursive: true })
  const files = options.files ?? {
    'README.md': '# Neon Runners\n',
    'src/init.luau': 'print("hello")\n'
  }
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(projectDir, ...relative.split('/'))
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  if (options.repo) {
    rawGit(projectDir, ['init', '-b', 'main'])
    rawGit(projectDir, ['config', 'user.name', 'Test User'])
    rawGit(projectDir, ['config', 'user.email', 'test@example.com'])
  }
  return { tempRoot, userDataDir, projectDir, projectName }
}

function rawGit(
  cwd: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv } = {}
): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...options.env }
  })
}

function seedCommit(projectDir: string, message = 'Initial commit'): string {
  rawGit(projectDir, ['add', '-A'])
  rawGit(projectDir, ['commit', '-m', message])
  return rawGit(projectDir, ['rev-parse', 'HEAD']).trim()
}

async function launchApp(
  userDataDir: string,
  extraEnv: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    env[key] = value
  }
  env.ROBLUE_USER_DATA = userDataDir
  env.ROBLUE_ALLOW_MULTIPLE_INSTANCES = '1'
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = '1'

  const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env })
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

async function openGitView(page: Page): Promise<void> {
  await page.getByTestId('tab-workspace').click()
  await page.getByTestId('right-tab-git').click()
  await expect(page.getByTestId('workspace-view')).toBeVisible()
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

test('initializes, stages, commits, inspects history graph, and manages branches', async () => {
  test.setTimeout(90_000)
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await openGitView(page)

    const notRepo = page.getByTestId('git-not-repo')
    await expect(notRepo).toBeVisible({ timeout: 20_000 })
    await expect(notRepo).toContainText('Not a Git repository')
    await notRepo.getByRole('button', { name: 'Initialize repository' }).click()
    await expect(page.getByTestId('git-toolbar')).toBeVisible({ timeout: 20_000 })
    rawGit(fixture.projectDir, ['config', 'user.name', 'Test User'])
    rawGit(fixture.projectDir, ['config', 'user.email', 'test@example.com'])

    const baseBranch = (
      await page.getByTestId('current-branch').locator('strong').innerText()
    ).trim()
    expect(baseBranch.length).toBeGreaterThan(0)
    await expect(page.getByTestId('git-file-unstaged-README.md')).toBeVisible()
    await expect(page.getByTestId('git-file-unstaged-src/init.luau')).toBeVisible()
    // Git Changes defaults to a flat list; the toolbar toggles tree view.
    const gitViewToggle = page.getByTestId('git-view-toggle')
    await expect(gitViewToggle).toHaveAttribute('title', 'View as tree')
    await expect(page.getByTestId('git-tree-folder-unstaged-src')).toHaveCount(0)
    await gitViewToggle.click()
    await expect(gitViewToggle).toHaveAttribute('title', 'View as list')
    // Orca-style tree folders and Material file icons inside Git Changes.
    const unstagedSrcFolder = page.getByTestId('git-tree-folder-unstaged-src')
    await expect(unstagedSrcFolder).toBeVisible()
    await expect(
      page.getByTestId('git-file-unstaged-src/init.luau').locator('[data-file-icon="luau"]')
    ).toBeVisible()
    // Ensure unhovered tree filenames are not prematurely clipped by reserved action width.
    const initNameClipped = await page
      .getByTestId('git-file-unstaged-src/init.luau')
      .locator('.git-file__name')
      .evaluate((el) => el.scrollWidth > el.clientWidth)
    expect(initNameClipped).toBe(false)
    await unstagedSrcFolder.click()
    await expect(page.getByTestId('git-file-unstaged-src/init.luau')).toHaveCount(0)
    await unstagedSrcFolder.click()
    await expect(page.getByTestId('git-file-unstaged-src/init.luau')).toBeVisible()

    // Collapse and expand Changes and Staged sections, and verify Changes precedes Staged.
    const changesGroup = page.getByTestId('git-group-changes')
    const stagedGroup = page.getByTestId('git-group-staged')
    const changesBeforeStaged = await changesGroup.evaluate(
      (el, other) =>
        Boolean(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING),
      await stagedGroup.elementHandle()
    )
    expect(changesBeforeStaged).toBe(true)
    await expect(page.getByTestId('git-commit-dock')).toBeVisible()
    // Stashes live behind the toolbar overflow menu instead of cluttering Changes.
    await expect(page.getByTestId('git-stashes')).toHaveCount(0)
    await page.getByTestId('git-more-btn').click()
    const gitMoreMenu = page.getByTestId('git-more-menu')
    await expect(gitMoreMenu).toBeVisible()
    await gitMoreMenu.getByRole('menuitem', { name: /Manage stashes/i }).click()
    const stashesDialog = page.getByTestId('git-stashes-dialog')
    await expect(stashesDialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(stashesDialog).toHaveCount(0)

    const tabOverflow = await page.locator('.git-pane__tabs').evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth
    }))
    expect(tabOverflow.scrollWidth).toBeLessThanOrEqual(tabOverflow.clientWidth)

    // Changes defaults to expanded, Staged defaults to collapsed.
    await expect(page.getByTestId('git-toggle-changes')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('git-toggle-staged')).toHaveAttribute('aria-expanded', 'false')
    await page.getByTestId('git-toggle-changes').click()
    await expect(page.getByTestId('git-file-unstaged-README.md')).toHaveCount(0)
    await page.getByTestId('git-toggle-changes').click()
    await expect(page.getByTestId('git-file-unstaged-README.md')).toBeVisible()

    await page.getByTestId('git-toggle-staged').click()
    await expect(page.getByTestId('git-toggle-staged')).toHaveAttribute('aria-expanded', 'true')
    await page.getByTestId('git-toggle-staged').click()
    await expect(page.getByTestId('git-toggle-staged')).toHaveAttribute('aria-expanded', 'false')

    // Previewing a file diff opens Quick Diff modal in Unified mode by default.
    const readmeRow = page.getByTestId('git-file-unstaged-README.md')
    await expect(readmeRow.getByRole('button', { name: 'Diff', exact: true })).toHaveCount(0)
    await readmeRow.locator('.git-file__path').click()
    const quickDiff = page.getByTestId('quick-diff-modal')
    await expect(quickDiff).toBeVisible({ timeout: 15_000 })
    await expect(quickDiff.getByTestId('git-diff-preview')).toContainText('README.md')
    await expect(quickDiff.getByTestId('diff-mode-unified')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    // Switch between Side-by-Side and Unified, and test Stage / Unstage inside Quick Diff.
    await quickDiff.getByTestId('diff-mode-split').click()
    await expect(quickDiff.getByTestId('diff-mode-split')).toHaveAttribute('aria-pressed', 'true')
    await quickDiff.getByTestId('diff-mode-unified').click()
    await expect(quickDiff.getByTestId('diff-mode-unified')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    const stageToggle = quickDiff.getByTestId('quick-diff-stage-toggle')
    await expect(stageToggle).toHaveText('Stage')
    await stageToggle.click()
    await expect(stageToggle).toHaveText('Unstage', { timeout: 10_000 })
    await stageToggle.click()
    await expect(stageToggle).toHaveText('Stage', { timeout: 10_000 })

    // Compact Git Changes header removes the redundant Quick Diff icon button.
    await expect(page.getByTestId('git-open-diff-modal')).toHaveCount(0)

    // Clicking Edit inside Quick Diff swaps smoothly to Quick Editor using the exact same backdrop element.
    const backdropHandle = await page.getByTestId('workspace-overlay-backdrop').elementHandle()
    expect(backdropHandle).not.toBeNull()
    await quickDiff.getByRole('button', { name: 'Edit', exact: true }).click()
    const editorModal = page.getByTestId('quick-editor-modal')
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('README.md')
    const sameBackdrop = await page.getByTestId('workspace-overlay-backdrop').evaluate(
      (el, prev) => el === prev,
      backdropHandle
    )
    expect(sameBackdrop).toBe(true)
    await backdropHandle?.dispose()
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)
    await expect(page.getByTestId('git-toolbar')).toBeVisible({ timeout: 20_000 })

    // Re-open Quick Editor directly from Git hover overlay icon.
    await readmeRow.hover()
    await readmeRow.getByRole('button', { name: 'Open in Code: README.md' }).click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('README.md')
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)
    await expect(page.getByTestId('git-toolbar')).toBeVisible({ timeout: 20_000 })

    // Explorer inherits Git status colors and badges for untracked/modified files and folders.
    await page.getByTestId('right-tab-explorer').click()
    const explorerTree = page.getByLabel('Project files').getByRole('tree', { name: 'Files' })
    await expect(explorerTree.locator('.file-row[title="README.md"]')).toHaveClass(/file-row--git-untracked/)
    await expect(explorerTree.locator('.file-row[title="src"]')).toHaveClass(/file-row--git-untracked/)
    await expect(explorerTree.locator('.file-row[title="src"] [data-git-status="untracked"]')).toHaveText('U')
    await page.getByTestId('right-tab-git').click()
    await expect(page.getByTestId('git-toolbar')).toBeVisible()

    // Stage all and verify Staged also renders as a collapsible tree with src folder.
    await expect(page.getByTestId('git-view-toggle')).toHaveAttribute('title', 'View as tree')
    await page.getByTestId('git-view-toggle').click()
    await expect(page.getByTestId('git-view-toggle')).toHaveAttribute('title', 'View as list')
    const toolbarBeforeCommit = await page.getByTestId('git-toolbar').boundingBox()
    expect(toolbarBeforeCommit).not.toBeNull()
    await page.getByRole('button', { name: 'Stage all', exact: true }).click()
    await expect(page.getByTestId('git-toggle-changes')).toHaveAttribute('aria-expanded', 'true')
    const stagedToggle = page.getByTestId('git-toggle-staged')
    await expect(stagedToggle).toHaveAttribute('aria-expanded', 'false')
    await stagedToggle.click()
    await expect(page.getByTestId('git-file-staged-README.md')).toBeVisible({
      timeout: 15_000
    })
    const stagedSrcFolder = page.getByTestId('git-tree-folder-staged-src')
    await expect(stagedSrcFolder).toBeVisible()
    await stagedSrcFolder.click()
    await expect(page.getByTestId('git-file-staged-src/init.luau')).toHaveCount(0)
    await stagedSrcFolder.click()
    await expect(page.getByTestId('git-file-staged-src/init.luau')).toBeVisible()
    await page.getByLabel('Commit', { exact: true }).fill('Initial commit')
    await page.getByRole('button', { name: 'Commit staged changes' }).click()
    await expect(page.getByText('Working tree clean')).toBeVisible({ timeout: 20_000 })
    const commitToast = page
      .getByTestId('toast-host')
      .getByTestId('toast')
      .filter({ hasText: 'Commit created.' })
    await expect(commitToast).toBeVisible()
    await expect(page.locator('.git-banner')).toHaveCount(0)
    const toolbarDuringToast = await page.getByTestId('git-toolbar').boundingBox()
    expect(toolbarDuringToast?.y).toBe(toolbarBeforeCommit?.y)
    await expect(commitToast).toHaveCount(0, { timeout: 7_000 })
    expect(rawGit(fixture.projectDir, ['log', '-1', '--format=%s']).trim()).toBe(
      'Initial commit'
    )

    // History shows the commit graph and clicking opens patch details in Quick Diff modal.
    await page.getByRole('tab', { name: 'History' }).click()
    const commitRows = page.getByTestId('commit-row')
    await expect(commitRows.first()).toContainText('Initial commit', { timeout: 15_000 })
    await commitRows.first().click()
    await expect(quickDiff).toBeVisible()
    await expect(quickDiff.getByTestId('commit-detail')).toContainText('Initial commit')
    await expect(quickDiff.getByTestId('commit-patch')).toContainText('README.md')
    await expect(page.locator('.commit-graph').first()).toBeVisible()

    // Ctrl+W closes the open commit detail modal.
    await page.keyboard.press('Control+w')
    await expect(quickDiff).toHaveCount(0)

    // Orca-style Graph view with branch filter, graph lanes, and commit detail panel.
    await page.getByRole('tab', { name: 'Graph' }).click()
    const graphModal = page.getByTestId('git-graph-modal')
    await expect(graphModal).toBeVisible()
    await expect(graphModal.getByTestId('git-graph-branch-filter')).toHaveValue('all')
    const graphRows = graphModal.getByTestId('graph-commit-row')
    await expect(graphRows.first()).toContainText('Initial commit')
    await expect(graphRows.first().locator('.commit-graph')).toBeVisible()
    await graphRows.first().click()
    await expect(graphModal.getByTestId('git-graph-detail')).toContainText('Initial commit')
    await expect(graphModal.getByTestId('git-graph-detail')).toContainText('README.md')
    await graphModal.getByTestId('graph-open-diff').click()
    await expect(quickDiff).toBeVisible()
    await expect(quickDiff.getByTestId('commit-detail')).toContainText('Initial commit')
    await page.keyboard.press('Escape')
    await expect(quickDiff).toHaveCount(0)

    // Create and switch to a feature branch, then commit on it.
    await page.getByRole('tab', { name: 'Branches' }).click()
    await page.getByLabel('New branch', { exact: true }).fill('feature/demo')
    await page.getByRole('button', { name: 'Create branch' }).click()
    await expect(page.getByTestId('current-branch')).toContainText('feature/demo', {
      timeout: 15_000
    })
    await expect(page.getByTestId('branch-row-feature/demo')).toBeVisible()

    writeFileSync(path.join(fixture.projectDir, 'feature.txt'), 'feature work\n')
    await page.getByRole('tab', { name: /Changes/ }).click()
    await page.getByRole('button', { name: 'Refresh Git' }).click()
    await expect(page.getByTestId('git-file-unstaged-feature.txt')).toBeVisible({
      timeout: 15_000
    })
    await page.getByLabel('Commit', { exact: true }).fill('Feature work')
    const featureRow = page.getByTestId('git-file-unstaged-feature.txt')
    await featureRow.hover()
    await featureRow.getByRole('button', { name: 'Stage feature.txt' }).click()
    await expect(page.getByTestId('git-file-staged-feature.txt')).toBeVisible({
      timeout: 15_000
    })
    await page.getByRole('button', { name: 'Commit staged changes' }).click()
    await expect(page.getByText('Working tree clean')).toBeVisible({ timeout: 20_000 })
    expect(rawGit(fixture.projectDir, ['log', '-1', '--format=%s']).trim()).toBe(
      'Feature work'
    )

    // Switch back to the base branch.
    await page.getByRole('tab', { name: 'Branches' }).click()
    await page
      .getByTestId(`branch-row-${baseBranch}`)
      .getByRole('button', { name: 'Switch' })
      .click()
    await expect(page.getByTestId('current-branch')).toContainText(baseBranch, {
      timeout: 15_000
    })

    // Deleting an unmerged branch is refused and surfaced.
    await clickAndAcceptDialog(
      page,
      page.getByRole('button', { name: 'Delete branch feature/demo' }),
      'git branch -d'
    )
    await expect(page.getByRole('alert').filter({ hasText: /not fully merged/i })).toBeVisible({
      timeout: 15_000
    })
    await expect(page.getByTestId('branch-row-feature/demo')).toBeVisible()

    // A merged branch deletes successfully after confirmation.
    await page.getByLabel('New branch', { exact: true }).fill('merged-branch')
    await page.getByLabel('Switch to the new branch').uncheck()
    await page.getByRole('button', { name: 'Create branch' }).click()
    await expect(page.getByTestId('branch-row-merged-branch')).toBeVisible({
      timeout: 15_000
    })
    await expect(page.getByTestId(`branch-row-${baseBranch}`)).toContainText('Current')
    await clickAndAcceptDialog(
      page,
      page.getByRole('button', { name: 'Delete branch merged-branch' }),
      'Delete branch "merged-branch"'
    )
    await expect(page.getByTestId('branch-row-merged-branch')).toHaveCount(0, {
      timeout: 15_000
    })

    // History includes both commits, refs, and the selected commit patch.
    await page.getByRole('tab', { name: 'History' }).click()
    await expect(commitRows).toHaveCount(2, { timeout: 15_000 })
    await expect(page.getByTestId('commit-list')).toContainText('Feature work')
    const initialRow = commitRows.filter({ hasText: 'Initial commit' })
    await expect(initialRow).toContainText(baseBranch)
    await expect(commitRows.filter({ hasText: 'Feature work' })).toContainText('feature/demo')
    await initialRow.click()
    await expect(quickDiff).toBeVisible()
    await expect(quickDiff.getByTestId('commit-detail')).toContainText('Initial commit')
    await expect(quickDiff.getByTestId('commit-patch')).toContainText('README.md')
    await page.keyboard.press('Escape')
    await expect(quickDiff).toHaveCount(0)

    // Untracked image files open in the built-in media player instead of Diff.
    writeFileSync(
      path.join(fixture.projectDir, 'diff-preview.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      )
    )
    await page.getByRole('tab', { name: 'Changes' }).click()
    await page.getByRole('button', { name: 'Refresh Git' }).click()
    const pngRow = page.getByTestId('git-file-unstaged-diff-preview.png')
    await expect(pngRow).toBeVisible({ timeout: 15_000 })
    await pngRow.locator('.git-file__path').click()
    const mediaPreview = page.getByTestId('media-preview-modal')
    await expect(mediaPreview).toBeVisible({ timeout: 15_000 })
    await expect(mediaPreview.getByTestId('media-preview-stage').locator('img')).toBeVisible()
    await expect(mediaPreview).not.toContainText('preview unavailable')
    await page.keyboard.press('Escape')
    await expect(mediaPreview).toHaveCount(0)

    // The same media player opens from file clicks in the Explorer tree.
    await page.getByTestId('right-tab-explorer').click()
    const explorerMediaRow = page
      .getByLabel('Project files')
      .getByRole('tree', { name: 'Files' })
      .locator('.file-row[title="diff-preview.png"]')
    await expect(explorerMediaRow).toBeVisible()
    await explorerMediaRow.click()
    await expect(mediaPreview).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('media-preview-close').click()
    await expect(mediaPreview).toHaveCount(0)

    // Initializing Git in the Git pane updates the Starter card badge.
    await page.getByTestId('project-switcher').click()
    await page.getByTestId('switch-to-starter').click()
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible()
    const projectCard = page.getByTestId('project-card').filter({ hasText: fixture.projectName })
    await expect(projectCard).toBeVisible()
    await expect(projectCard).toContainText('Git')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('adds a remote, pushes, fetches, pulls fast-forward, and removes a remote with confirmation', async () => {
  test.setTimeout(90_000)
  const fixture = createFixture({
    repo: true,
    files: { 'README.md': 'local v1\n' }
  })
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    const barePath = path.join(fixture.tempRoot, 'origin.git')
    mkdirSync(barePath)
    rawGit(barePath, ['init', '--bare', '-b', 'main'])
    seedCommit(fixture.projectDir, 'Initial commit')

    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await openGitView(page)
    await expect(page.getByTestId('git-toolbar')).toBeVisible({ timeout: 20_000 })

    // Pull is disabled before an upstream exists.
    await expect(page.getByRole('button', { name: 'Pull', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Push', exact: true })).toBeDisabled()

    await page.getByRole('tab', { name: 'Remotes' }).click()
    await page.getByLabel('Remote name').fill('origin')
    await page.getByLabel('Remote URL').fill(barePath)
    await page.getByRole('button', { name: 'Add remote' }).click()
    await expect(page.getByTestId('remote-row-origin')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('remote-row-origin')).toContainText(barePath)

    await page.getByRole('button', { name: 'Push', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Push', exact: true })).toBeEnabled({
      timeout: 25_000
    })
    await expect(page.getByRole('button', { name: 'Pull', exact: true })).toBeEnabled({
      timeout: 15_000
    })
    expect(rawGit(barePath, ['rev-parse', '--verify', 'main']).trim()).toMatch(/^[0-9a-f]{40}$/)

    // Advance the remote from another clone, then fetch and pull via the UI.
    const cloneDir = path.join(fixture.tempRoot, 'clone')
    rawGit(fixture.tempRoot, ['clone', barePath, cloneDir])
    rawGit(cloneDir, ['config', 'user.name', 'Other User'])
    rawGit(cloneDir, ['config', 'user.email', 'other@example.com'])
    writeFileSync(path.join(cloneDir, 'README.md'), 'remote v2\n')
    rawGit(cloneDir, ['add', '-A'])
    rawGit(cloneDir, ['commit', '-m', 'Remote update'])
    rawGit(cloneDir, ['push', 'origin', 'main'])

    await page.getByRole('button', { name: 'Fetch', exact: true }).click()
    await expect(page.getByTestId('git-toolbar')).toContainText('↓1', { timeout: 25_000 })
    const pullButton = page.getByRole('button', { name: 'Pull', exact: true })
    await expect(pullButton).toBeEnabled()
    await pullButton.click()
    await expect(page.getByTestId('git-toolbar')).not.toContainText('↓1', {
      timeout: 25_000
    })
    expect(
      readFileSync(path.join(fixture.projectDir, 'README.md'), 'utf8').replace(/\r\n/g, '\n')
    ).toBe('remote v2\n')

    // Removing a remote requires confirmation.
    await page.getByRole('tab', { name: 'Remotes' }).click()
    await clickAndAcceptDialog(
      page,
      page.getByRole('button', { name: 'Remove remote origin' }),
      'Remove remote "origin"'
    )
    await expect(page.getByTestId('remote-row-origin')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByTestId('remotes-empty')).toBeVisible()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('surfaces merge conflicts and completes the merge after resolving and staging', async () => {
  test.setTimeout(90_000)
  const fixture = createFixture({
    repo: true,
    files: { 'shared.txt': 'base\n' }
  })
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    seedCommit(fixture.projectDir, 'Base')
    rawGit(fixture.projectDir, ['switch', '-c', 'feature'])
    writeFileSync(path.join(fixture.projectDir, 'shared.txt'), 'feature version\n')
    rawGit(fixture.projectDir, ['add', '-A'])
    rawGit(fixture.projectDir, ['commit', '-m', 'Feature change'])
    rawGit(fixture.projectDir, ['switch', 'main'])
    writeFileSync(path.join(fixture.projectDir, 'shared.txt'), 'main version\n')
    rawGit(fixture.projectDir, ['add', '-A'])
    rawGit(fixture.projectDir, ['commit', '-m', 'Main change'])
    let conflicted = false
    try {
      rawGit(fixture.projectDir, ['merge', 'feature'])
    } catch {
      conflicted = true
    }
    expect(conflicted).toBe(true)

    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await openGitView(page)

    await expect(page.getByTestId('git-operation-banner')).toContainText('Merge', {
      timeout: 20_000
    })
    await expect(page.getByTestId('git-conflict-banner')).toContainText('1 conflict')
    const conflictRow = page.getByTestId('git-file-unstaged-shared.txt')
    await expect(conflictRow.getByLabel('Conflicted')).toBeVisible()
    const commitButton = page.getByRole('button', { name: 'Commit staged changes' })
    await page.getByLabel('Commit', { exact: true }).fill('Resolve merge conflict')
    await expect(commitButton).toBeDisabled()

    writeFileSync(path.join(fixture.projectDir, 'shared.txt'), 'resolved version\n')
    await conflictRow.getByRole('button', { name: 'Mark resolved shared.txt' }).click()
    const conflictStagedToggle = page.getByTestId('git-toggle-staged')
    await expect(conflictStagedToggle).toHaveAttribute('aria-expanded', 'false')
    await conflictStagedToggle.click()
    await expect(page.getByTestId('git-file-staged-shared.txt')).toBeVisible({
      timeout: 15_000
    })
    await expect(page.getByTestId('git-conflict-banner')).toHaveCount(0)
    await expect(commitButton).toBeEnabled()
    await commitButton.click()
    await expect(page.getByText('Working tree clean')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('git-operation-banner')).toHaveCount(0)

    const parents = rawGit(fixture.projectDir, ['rev-list', '--parents', '-n', '1', 'HEAD'])
      .trim()
      .split(/\s+/)
    expect(parents).toHaveLength(3)
    expect(readFileSync(path.join(fixture.projectDir, 'shared.txt'), 'utf8')).toContain(
      'resolved version'
    )
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('publishes a repository and creates a pull request through GitHub CLI with confirmations', async () => {
  test.setTimeout(120_000)
  const fixture = createFixture({
    repo: true,
    files: { 'README.md': '# Demo\n' }
  })
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    seedCommit(fixture.projectDir, 'Initial commit')
    const fakeBin = path.join(fixture.tempRoot, 'fake-gh-bin')
    mkdirSync(fakeBin, { recursive: true })
    const barePath = path.join(fixture.tempRoot, 'fake-github.git')
    mkdirSync(barePath)
    rawGit(barePath, ['init', '--bare', '-b', 'main'])
    const logPath = path.join(fixture.tempRoot, 'fake-gh.log')
    const ghScript = path.join(fakeBin, 'fake-gh.mjs')
    writeFileSync(
      ghScript,
      `import { appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n')
if (args[0] === '--version') { console.log('gh version 2.99.0 (fake)'); process.exit(0) }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log('github.com\\n  ✓ Logged in to github.com account testuser (keyring)')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'view') {
  console.log(JSON.stringify({ defaultBranchRef: { name: 'main' }, nameWithOwner: 'testuser/demo-fake', url: 'https://github.com/testuser/demo-fake' }))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'list') { console.log('[]'); process.exit(0) }
if (args[0] === 'pr' && args[1] === 'create') {
  const repoIndex = args.indexOf('--repo')
  const repo = repoIndex >= 0 ? args[repoIndex + 1] : 'testuser/demo-fake'
  console.log('https://github.com/' + repo + '/pull/17')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'create') {
  const name = args[2]
  const bare = process.env.FAKE_GH_BARE
  const url = 'https://github.com/testuser/' + name + '.git'
  execFileSync('git', ['remote', 'add', 'origin', url], { cwd: process.cwd(), stdio: 'ignore' })
  execFileSync('git', ['config', 'url.' + bare.replace(/\\\\/g, '/') + '.pushInsteadOf', url], { cwd: process.cwd(), stdio: 'ignore' })
  execFileSync('git', ['push', '--set-upstream', 'origin', 'main'], { cwd: process.cwd(), stdio: 'ignore' })
  console.log('https://github.com/testuser/' + name)
  process.exit(0)
}
console.error('unexpected gh args: ' + args.join(' '))
process.exit(1)
`
    )
    const fakeGhLauncher =
      process.platform === 'win32' ? path.join(fakeBin, 'gh.cmd') : path.join(fakeBin, 'gh')
    if (process.platform === 'win32') {
      writeFileSync(
        fakeGhLauncher,
        `@echo off\r\n"${process.execPath}" "${ghScript}" %*\r\n`
      )
    } else {
      writeFileSync(
        fakeGhLauncher,
        `#!/bin/sh\nexec "${process.execPath}" "${ghScript}" "$@"\n`
      )
      chmodSync(fakeGhLauncher, 0o755)
    }

    const pathKey =
      Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    ;({ app, page } = await launchApp(fixture.userDataDir, {
      ROBLUE_GH_PATH: fakeGhLauncher,
      FAKE_GH_LOG: logPath,
      FAKE_GH_BARE: barePath,
      [pathKey]: `${fakeBin}${path.delimiter}${process.env[pathKey] ?? ''}`
    }))
    await addProject(app, page, fixture)
    await openGitView(page)
    await expect(page.getByTestId('git-toolbar')).toBeVisible({ timeout: 20_000 })

    await page.getByRole('tab', { name: 'GitHub' }).click()
    await expect(page.getByTestId('github-gh-status')).toContainText(
      'Signed in as @testuser',
      { timeout: 20_000 }
    )
    const oauthInputStyle = await page.getByLabel('GitHub OAuth Client ID').evaluate((el) => {
      const style = window.getComputedStyle(el)
      return { backgroundColor: style.backgroundColor, borderRadius: style.borderRadius }
    })
    expect(oauthInputStyle.backgroundColor).not.toBe('rgb(255, 255, 255)')
    expect(parseFloat(oauthInputStyle.borderRadius)).toBeGreaterThan(0)
    const publishForm = page.getByTestId('github-publish-form')
    await expect(publishForm).toBeVisible()
    await page.getByLabel('Repository name').fill('demo-fake')
    await page.getByLabel('Description').fill('Demo repository')
    await clickAndAcceptDialog(
      page,
      publishForm.getByRole('button', { name: 'Publish to GitHub' }),
      'Create private repo "demo-fake"'
    )
    const githubRepo = page.getByTestId('github-repo')
    await expect(githubRepo).toBeVisible({ timeout: 30_000 })
    await expect(githubRepo).toContainText('testuser/demo-fake')
    expect(rawGit(fixture.projectDir, ['remote', 'get-url', 'origin']).trim()).toBe(
      'https://github.com/testuser/demo-fake.git'
    )
    expect(rawGit(barePath, ['rev-parse', '--verify', 'main']).trim()).toMatch(/^[0-9a-f]{40}$/)

    // Create and switch to a feature branch, then create a PR via fake gh.
    await page.getByRole('tab', { name: 'Branches' }).click()
    await page.getByLabel('New branch', { exact: true }).fill('feature/pr-flow')
    await page.getByRole('button', { name: 'Create branch' }).click()
    await expect(page.getByTestId('current-branch')).toContainText('feature/pr-flow', {
      timeout: 20_000
    })

    await page.getByRole('tab', { name: 'GitHub' }).click()
    await expect(page.getByTestId('github-repo')).toBeVisible({ timeout: 20_000 })
    await clickAndAcceptDialog(
      page,
      page.getByTestId('create-pr-button'),
      'Push branch "feature/pr-flow" to origin'
    )
    const prResult = page.getByTestId('pr-result')
    await expect(prResult).toBeVisible({ timeout: 30_000 })
    await expect(prResult).toContainText('testuser/demo-fake/pull/17')
    await expect(prResult).toContainText('#17')

    const logContent = readFileSync(logPath, 'utf8')
    expect(logContent).toContain('"repo","create","demo-fake"')
    expect(logContent).toContain(
      '"pr","create","--repo","testuser/demo-fake","--base","main","--head","feature/pr-flow","--fill"'
    )
    expect(rawGit(barePath, ['branch', '--list'])).toContain('feature/pr-flow')
    expect(existsSync(logPath)).toBe(true)
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
