import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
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
}

function createFixture(): Fixture {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-chat-e2e-'))
  const userDataDir = path.join(tempRoot, 'user-data')
  const projectName = 'Neon Runners'
  const projectDir = path.join(tempRoot, projectName)
  mkdirSync(path.join(projectDir, '.git'), { recursive: true })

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

  return { tempRoot, userDataDir, projectDir, projectName, launcher }
}

async function launchApp(userDataDir: string): Promise<{ app: ElectronApplication; page: Page }> {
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

async function addProject(app: ElectronApplication, page: Page, fixture: Fixture): Promise<void> {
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

async function configureMockAgent(page: Page, fixture: Fixture): Promise<void> {
  await page.getByTestId('topbar-settings').click()
  await page.getByTestId('settings-tab-agents').click()
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  const input = page.getByLabel('Custom launcher path (optional)')
  await input.fill(fixture.launcher)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(
    page.getByTestId('active-agent-details').getByText('1.2.3', { exact: true })
  ).toBeVisible({ timeout: 15_000 })
}

async function openChatView(page: Page): Promise<void> {
  await page.getByTestId('tab-workspace').click()
  await expect(page.getByTestId('workspace-view')).toBeVisible()
}

async function reopenFirstProjectFromStarter(page: Page): Promise<void> {
  await page.getByTestId('project-card').first().click()
  await expect(page.getByTestId('workspace-view')).toBeVisible()
}

async function createNewChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New chat' }).first().click()
  const textarea = page.getByLabel('Message DeepSeek Harness')
  await expect(textarea).toBeEnabled()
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

test('chats with an ACP agent, approves tool permission, and persists the transcript after relaunch', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await configureMockAgent(page, fixture)
    await openChatView(page)

    await expect(page.getByRole('heading', { name: 'Start a chat' })).toBeVisible()
    await createNewChat(page)

    const textarea = page.getByLabel('Message DeepSeek Harness')
    await expect(page.getByText('What are we building?')).toBeVisible()
    await textarea.fill('hello agent')
    await page.getByRole('button', { name: 'Send' }).click()

    const timeline = page.getByTestId('chat-timeline')
    await expect(timeline.getByText('hello agent')).toBeVisible()
    await expect(timeline.getByText('Run test command').first()).toBeVisible()
    await expect(timeline.getByText('Permission required')).toBeVisible()
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Working')

    await timeline.getByRole('button', { name: 'Allow once' }).click()
    await expect(timeline.getByText('Allowed!')).toBeVisible({ timeout: 15_000 })
    await expect(timeline.getByText('Reading...')).toBeVisible()
    await expect(timeline.getByText('Selected:')).toBeVisible()
    await expect(
      page.locator('.chat-tool').filter({ hasText: 'Run test command' }).getByText('Completed')
    ).toBeVisible()
    await expect(textarea).toBeEnabled()
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')
    await expect(page.locator('.chat-session__title').first()).toContainText('hello agent')

    // Leaving and re-entering Workspace should resubscribe cleanly and restore the
    // live session transcript from the main process.
    await page.getByTestId('project-switcher').click()
    await page.getByTestId('switch-to-starter').click()
    await expect(page.getByTestId('starter-view')).toBeVisible()
    await reopenFirstProjectFromStarter(page)
    await expect(page.getByTestId('chat-timeline').getByText('Allowed!')).toBeVisible()

    await app.close()
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await reopenFirstProjectFromStarter(page)

    await expect(page.locator('.chat-session__title').first()).toContainText('hello agent')
    const persistedTimeline = page.getByTestId('chat-timeline')
    await expect(persistedTimeline.getByText('hello agent')).toBeVisible()
    await expect(persistedTimeline.getByText('Run test command').first()).toBeVisible()
    await expect(persistedTimeline.getByText('Allowed!')).toBeVisible()
    await expect(page.locator('.chat-history-banner')).toHaveCount(0)
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Saved')
    await expect(page.getByLabel('Message DeepSeek Harness')).toBeEnabled()
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})

test('rejects permission and cancels an in-flight turn from the chat composer', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await configureMockAgent(page, fixture)
    await openChatView(page)
    await createNewChat(page)

    const timeline = page.getByTestId('chat-timeline')
    const textarea = page.getByLabel('Message DeepSeek Harness')

    await textarea.fill('run command')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(timeline.getByText('Permission required')).toBeVisible()
    await timeline.getByRole('button', { name: 'Reject' }).click()
    await expect(timeline.getByText('Rejected.')).toBeVisible({ timeout: 15_000 })
    await expect(
      page.locator('.chat-tool').filter({ hasText: 'Run test command' }).getByText('Failed')
    ).toBeVisible()
    await expect(timeline.getByRole('button', { name: 'Reject' })).toHaveCount(0)
    await expect(textarea).toBeEnabled()

    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('slow task')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(timeline.getByText('Working')).toBeVisible()
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Working')

    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(textarea).toBeEnabled({ timeout: 15_000 })
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')
    await expect(timeline.getByText('Working')).toBeVisible()
    await expect(page.locator('.chat-error-part')).toHaveCount(0)

    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('markdown sample')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(timeline.locator('strong', { hasText: 'Bold' })).toBeVisible()
    await expect(timeline.locator('code', { hasText: 'inline' })).toBeVisible()
    await expect(timeline.locator('pre code').first()).toContainText('print("hi")')
    await expect(page.getByTestId('chat-scroll-bottom')).toHaveCount(0)
    await expect(textarea).toBeEnabled()

    // Ephemeral draft New chat: does not create a sidebar row until first send,
    // disappears when switching sessions, and Ctrl+W closes draft or active chat.
    const sessionsList = page.getByTestId('chat-sessions-list')
    const initialCount = await sessionsList.locator('.chat-session-wrap').count()
    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.focus()
    const focusStyle = await textarea.evaluate((el) => {
      const style = window.getComputedStyle(el)
      return { boxShadow: style.boxShadow, borderTopWidth: style.borderTopWidth }
    })
    expect(focusStyle).toEqual({ boxShadow: 'none', borderTopWidth: '0px' })
    await expect(page.getByText('What are we building?')).toBeVisible()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount)

    // Clicking an existing session discards the draft with zero leftover rows.
    await sessionsList.locator('.chat-session').first().click()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount)
    await expect(page.getByText('What are we building?')).toHaveCount(0)

    // Ctrl+W closes a draft New chat to the Empty Chat Screen.
    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(page.getByText('What are we building?')).toBeVisible()
    await page.keyboard.press('Control+w')
    await expect(page.getByTestId('chat-empty-state')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Start a chat' })).toBeVisible()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount)

    // Ctrl+W closes an open session without deleting it from history.
    await sessionsList.locator('.chat-session').first().click()
    await expect(timeline).toBeVisible()
    await page.keyboard.press('Control+w')
    await expect(page.getByTestId('chat-empty-state')).toBeVisible()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount)

    // Sending a message from a draft promotes it into a real session row.
    await page.getByTestId('chat-empty-state').getByRole('button', { name: 'New chat' }).click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('draft to saved')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount + 1, {
      timeout: 15_000
    })
    await timeline.getByRole('button', { name: 'Allow once' }).click()
    await expect(timeline.getByText('Allowed!')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')

    const emptyRow = sessionsList
      .locator('.chat-session-wrap')
      .filter({ hasText: 'draft to saved' })
    await emptyRow.hover()
    await emptyRow.locator('.chat-session__more').click()
    const sessionMenu = page.getByTestId('chat-session-menu')
    await expect(sessionMenu).toBeVisible()
    await expect(sessionMenu.getByRole('menuitem', { name: 'Close chat' })).toHaveCount(0)
    await sessionMenu.getByRole('menuitem', { name: 'Rename' }).click()
    const renameInput = sessionsList.getByLabel('Chat title')
    await expect(renameInput).toBeVisible()
    await renameInput.fill('Renamed chat')
    await renameInput.press('Enter')
    await expect(sessionsList).toContainText('Renamed chat', { timeout: 15_000 })

    const renamedRow = sessionsList.locator('.chat-session-wrap').filter({ hasText: 'Renamed chat' })
    await renamedRow.hover()
    await renamedRow.locator('.chat-session__more').click()
    await page.getByTestId('chat-session-menu').getByRole('menuitem', { name: 'Pin' }).click()
    await expect(renamedRow).toContainText('Pinned', { timeout: 15_000 })

    await renamedRow.hover()
    await renamedRow.locator('.chat-session__more').click()
    const deleteMenuItem = page
      .getByTestId('chat-session-menu')
      .getByRole('menuitem', { name: 'Delete chat' })
    await deleteMenuItem.click()
    const deleteDialog = page.getByTestId('confirm-dialog')
    await expect(deleteDialog).toBeVisible()
    await expect(deleteDialog).toHaveAttribute('role', 'alertdialog')
    await expect(deleteDialog).toContainText('Delete this chat?')
    await deleteDialog.getByTestId('confirm-dialog-cancel').click()
    await expect(deleteDialog).toHaveCount(0)
    await expect(renamedRow).toBeVisible()

    await renamedRow.hover()
    await renamedRow.locator('.chat-session__more').click()
    await clickAndAcceptDialog(
      page,
      page.getByTestId('chat-session-menu').getByRole('menuitem', { name: 'Delete chat' }),
      'Delete this chat?'
    )
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount, {
      timeout: 15_000
    })
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})

