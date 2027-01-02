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
    await expect(page.getByTestId('statusbar-agent')).toHaveCount(0)
    await expect(timeline.locator('.chat-msg--agent .chat-msg__avatar')).toHaveCount(0)
    await expect(timeline.getByTestId('chat-tool-chain').first()).toBeVisible()

    // StatusBar version button opens inline update popover without opening Settings.
    const versionBtn = page.getByTestId('statusbar-version')
    await expect(versionBtn).toBeVisible()
    await versionBtn.click()
    const updatePopover = page.getByTestId('statusbar-update-popover')
    await expect(updatePopover).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(updatePopover).toHaveCount(0)

    await timeline.getByRole('button', { name: 'Allow once' }).click()
    await expect(timeline.getByText('Allowed!')).toBeVisible({ timeout: 15_000 })
    await expect(timeline.getByText('Reading...')).toBeVisible()
    await expect(timeline.getByText('Selected:')).toBeVisible()
    await expect(
      page.locator('.chat-tool').filter({ hasText: 'Run test command' }).getByText('Completed')
    ).toBeVisible()
    await expect(textarea).toBeEnabled()
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')
    await expect(page.locator('.chat-session__title').first()).toContainText(
      'Agent Greeting & Test',
      { timeout: 15_000 }
    )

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

    await expect(page.locator('.chat-session__title').first()).toContainText('Agent Greeting & Test')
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

    // Queue a follow-up while busy and edit it back into the composer.
    await textarea.fill('follow up draft')
    await textarea.press('Enter')
    await expect(page.getByTestId('queued-messages')).toContainText('follow up draft')
    const queuedDockBox = await page.getByTestId('chat-upper-dock').boundingBox()
    const composerBox = await page.locator('.chat-composer__box').boundingBox()
    expect(queuedDockBox).not.toBeNull()
    expect(composerBox).not.toBeNull()
    expect(Math.abs(queuedDockBox!.x - composerBox!.x)).toBeLessThanOrEqual(2)
    expect(Math.abs(queuedDockBox!.width - composerBox!.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(queuedDockBox!.y + queuedDockBox!.height - composerBox!.y)).toBeLessThanOrEqual(2)
    await page.getByTestId('queued-messages').getByRole('button', { name: 'Edit queued message' }).click()
    await expect(textarea).toHaveValue('follow up draft')
    await expect(page.getByTestId('queued-messages')).toHaveCount(0)
    await textarea.fill('')

    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(textarea).toBeEnabled({ timeout: 15_000 })
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')
    await expect(timeline.getByText('Working')).toBeVisible()
    await expect(page.locator('.chat-error-part')).toHaveCount(0)

    // Orca Tasks dock, floating background commands pill/drawer, and slash commands.
    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('tasks-and-bg')
    await page.getByRole('button', { name: 'Send' }).click()
    const tasksDock = page.getByTestId('chat-tasks-dock')
    await expect(tasksDock).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('chat-tasks-count')).toHaveText('2/3')
    await page.getByTestId('chat-tasks-toggle').click()
    const tasksList = page.getByTestId('chat-tasks-list')
    await expect(tasksList).toBeVisible()
    await expect(tasksList.locator('.chat-tasks-dock__item')).toHaveCount(3)
    await page.getByTestId('chat-tasks-toggle').click()
    await expect(tasksList).toHaveCount(0)

    const bgPill = page.getByTestId('chat-bg-commands-pill')
    await expect(bgPill).toBeVisible({ timeout: 15_000 })
    await expect(bgPill).toContainText('1 background command')
    await bgPill.click()
    const bgDrawer = page.getByTestId('chat-bg-commands-drawer')
    await expect(bgDrawer).toBeVisible()
    await expect(bgDrawer).toContainText('bg-ready', { timeout: 15_000 })
    await page.getByTestId('chat-bg-command-stop').click()
    await expect(bgPill).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByTestId('chat-tasks-count')).toHaveText('3/3', { timeout: 15_000 })
    await expect(textarea).toBeEnabled({ timeout: 15_000 })

    // Verify Orca-style composer popovers: Permission, Model & Context.
    await page.getByTestId('composer-permission-btn').click()
    const permPopover = page.getByTestId('composer-permission-popover')
    await expect(permPopover).toBeVisible()
    await expect(page.getByTestId('permission-option-ask')).toBeVisible()
    await expect(page.getByTestId('permission-option-full-auto')).toBeVisible()
    await expect(permPopover.locator('[role="menuitemradio"]')).toHaveCount(2)
    await expect(permPopover).toContainText('Ask for approval')
    await expect(permPopover).toContainText('Full access')
    await page.getByTestId('permission-option-full-auto').click()
    await expect(permPopover).toHaveCount(0)
    await expect(page.getByTestId('composer-permission-btn')).toHaveClass(/is-full-auto/)
    await page.getByTestId('composer-permission-btn').click()
    await page.getByTestId('permission-option-ask').click()

    await expect(page.getByTestId('composer-model-trigger').locator('[data-agent-brand]')).toBeVisible()
    await page.getByTestId('composer-model-trigger').click()
    const activeModelPopover = page.getByTestId('composer-model-popover')
    await expect(activeModelPopover).toBeVisible()
    await expect(page.getByTestId('model-picker-search')).toBeVisible()
    await expect(activeModelPopover.locator('[data-agent-brand]').first()).toBeVisible()
    // Browsing another agent on the rail switches the preview list without mutating the current session.
    const ompRailBtn = activeModelPopover.getByTestId('model-picker-agent-omp')
    if ((await ompRailBtn.count()) > 0) {
      await ompRailBtn.click()
      await expect(ompRailBtn).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('composer-model-trigger')).toHaveAttribute(
        'data-agent-id',
        'deepseek-harness'
      )
    }
    await page.keyboard.press('Escape')
    await expect(activeModelPopover).toHaveCount(0)

    await page.getByTestId('composer-context-btn').click()
    const contextPopover = page.getByTestId('composer-context-popover')
    await expect(contextPopover).toBeVisible()
    await expect(contextPopover).toContainText('Context')
    await page.keyboard.press('Escape')
    await expect(contextPopover).toHaveCount(0)

    // Slash command popover lists workspace commands (/diff) and agent commands (/explain).
    await textarea.fill('/')
    const slashPopover = page.getByTestId('slash-command-popover')
    await expect(slashPopover).toBeVisible()
    await expect(page.getByTestId('slash-command-item-diff')).toBeVisible()
    await expect(page.getByTestId('slash-command-item-explain')).toBeVisible()
    await page.getByTestId('slash-command-item-diff').click()
    await expect(page.getByTestId('quick-diff-modal')).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('quick-diff-modal')).toHaveCount(0)

    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('markdown sample')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(timeline.locator('strong', { hasText: 'Bold' })).toBeVisible()
    await expect(timeline.locator('code', { hasText: 'inline' })).toBeVisible()
    await expect(timeline.locator('pre code').first()).toContainText('print("hi")')
    await expect(page.getByTestId('chat-scroll-bottom')).toHaveCount(0)
    await expect(textarea).toBeEnabled()

    // Rich chat output: chained tool calls, inline local image lightbox, callout & file link.
    mkdirSync(path.join(fixture.projectDir, 'src'), { recursive: true })
    writeFileSync(path.join(fixture.projectDir, 'src', 'init.luau'), 'print("line 1")\nprint("line 2")\n')
    writeFileSync(
      path.join(fixture.projectDir, 'preview.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      )
    )
    await page.getByRole('button', { name: 'New chat' }).first().click()
    await expect(textarea).toBeEnabled()
    await textarea.fill('rich-media')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(timeline.getByTestId('chat-tool-chain').first()).toBeVisible({ timeout: 15_000 })
    await expect(timeline.locator('.chat-callout--tip')).toContainText('Press Edit to inspect')
    const toolImageBtn = timeline.getByTestId('tool-call-images').locator('button.chat-media-image__btn').first()
    await expect(toolImageBtn).toBeVisible({ timeout: 15_000 })
    await toolImageBtn.click()
    const lightbox = page.getByTestId('chat-media-lightbox')
    await expect(lightbox).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(lightbox).toHaveCount(0)

    const markdownImages = timeline.getByTestId('chat-media-image').locator('button.chat-media-image__btn')
    await expect(markdownImages).toHaveCount(3, { timeout: 15_000 })
    for (let i = 0; i < 3; i += 1) {
      await markdownImages.nth(i).click()
      await expect(lightbox).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(lightbox).toHaveCount(0)
    }
    await timeline.locator('button.chat-file-link', { hasText: 'init.luau' }).click()
    await expect(page.getByTestId('quick-editor-modal')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('quick-editor-modal').locator('.editor-filebar')).toContainText('src/init.luau')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('quick-editor-modal')).toHaveCount(0)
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
    // Paste a 1x1 PNG screenshot into the composer and verify Orca-style thumbnail renders.
    await textarea.evaluate((el) => {
      const bytes = Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
        (ch) => ch.charCodeAt(0)
      )
      const file = new File([bytes], 'paste.png', { type: 'image/png' })
      const dt = new DataTransfer()
      dt.items.add(file)
      const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      el.dispatchEvent(event)
    })
    await expect(page.getByTestId('composer-image-item')).toHaveCount(1)
    await expect(page.getByTestId('composer-image-list')).toContainText('#1')
    await textarea.fill('draft to saved')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(sessionsList.locator('.chat-session-wrap')).toHaveCount(initialCount + 1, {
      timeout: 15_000
    })
    await expect(timeline.getByTestId('user-message-images')).toBeVisible()
    await timeline.getByRole('button', { name: 'Allow once' }).click()
    await expect(timeline.getByText('Allowed!')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')

    // Inline Edit + Rewind & Restart replaces the edited user message cleanly.
    const sentUserMsg = timeline.locator('.chat-msg--user').filter({ hasText: 'draft to saved' })
    await sentUserMsg.hover()
    await sentUserMsg.getByRole('button', { name: 'Edit' }).click()
    const editCard = page.getByTestId('chat-msg-edit')
    await expect(editCard).toBeVisible()
    await editCard.getByTestId('chat-msg-edit-input').fill('markdown edited')
    await editCard.getByTestId('chat-edit-submit').click()
    await expect(timeline.locator('strong', { hasText: 'Bold' })).toBeVisible({ timeout: 15_000 })
    await expect(timeline.getByText('draft to saved')).toHaveCount(0)
    await expect(timeline.getByText('markdown edited')).toBeVisible()
    await expect(page.locator('.chat-panel__sub .pill').first()).toHaveText('Ready')

    const emptyRow = sessionsList
      .locator('.chat-session-wrap')
      .filter({ hasText: 'Markdown Formatting Guide' })
      .first()
    await expect(emptyRow).toBeVisible({ timeout: 15_000 })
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
    const modelTrigger = page.getByTestId('composer-model-trigger')
    await expect(modelTrigger).toHaveAttribute('data-agent-id', 'omp')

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
    await expect(page.getByTestId('composer-model-trigger')).toHaveAttribute('data-agent-id', 'omp')

    await app.close()
    ;({ app, page } = await launchApp(fixture.userDataDir))
    await reopenFirstProjectFromStarter(page)
    await expect(page.getByTestId('composer-model-trigger')).toHaveAttribute('data-agent-id', 'omp')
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

    // Verify icon buttons have zero UA padding and unified model popover uses the dark theme.
    const kitsBtnPadding = await page
      .getByTestId('open-kits-btn')
      .evaluate((el) => window.getComputedStyle(el).padding)
    expect(kitsBtnPadding).toBe('0px')
    await page.getByTestId('composer-model-trigger').click()
    const modelPopover = page.getByTestId('composer-model-popover')
    await expect(modelPopover).toBeVisible()
    await expect(page.getByTestId('model-picker-search')).toBeVisible()
    const modelPopoverBg = await modelPopover.evaluate(
      (el) => window.getComputedStyle(el).backgroundColor
    )
    expect(modelPopoverBg).not.toBe('rgb(255, 255, 255)')
    await page.keyboard.press('Escape')
    await expect(modelPopover).toHaveCount(0)

    // Chat header stays completely free of action chips; Context lives in the bottom status bar.
    await expect(page.locator('.chat-center-toolbar__chips')).toHaveCount(0)
    await expect(page.getByTestId('chat-mcp-indicator')).toHaveCount(0)
    await page.getByTestId('statusbar-context').click()
    const toolsDialog = page.getByTestId('chat-tools-dialog')
    await expect(toolsDialog).toBeVisible()
    await expect(toolsDialog.getByTestId('chat-playbook-panel')).toBeVisible()
    await toolsDialog.getByTestId('chat-tools-tab-guidance').click()
    await expect(toolsDialog.getByLabel('Project guidance')).toContainText('Use Luau.')
    await toolsDialog.getByTestId('chat-tools-tab-audit').click()
    await expect(toolsDialog.getByTestId('permission-audit-panel')).toBeVisible()
    await expect(toolsDialog.getByTestId('chat-playbook-panel')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(toolsDialog).toHaveCount(0)

    await page.getByTestId('statusbar-context').click()
    await expect(toolsDialog).toBeVisible()
    await toolsDialog.getByTestId('chat-tools-tab-guidance').click()
    const guidance = toolsDialog.getByLabel('Project guidance')
    await expect(guidance).toContainText('Use Luau.')
    await guidance.getByRole('button', { name: 'Edit in Code', exact: true }).click()
    await expect(toolsDialog).toHaveCount(0)

    await expect(page.getByTestId('workspace-view')).toBeVisible()
    const editorModal = page.getByTestId('quick-editor-modal')
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('AGENTS.md')
    const monaco = editorModal.locator('.monaco-editor').first()
    await expect(monaco).toBeVisible({ timeout: 15_000 })
    await expect(monaco.locator('.view-lines')).toContainText('Use Luau.', {
      timeout: 10_000
    })

    // Dismiss Quick Editor back to Chat, then reopen another file from Explorer.
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)

    const tree = page.getByLabel('Project files').getByRole('tree', { name: 'Files' })
    await tree.locator('.file-row[title="notes.luau"]').click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('notes.luau')
    // Clean AGENTS.md tab was closed when dismissing Quick Editor.
    await expect(editorModal.locator('.editor-tabs')).not.toContainText('AGENTS.md')
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)

    // Navigating away and back preserves open tabs when reopening Quick Editor.
    await page.getByTestId('tab-assets').click()
    await expect(page.getByTestId('assets-view')).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('tab-workspace').click()
    await tree.locator('.file-row[title="notes.luau"]').click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('notes.luau')
    await page.keyboard.press('Escape')
    await expect(editorModal).toHaveCount(0)

    // Context modal opens directly from Chat and re-opens AGENTS.md in Quick Editor.
    await page.getByTestId('statusbar-context').click()
    await expect(toolsDialog).toBeVisible()
    await toolsDialog.getByTestId('chat-tools-tab-guidance').click()
    const reopenedGuidance = toolsDialog.getByLabel('Project guidance')
    await expect(reopenedGuidance).toContainText('Use Luau.')
    await reopenedGuidance.getByRole('button', { name: 'Edit in Code', exact: true }).click()
    await expect(editorModal).toBeVisible()
    await expect(editorModal.locator('.editor-filebar')).toContainText('AGENTS.md')
  } finally {
    if (app) {
      await app.close().catch(() => undefined)
    }
    rmSync(fixture.tempRoot, { recursive: true, force: true })
  }
})