test('selects omp as the active agent, authenticates it, and uses it for new chats', async () => {
  const fixture = createFixture()
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)

    await page.getByTestId('topbar-settings').click()
    await page.getByTestId('settings-tab-agents').click()
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    const ompChoice = page.getByTestId('agent-choice-omp')
    await expect(ompChoice).toBeVisible()
    await ompChoice.getByRole('radio').check()

    const details = page.getByTestId('active-agent-details')
    await expect(details.getByRole('heading', { name: 'omp' })).toBeVisible()
    await details.getByLabel('Custom launcher path (optional)').fill(fixture.launcher)
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(details.getByText('1.2.3', { exact: true })).toBeVisible({
      timeout: 15_000
    })

    // The omp probe exercises the automatic "agent" auth method before session/new.
    await page.getByRole('button', { name: 'Test ACP connection' }).click()
    const probe = page.getByTestId('probe-result')
    await expect(probe).toBeVisible({ timeout: 20_000 })
    await expect(probe).toContainText('Connected')
    await expect(probe).toContainText('Mock Agent')
    await expect(probe).toContainText('ACP v1')

    await openChatView(page)
    const agentSelect = page.getByRole('combobox', { name: 'Agent for new chats' })
    await expect(agentSelect).toHaveValue('omp')

    await page.getByRole('button', { name: 'New chat' }).first().click()
    const textarea = page.getByLabel('Message omp')
    await expect(textarea).toBeEnabled()
    await expect(page.locator('.chat-welcome')).toContainText('Ask omp')
    await textarea.fill('hello from omp')
    await page.getByRole('button', { name: 'Send' }).click()

    const timeline = page.getByTestId('chat-timeline')
    await expect(timeline.getByText('hello from omp')).toBeVisible()
    await timeline.getByRole('button', { name: 'Allow once' }).click()
    await expect(timeline.getByText('Allowed!')).toBeVisible({ timeout: 20_000 })
    await expect(textarea).toBeEnabled()
    await expect(page.getByRole('combobox', { name: 'Agent for new chats' })).toHaveValue('omp')

    await app.close()
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await reopenFirstProjectFromStarter(page)
    await expect(page.getByRole('combobox', { name: 'Agent for new chats' })).toHaveValue(
      'omp'
    )
    await expect(page.getByTestId('chat-timeline').getByText('Allowed!')).toBeVisible()
    const resumedInput = page.getByLabel('Message omp')
    await expect(resumedInput).toBeEnabled()
    await resumedInput.fill('follow up after relaunch')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByTestId('chat-timeline').getByText('follow up after relaunch')).toBeVisible({
      timeout: 15_000
    })
    await page.getByTestId('chat-timeline').getByRole('button', { name: 'Allow once' }).click()
    await expect(page.getByTestId('chat-timeline').getByText('Allowed!')).toHaveCount(2, {
      timeout: 20_000
    })
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})

test('opens AGENTS.md in the Code view from Chat guidance', async () => {
  const fixture = createFixture()
  writeFileSync(path.join(fixture.projectDir, 'AGENTS.md'), '# Guidance\nUse Luau.\n')
  writeFileSync(path.join(fixture.projectDir, 'notes.luau'), 'local notes = true\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null

  try {
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await addProject(app, page, fixture)
    await openChatView(page)

    // Verify icon buttons have zero UA padding and select controls use the dark theme.
    const kitsBtnPadding = await page
      .getByTestId('open-kits-btn')
      .evaluate((el) => window.getComputedStyle(el).padding)
    expect(kitsBtnPadding).toBe('0px')
    const agentSelectBg = await page
      .getByRole('combobox', { name: 'Agent for new chats' })
      .evaluate((el) => window.getComputedStyle(el).backgroundColor)
    expect(agentSelectBg).not.toBe('rgb(255, 255, 255)')

    // Guidance, Playbook, and Audit live in one mutually-exclusive tabbed modal.
    await page.getByRole('button', { name: 'Guidance', exact: true }).click()
    const toolsDialog = page.getByTestId('chat-tools-dialog')
    await expect(toolsDialog).toBeVisible()
    await expect(toolsDialog.getByLabel('Project guidance')).toContainText('Use Luau.')
    await toolsDialog.getByTestId('chat-tools-tab-playbook').click()
    await expect(toolsDialog.getByTestId('chat-playbook-panel')).toBeVisible()
    await expect(toolsDialog.getByLabel('Project guidance')).toHaveCount(0)
    await toolsDialog.getByTestId('chat-tools-tab-audit').click()
    await expect(toolsDialog.getByTestId('permission-audit-panel')).toBeVisible()
    await expect(toolsDialog.getByTestId('chat-playbook-panel')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(toolsDialog).toHaveCount(0)

    await page.getByRole('button', { name: 'Guidance', exact: true }).click()
    await expect(toolsDialog).toBeVisible()
    const guidance = toolsDialog.getByLabel('Project guidance')
    await expect(guidance).toContainText('Use Luau.')
    await guidance.getByRole('button', { name: 'Edit in Code', exact: true }).click()
    await expect(toolsDialog).toHaveCount(0)

    await expect(page.getByTestId('workspace-view')).toBeVisible()
    await expect(page.locator('.editor-filebar')).toContainText('AGENTS.md')
    const monaco = page.locator('.monaco-editor').first()
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('Use Luau.', {
      timeout: 10_000
    })

    // The cross-view request is one-shot and open tabs survive tab switches.
    const tree = page.getByLabel('Project files').getByRole('tree', { name: 'Files' })
    await tree.locator('.file-row[title="notes.luau"]').click()
    await expect(page.locator('.editor-filebar')).toContainText('notes.luau')
    await page.getByTestId('tab-assets').click()
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('tab-workspace').click()
    await expect(page.locator('.editor-filebar')).toContainText('notes.luau')

    // Requesting the same path again still opens it cleanly.
    await page.getByTestId('center-tab-chat').click()
    await page.getByRole('button', { name: 'Guidance', exact: true }).click()
    const reopenedGuidance = page.getByLabel('Project guidance')
    await expect(reopenedGuidance).toContainText('Use Luau.')
    await reopenedGuidance.getByRole('button', { name: 'Edit in Code', exact: true }).click()
    await expect(page.locator('.editor-filebar')).toContainText('AGENTS.md')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
