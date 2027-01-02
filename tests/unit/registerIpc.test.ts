import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_IDS,
  IPC_CHANNELS,
  type ChatExportResult,
  type ChatSessionDetail,
  type ChatSessionSummary,
  type GitCloneResult,
  type GitStatusResult,
  type IpcResult,
  type PermissionAuditEntry,
  type Project,
  type ProjectChangesEntry,
  type ProjectEnvironmentStatus,
  type Settings,
  type StudioSaveScreenshotResult
} from '@shared/contracts'
import {
  registerIpcHandlers,
  type IpcServices
} from '../../src/main/ipc/registerIpc'

const electronMock = vi.hoisted(() => {
  const handlers = new Map<
    string,
    (...args: unknown[]) => Promise<unknown>
  >()
  const dialog = {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn(),
    showMessageBoxSync: vi.fn()
  }
  const shell = {
    openExternal: vi.fn(),
    openPath: vi.fn(),
    showItemInFolder: vi.fn()
  }
  const browserWindow = {
    getFocusedWindow: vi.fn(() => null),
    getAllWindows: vi.fn(() => [])
  }
  return { handlers, dialog, shell, browserWindow }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(
      (
        channel: string,
        handler: (...args: unknown[]) => Promise<unknown>
      ): void => {
        electronMock.handlers.set(channel, handler)
      }
    )
  },
  dialog: electronMock.dialog,
  shell: electronMock.shell,
  BrowserWindow: electronMock.browserWindow
}))

const FOLDER_PICKER_ERROR =
  'Folder must be selected using the native folder picker.'
const SHUTTING_DOWN_ERROR = 'Roblue is shutting down.'

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-1',
    name: 'Demo',
    path: '/tmp/demo',
    createdAt: '2024-01-01T00:00:00.000Z',
    lastOpenedAt: null,
    exists: true,
    isGitRepo: true,
    ...overrides
  }
}

const ENVIRONMENT_FEATURE_IDS: ProjectEnvironmentStatus['features'][number]['id'][] = [
  'packages',
  'code.format',
  'code.lint',
  'git',
  'github',
  'chat',
  'studio.rojo',
  'studio.playtest'
]

function makeEnvironmentStatus(
  overrides: Partial<ProjectEnvironmentStatus> = {}
): ProjectEnvironmentStatus {
  return {
    projectId: 'project-1',
    projectPath: '/tmp/demo',
    checkedAt: '2026-01-01T00:00:00.000Z',
    ready: true,
    summary: 'Project environment is ready.',
    requiredMissing: [],
    tools: [],
    features: ENVIRONMENT_FEATURE_IDS.map((id) => ({
      id,
      label: id,
      enabled: true,
      missingTools: [],
      message: null,
      guidance: []
    })),
    setup: { available: true, reason: null },
    ...overrides
  }
}

function makeEnvironmentStatusWithBlocked(
  blocked: Partial<
    Record<ProjectEnvironmentStatus['features'][number]['id'], string>
  >
): ProjectEnvironmentStatus {
  const base = makeEnvironmentStatus()
  return {
    ...base,
    ready: Object.keys(blocked).length === 0,
    features: base.features.map((feature) => {
      const message = blocked[feature.id]
      return message
        ? {
            ...feature,
            enabled: false,
            missingTools: ['rokit'],
            message,
            guidance: ['Run project setup']
          }
        : feature
    })
  }
}

function createServices() {
  const settings: Settings = {
    activeAgentId: AGENT_IDS.deepseekHarness,
    agentOverridePaths: {
      [AGENT_IDS.deepseekHarness]: '',
      [AGENT_IDS.omp]: ''
    },
    activeProjectId: '',
    desktopNotifications: true,
    autoCheckUpdates: true,
    defaultPermissionMode: 'ask',
    uiDensity: 'comfortable',
    editorFontSize: 13,
    startupView: 'projects',
    themeMode: 'dark',
    customAgents: [],
    defaultModelByAgent: {},
    defaultEffortByAgent: {},
    defaultPermissionByAgent: {},
    featureAgents: {
      chat: { agentId: null, modelId: null },
      assets: { agentId: null, modelId: null },
      git: { agentId: null, modelId: null }
    }
  }

  const services = {
    appInfo: vi.fn(() => ({
      name: 'Roblue',
      version: '0.1.0',
      platform: 'win32',
      arch: 'x64',
      userDataPath: '/tmp/user-data',
      databasePath: '/tmp/user-data/roblue.db',
      logPath: '/tmp/user-data/logs/roblue.log',
      electronVersion: '45.0.0',
      nodeVersion: '22.0.0'
    })),
    projectService: {
      list: vi.fn(),
      listAsync: vi.fn(),
      register: vi.fn((folderPath: string) =>
        makeProject({ id: 'project-new', path: folderPath })
      ),
      open: vi.fn((projectId: string) => makeProject({ id: projectId })),
      remove: vi.fn(),
      relocate: vi.fn((projectId: string, folderPath: string) =>
        makeProject({ id: projectId, path: folderPath })
      ),
      findById: vi.fn(
        (projectId: string): Project | null => makeProject({ id: projectId })
      )
    },
    settingsService: {
      getSettings: vi.fn(() => settings),
      getAgentOverridePath: vi.fn(() => ''),
      setAgentOverridePath: vi.fn(),
      setActiveAgentId: vi.fn(),
      setActiveProjectId: vi.fn(),
      setDesktopNotifications: vi.fn(),
      setAutoCheckUpdates: vi.fn(),
      setAppPreferences: vi.fn()
    },
    agentService: {
      detect: vi.fn(),
      detectAll: vi.fn(),
      getProvider: vi.fn()
    },
    mcpService: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      setEnabled: vi.fn(),
      delete: vi.fn(),
      probeServer: vi.fn()
    },
    supervisor: {
      terminateAll: vi.fn(async () => undefined)
    },
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn()
    },
    defaultProbeCwd: '/tmp/probe',
    chatService: {
      listSessions: vi.fn(),
      createSession: vi.fn(),
      getSession: vi.fn(),
      sendMessage: vi.fn(async () => undefined),
      cancelTurn: vi.fn(async () => undefined),
      respondPermission: vi.fn(),
      closeSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
      decideChanges: vi.fn(),
      closeProjectSessions: vi.fn(async () => undefined),
      listChangesByProject: vi.fn(),
      restartSession: vi.fn(),
      readProjectGuidance: vi.fn(),
      renameSession: vi.fn(),
      setSessionPinned: vi.fn(),
      exportSessionMarkdown: vi.fn(),
      listPermissionAudit: vi.fn(),
      setConfigOption: vi.fn()
    },
    scaffoldService: {
      preflight: vi.fn(),
      create: vi.fn()
    },
    filesService: {
      list: vi.fn(),
      read: vi.fn(),
      write: vi.fn(),
      createFile: vi.fn(),
      createDirectory: vi.fn(),
      renamePath: vi.fn(),
      deletePath: vi.fn(),
      search: vi.fn()
    },
    gitService: {
      getStatus: vi.fn(),
      init: vi.fn(),
      stagePaths: vi.fn(),
      unstagePaths: vi.fn(),
      commit: vi.fn(),
      getHistory: vi.fn(),
      getCommitDetail: vi.fn(),
      getBranches: vi.fn(),
      createBranch: vi.fn(),
      switchBranch: vi.fn(),
      deleteBranch: vi.fn(),
      getRemotes: vi.fn(),
      addRemote: vi.fn(),
      removeRemote: vi.fn(),
      fetch: vi.fn(),
      pull: vi.fn(),
      push: vi.fn(),
      getGitHubStatus: vi.fn(),
      resolveGitHubOpenUrl: vi.fn(),
      createPullRequest: vi.fn(),
      publishRepository: vi.fn(),
      getWorkingTreeDiff: vi.fn(),
      discardPaths: vi.fn(),
      setIdentity: vi.fn(),
      continueOperation: vi.fn(),
      abortOperation: vi.fn(),
      listStashes: vi.fn(),
      stashPush: vi.fn(),
      stashPop: vi.fn(),
      stashDrop: vi.fn(),
      cloneRepository: vi.fn(),
      shutdown: vi.fn(async () => undefined)
    },
    toolchainService: {
      formatWithStyLua: vi.fn(),
      lintWithSelene: vi.fn()
    },
    environmentService: {
      status: vi.fn(async (projectId: string) =>
        makeEnvironmentStatus({ projectId })
      ),
      setup: vi.fn(),
      invalidate: vi.fn()
    },
    fileWatcher: {
      watchProject: vi.fn(async () => undefined),
      unwatch: vi.fn(),
      shutdown: vi.fn()
    },
    studioService: {
      getCockpitStatus: vi.fn(),
      setPlay: vi.fn(),
      getConsole: vi.fn(),
      getScreenshot: vi.fn(),
      startRojo: vi.fn(),
      stopRojo: vi.fn(),
      handleProjectRemoved: vi.fn(async () => undefined),
      shutdown: vi.fn(async () => undefined)
    },
    autoUpdateService: {
      getStatus: vi.fn(),
      checkForUpdates: vi.fn(),
      downloadUpdate: vi.fn(),
      installUpdate: vi.fn(async () => undefined),
      setAutoCheckEnabled: vi.fn()
    },
    setUnsavedChanges: vi.fn(),
    onThemePreferenceChanged: vi.fn(),
    isShuttingDown: vi.fn(() => false)
  }

  return services
}

type MockServices = ReturnType<typeof createServices>

async function invoke<T = unknown>(
  channel: string,
  ...args: unknown[]
): Promise<IpcResult<T>> {
  const handler = electronMock.handlers.get(channel)
  if (!handler) {
    throw new Error(`No IPC handler registered for channel: ${channel}`)
  }
  return (await handler({}, ...args)) as IpcResult<T>
}

describe('registerIpcHandlers', () => {
  let tempRoot: string
  let services: MockServices

  beforeEach(() => {
    vi.clearAllMocks()
    electronMock.handlers.clear()
    electronMock.dialog.showOpenDialog.mockReset()
    electronMock.dialog.showSaveDialog.mockReset()
    electronMock.dialog.showMessageBoxSync.mockReset()
    electronMock.shell.openExternal.mockReset()
    electronMock.shell.openPath.mockReset()
    electronMock.browserWindow.getFocusedWindow.mockReset()
    electronMock.browserWindow.getFocusedWindow.mockReturnValue(null)

    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-ipc-test-'))
    services = createServices()
    registerIpcHandlers(services as unknown as IpcServices)
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  describe('folder approval', () => {
    it('rejects an arbitrary unapproved path for projects:register', async () => {
      const victimPath = path.join(tempRoot, 'victim')
      services.projectService.listAsync.mockResolvedValue([])

      const result = await invoke(IPC_CHANNELS.projectsRegister, victimPath)

      expect(result).toEqual({ ok: false, error: FOLDER_PICKER_ERROR })
      expect(services.projectService.register).not.toHaveBeenCalled()
    })

    it('accepts a folder returned by projects:pick-folder', async () => {
      const approvedPath = path.join(tempRoot, 'approved-project')
      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [approvedPath]
      })

      const pickerResult = await invoke<string | null>(
        IPC_CHANNELS.projectsPickFolder
      )
      expect(pickerResult).toEqual({ ok: true, value: approvedPath })
      expect(electronMock.dialog.showOpenDialog).toHaveBeenCalledTimes(1)

      const registerResult = await invoke<Project>(
        IPC_CHANNELS.projectsRegister,
        approvedPath
      )
      expect(registerResult.ok).toBe(true)
      expect(services.projectService.register).toHaveBeenCalledWith(approvedPath)
    })

    it('accepts an already registered project path without the picker', async () => {
      const existingPath = path.join(tempRoot, 'existing-project')
      services.projectService.listAsync.mockResolvedValue([
        makeProject({ id: 'existing-id', path: existingPath })
      ])

      const result = await invoke<Project>(
        IPC_CHANNELS.projectsRegister,
        existingPath
      )

      expect(result.ok).toBe(true)
      expect(services.projectService.register).toHaveBeenCalledWith(existingPath)
    })

    it('requires projects:pick-folder approval before relocating and then relocates', async () => {
      const targetPath = path.join(tempRoot, 'relocated-project')

      const rejected = await invoke(
        IPC_CHANNELS.projectsRelocate,
        'project-1',
        targetPath
      )
      expect(rejected).toEqual({ ok: false, error: FOLDER_PICKER_ERROR })
      expect(services.projectService.relocate).not.toHaveBeenCalled()

      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [targetPath]
      })
      await invoke(IPC_CHANNELS.projectsPickFolder)

      const relocated = await invoke<Project>(
        IPC_CHANNELS.projectsRelocate,
        'project-1',
        targetPath
      )
      expect(relocated.ok).toBe(true)
      expect(services.projectService.relocate).toHaveBeenCalledWith(
        'project-1',
        targetPath
      )
    })

    it('requires projects:pick-folder approval before scaffold:create', async () => {
      const parentDir = path.join(tempRoot, 'projects')
      const targetPath = path.join(parentDir, 'Game')
      const request = {
        projectName: 'Game',
        parentDir,
        templateId: 'luau-rojo-basic',
        tools: { selene: false, stylua: false, lune: false },
        gitInit: false,
        installToolchain: false
      }

      const rejected = await invoke(IPC_CHANNELS.scaffoldCreate, request)
      expect(rejected).toEqual({ ok: false, error: FOLDER_PICKER_ERROR })
      expect(services.scaffoldService.create).not.toHaveBeenCalled()

      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [parentDir]
      })
      await invoke(IPC_CHANNELS.projectsPickFolder)

      services.scaffoldService.create.mockResolvedValue({
        targetPath,
        manifest: {},
        gitInitialized: false,
        toolchain: {
          attempted: false,
          toolsInstalled: false,
          buildVerified: null,
          error: null,
          guidance: []
        }
      })
      const createdProject = makeProject({ id: 'created-id', path: targetPath })
      services.projectService.register.mockReturnValue(createdProject)
      services.projectService.open.mockReturnValue(createdProject)

      const created = await invoke(IPC_CHANNELS.scaffoldCreate, request)
      expect(created.ok).toBe(true)
      expect(services.scaffoldService.create).toHaveBeenCalledWith(request)
      expect(services.projectService.register).toHaveBeenCalledWith(targetPath)
      expect(services.projectService.open).toHaveBeenCalledWith('created-id')
      expect(services.settingsService.setActiveProjectId).toHaveBeenCalledWith(
        'created-id'
      )
    })
  })

  describe('projects handlers', () => {
    it('uses projectService.listAsync for projects:list', async () => {
      const projects = [makeProject()]
      services.projectService.listAsync.mockResolvedValue(projects)

      const result = await invoke<Project[]>(IPC_CHANNELS.projectsList)

      expect(result).toEqual({ ok: true, value: projects })
      expect(services.projectService.listAsync).toHaveBeenCalledTimes(1)
    })

    it('closes chat sessions and studio resources before removing a project', async () => {
      const order: string[] = []
      services.chatService.closeProjectSessions.mockImplementation(
        async () => {
          order.push('chat')
          return undefined
        }
      )
      services.studioService.handleProjectRemoved.mockImplementation(
        async () => {
          order.push('studio')
          return undefined
        }
      )
      services.projectService.remove.mockImplementation(() => {
        order.push('remove')
      })

      const result = await invoke(IPC_CHANNELS.projectsRemove, 'project-1')

      expect(result).toEqual({ ok: true, value: undefined })
      expect(services.chatService.closeProjectSessions).toHaveBeenCalledWith(
        'project-1'
      )
      expect(services.studioService.handleProjectRemoved).toHaveBeenCalledWith(
        'project-1'
      )
      expect(services.projectService.remove).toHaveBeenCalledWith('project-1')
      expect(order).toEqual(['chat', 'studio', 'remove'])
    })
  })

  describe('files handlers', () => {
    it('forwards expectedModifiedAt to filesService.write', async () => {
      const saved = {
        path: 'src/init.luau',
        size: 3,
        modifiedAt: '2024-01-02T03:04:05.000Z'
      }
      services.filesService.write.mockResolvedValue(saved)
      const options = { expectedModifiedAt: '2024-01-01T00:00:00.000Z' }

      const result = await invoke(
        IPC_CHANNELS.filesWrite,
        'project-1',
        'src/init.luau',
        'abc',
        options
      )

      expect(result).toEqual({ ok: true, value: saved })
      expect(services.filesService.write).toHaveBeenCalledWith(
        'project-1',
        'src/init.luau',
        'abc',
        options
      )
    })

    it('rejects invalid files:write options', async () => {
      const invalidOptions: unknown[] = [
        null,
        'not-an-object',
        42,
        [],
        { expectedModifiedAt: 42 },
        { expectedModifiedAt: '' },
        { expectedModifiedAt: {} }
      ]

      for (const options of invalidOptions) {
        const result = await invoke(
          IPC_CHANNELS.filesWrite,
          'project-1',
          'file.txt',
          'content',
          options
        )
        expect(result.ok).toBe(false)
      }
      expect(services.filesService.write).not.toHaveBeenCalled()
    })

    it('validates required strings for create-file, rename, and delete', async () => {
      const created = {
        path: 'new.txt',
        size: 0,
        modifiedAt: '2024-01-02T03:04:05.000Z'
      }
      services.filesService.createFile.mockResolvedValue(created)

      expect(
        (await invoke(IPC_CHANNELS.filesCreateFile, 'project-1', '')).ok
      ).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.filesCreateFile, 'project-1', 'new.txt', 7))
          .ok
      ).toBe(false)
      expect(services.filesService.createFile).not.toHaveBeenCalled()

      const createResult = await invoke(
        IPC_CHANNELS.filesCreateFile,
        'project-1',
        'new.txt'
      )
      expect(createResult).toEqual({ ok: true, value: created })
      expect(services.filesService.createFile).toHaveBeenCalledWith(
        'project-1',
        'new.txt',
        ''
      )

      services.filesService.renamePath.mockResolvedValue({
        oldPath: 'a.txt',
        newPath: 'b.txt'
      })
      expect(
        (await invoke(IPC_CHANNELS.filesRename, 'project-1', 'a.txt', '')).ok
      ).toBe(false)
      expect(services.filesService.renamePath).not.toHaveBeenCalled()
      expect(
        await invoke(IPC_CHANNELS.filesRename, 'project-1', 'a.txt', 'b.txt')
      ).toEqual({ ok: true, value: undefined })
      expect(services.filesService.renamePath).toHaveBeenCalledWith(
        'project-1',
        'a.txt',
        'b.txt'
      )

      services.filesService.deletePath.mockResolvedValue(undefined)
      expect(
        (await invoke(IPC_CHANNELS.filesDelete, 'project-1', '   ')).ok
      ).toBe(false)
      expect(services.filesService.deletePath).not.toHaveBeenCalled()
      expect(
        await invoke(IPC_CHANNELS.filesDelete, 'project-1', 'b.txt')
      ).toEqual({ ok: true, value: undefined })
      expect(services.filesService.deletePath).toHaveBeenCalledWith(
        'project-1',
        'b.txt'
      )
    })

    it('wires files:create-directory', async () => {
      const directory = {
        name: 'lib',
        path: 'lib',
        kind: 'directory',
        children: []
      }
      services.filesService.createDirectory.mockResolvedValue(directory)

      const result = await invoke(
        IPC_CHANNELS.filesCreateDirectory,
        'project-1',
        'lib'
      )

      expect(result).toEqual({ ok: true, value: directory })
      expect(services.filesService.createDirectory).toHaveBeenCalledWith(
        'project-1',
        'lib'
      )
    })
  })

  describe('chat handlers', () => {
    it('delegates list-changes, restart-session, and get-guidance', async () => {
      const changes = [
        { sessionId: 'session-1' }
      ] as unknown as ProjectChangesEntry[]
      const detail = { id: 'session-1' } as unknown as ChatSessionDetail
      services.chatService.listChangesByProject.mockReturnValue(changes)
      services.chatService.restartSession.mockResolvedValue(detail)
      services.chatService.readProjectGuidance.mockResolvedValue('# Guide')

      expect(await invoke(IPC_CHANNELS.chatListChanges, 'project-1')).toEqual({
        ok: true,
        value: changes
      })
      expect(services.chatService.listChangesByProject).toHaveBeenCalledWith(
        'project-1'
      )

      expect(await invoke(IPC_CHANNELS.chatRestartSession, 'session-1')).toEqual({
        ok: true,
        value: detail
      })
      expect(services.chatService.restartSession).toHaveBeenCalledWith(
        'session-1'
      )

      expect(await invoke(IPC_CHANNELS.chatGetGuidance, 'project-1')).toEqual({
        ok: true,
        value: '# Guide'
      })
      expect(services.chatService.readProjectGuidance).toHaveBeenCalledWith(
        'project-1'
      )

      expect((await invoke(IPC_CHANNELS.chatGetGuidance, '')).ok).toBe(false)
    })
  })

  describe('git handlers', () => {
    it('delegates working-tree-diff, discard, set-identity, continue-operation, and abort-operation', async () => {
      const diff = {
        path: 'a.txt',
        staged: false,
        diff: 'diff',
        truncated: false,
        binary: false
      }
      const status = {
        git: { available: true, version: '2.0.0', path: 'git', message: null },
        status: {}
      } as unknown as GitStatusResult
      services.gitService.getWorkingTreeDiff.mockResolvedValue(diff)
      services.gitService.discardPaths.mockResolvedValue(status)
      services.gitService.setIdentity.mockResolvedValue(undefined)
      services.gitService.continueOperation.mockResolvedValue(status)
      services.gitService.abortOperation.mockResolvedValue(status)

      expect(
        await invoke(
          IPC_CHANNELS.gitWorkingTreeDiff,
          'project-1',
          'a.txt',
          false
        )
      ).toEqual({ ok: true, value: diff })
      expect(services.gitService.getWorkingTreeDiff).toHaveBeenCalledWith(
        'project-1',
        'a.txt',
        false
      )
      expect(
        (
          await invoke(
            IPC_CHANNELS.gitWorkingTreeDiff,
            'project-1',
            'a.txt',
            'not-boolean'
          )
        ).ok
      ).toBe(false)

      expect(
        await invoke(IPC_CHANNELS.gitDiscard, 'project-1', ['a.txt'])
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.discardPaths).toHaveBeenCalledWith(
        'project-1',
        ['a.txt']
      )

      expect(
        await invoke(
          IPC_CHANNELS.gitSetIdentity,
          'project-1',
          'Test User',
          'test@example.com'
        )
      ).toEqual({ ok: true, value: undefined })
      expect(services.gitService.setIdentity).toHaveBeenCalledWith(
        'project-1',
        'Test User',
        'test@example.com'
      )

      expect(
        await invoke(IPC_CHANNELS.gitContinueOperation, 'project-1')
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.continueOperation).toHaveBeenCalledWith(
        'project-1'
      )

      expect(
        await invoke(IPC_CHANNELS.gitAbortOperation, 'project-1')
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.abortOperation).toHaveBeenCalledWith(
        'project-1'
      )
    })
  })

  describe('studio:save-screenshot', () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52
    ])
    const validPngDataUrl = `data:image/png;base64,${validPng.toString('base64')}`

    it('rejects image/svg+xml and invalid magic bytes', async () => {
      const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
      ).toString('base64')}`

      const svgResult = await invoke(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        svgDataUrl,
        'capture.svg'
      )
      expect(svgResult.ok).toBe(false)

      const bogus = Buffer.from('this is definitely not a png image').toString(
        'base64'
      )
      const bogusResult = await invoke(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        `data:image/png;base64,${bogus}`,
        'fake.png'
      )
      expect(bogusResult.ok).toBe(false)

      const tinyPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
      ])
      const tinyResult = await invoke(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        `data:image/png;base64,${tinyPng.toString('base64')}`
      )
      expect(tinyResult.ok).toBe(false)

      const gifLabeledPng = Buffer.from([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00
      ])
      const mismatchResult = await invoke(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        `data:image/png;base64,${gifLabeledPng.toString('base64')}`
      )
      expect(mismatchResult.ok).toBe(false)

      expect(electronMock.dialog.showSaveDialog).not.toHaveBeenCalled()
    })

    it('writes a valid PNG screenshot to the path chosen in the save dialog', async () => {
      const targetPath = path.join(tempRoot, 'My Capture.png')
      electronMock.dialog.showSaveDialog.mockResolvedValue({
        canceled: false,
        filePath: targetPath
      })

      const result = await invoke<StudioSaveScreenshotResult>(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        validPngDataUrl,
        '../../My Capture'
      )

      expect(result).toEqual({
        ok: true,
        value: { saved: true, path: targetPath }
      })
      expect(readFileSync(targetPath).equals(validPng)).toBe(true)
      expect(services.projectService.findById).toHaveBeenCalledWith('project-1')
      expect(electronMock.dialog.showSaveDialog).toHaveBeenCalledTimes(1)
      const options = electronMock.dialog.showSaveDialog.mock.calls[0][0] as {
        defaultPath?: string
        filters?: Array<{ name: string; extensions: string[] }>
      }
      expect(options.defaultPath).toBe('My Capture.png')
      expect(options.defaultPath).not.toContain('..')
      expect(options.filters?.[0]?.extensions).toContain('png')
    })

    it('returns saved false when the save dialog is canceled', async () => {
      electronMock.dialog.showSaveDialog.mockResolvedValue({
        canceled: true,
        filePath: ''
      })

      const result = await invoke<StudioSaveScreenshotResult>(
        IPC_CHANNELS.studioSaveScreenshot,
        'project-1',
        validPngDataUrl
      )

      expect(result).toEqual({ ok: true, value: { saved: false, path: null } })
    })

    it('rejects screenshots for an unknown project', async () => {
      services.projectService.findById.mockReturnValue(null)

      const result = await invoke(
        IPC_CHANNELS.studioSaveScreenshot,
        'missing-project',
        validPngDataUrl
      )

      expect(result.ok).toBe(false)
      expect(electronMock.dialog.showSaveDialog).not.toHaveBeenCalled()
    })
  })

  describe('app and settings handlers', () => {
    it('validates and forwards app:set-unsaved-changes', async () => {
      expect(
        (await invoke(IPC_CHANNELS.appSetUnsavedChanges, 'yes')).ok
      ).toBe(false)
      expect(services.setUnsavedChanges).not.toHaveBeenCalled()

      expect(await invoke(IPC_CHANNELS.appSetUnsavedChanges, true)).toEqual({
        ok: true,
        value: undefined
      })
      expect(services.setUnsavedChanges).toHaveBeenCalledWith(true)
    })

    it('picks an agent override executable with a native file dialog', async () => {
      expect(
        (await invoke(IPC_CHANNELS.settingsPickAgentOverride, 'not-an-agent'))
          .ok
      ).toBe(false)
      expect(electronMock.dialog.showOpenDialog).not.toHaveBeenCalled()

      const selected = 'C:\\tools\\agent.exe'
      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [selected]
      })

      const result = await invoke(
        IPC_CHANNELS.settingsPickAgentOverride,
        AGENT_IDS.deepseekHarness
      )
      expect(result).toEqual({ ok: true, value: selected })
      const options = electronMock.dialog.showOpenDialog.mock.calls[0][0] as {
        properties?: string[]
        filters?: Array<{ name: string; extensions: string[] }>
      }
      expect(options.properties).toContain('openFile')
      if (process.platform === 'win32') {
        const extensions =
          options.filters?.flatMap((filter) => filter.extensions) ?? []
        expect(extensions).toEqual(
          expect.arrayContaining(['exe', 'cmd', 'bat', '*'])
        )
      }

      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: true,
        filePaths: []
      })
      expect(
        await invoke(IPC_CHANNELS.settingsPickAgentOverride, AGENT_IDS.omp)
      ).toEqual({ ok: true, value: null })
    })

    it('validates and forwards settings:set-desktop-notifications', async () => {
      const updated: Settings = {
        activeAgentId: AGENT_IDS.deepseekHarness,
        agentOverridePaths: {
          [AGENT_IDS.deepseekHarness]: '',
          [AGENT_IDS.omp]: ''
        },
        activeProjectId: '',
        desktopNotifications: false,
        autoCheckUpdates: true,
        defaultPermissionMode: 'ask',
        uiDensity: 'comfortable',
        editorFontSize: 13,
        startupView: 'projects',
        themeMode: 'dark',
        customAgents: [],
        defaultModelByAgent: {},
        defaultEffortByAgent: {},
        defaultPermissionByAgent: {},
        featureAgents: {
          chat: { agentId: null, modelId: null },
          assets: { agentId: null, modelId: null },
          git: { agentId: null, modelId: null }
        }
      }
      services.settingsService.setDesktopNotifications.mockReturnValue(updated)

      const rejected = await invoke(
        IPC_CHANNELS.settingsSetDesktopNotifications,
        'no'
      )
      expect(rejected.ok).toBe(false)
      expect(services.settingsService.setDesktopNotifications).not.toHaveBeenCalled()

      const result = await invoke<Settings>(
        IPC_CHANNELS.settingsSetDesktopNotifications,
        false
      )
      expect(result).toEqual({ ok: true, value: updated })
      expect(services.settingsService.setDesktopNotifications).toHaveBeenCalledWith(
        false
      )
    })

    it('validates and forwards themeMode in settings:set-app-preferences', async () => {
      const updated: Settings = {
        activeAgentId: AGENT_IDS.deepseekHarness,
        agentOverridePaths: {
          [AGENT_IDS.deepseekHarness]: '',
          [AGENT_IDS.omp]: ''
        },
        activeProjectId: '',
        desktopNotifications: true,
        autoCheckUpdates: true,
        defaultPermissionMode: 'ask',
        uiDensity: 'comfortable',
        editorFontSize: 13,
        startupView: 'projects',
        themeMode: 'light',
        customAgents: [],
        defaultModelByAgent: {},
        defaultEffortByAgent: {},
        defaultPermissionByAgent: {},
        featureAgents: {
          chat: { agentId: null, modelId: null },
          assets: { agentId: null, modelId: null },
          git: { agentId: null, modelId: null }
        }
      }
      services.settingsService.setAppPreferences.mockReturnValue(updated)

      const rejected = await invoke(IPC_CHANNELS.settingsSetAppPreferences, {
        themeMode: 'sepia'
      })
      expect(rejected.ok).toBe(false)
      expect(services.settingsService.setAppPreferences).not.toHaveBeenCalled()
      expect(services.onThemePreferenceChanged).not.toHaveBeenCalled()

      const result = await invoke<Settings>(
        IPC_CHANNELS.settingsSetAppPreferences,
        { themeMode: 'light' }
      )
      expect(result).toEqual({ ok: true, value: updated })
      expect(services.settingsService.setAppPreferences).toHaveBeenCalledWith({
        themeMode: 'light'
      })
      expect(services.onThemePreferenceChanged).toHaveBeenCalledWith('light')
    })

    it('validates and forwards settings:set-auto-check-updates and updater IPC channels', async () => {
      const updated: Settings = {
        activeAgentId: AGENT_IDS.deepseekHarness,
        agentOverridePaths: {
          [AGENT_IDS.deepseekHarness]: '',
          [AGENT_IDS.omp]: ''
        },
        activeProjectId: '',
        desktopNotifications: true,
        autoCheckUpdates: false,
        defaultPermissionMode: 'ask',
        uiDensity: 'comfortable',
        editorFontSize: 13,
        startupView: 'projects',
        themeMode: 'dark',
        customAgents: [],
        defaultModelByAgent: {},
        defaultEffortByAgent: {},
        defaultPermissionByAgent: {},
        featureAgents: {
          chat: { agentId: null, modelId: null },
          assets: { agentId: null, modelId: null },
          git: { agentId: null, modelId: null }
        }
      }
      services.settingsService.setAutoCheckUpdates.mockReturnValue(updated)

      expect(
        (await invoke(IPC_CHANNELS.settingsSetAutoCheckUpdates, 'no')).ok
      ).toBe(false)
      expect(services.settingsService.setAutoCheckUpdates).not.toHaveBeenCalled()

      expect(
        await invoke<Settings>(IPC_CHANNELS.settingsSetAutoCheckUpdates, false)
      ).toEqual({ ok: true, value: updated })
      expect(services.settingsService.setAutoCheckUpdates).toHaveBeenCalledWith(
        false
      )
      expect(
        services.autoUpdateService.setAutoCheckEnabled
      ).toHaveBeenCalledWith(false)

      const status = {
        phase: 'idle',
        supported: true,
        reason: null,
        currentVersion: '0.1.0',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        downloadPercent: null,
        bytesPerSecond: null,
        transferredBytes: null,
        totalBytes: null,
        checkedAt: null,
        error: null,
        autoCheckEnabled: false
      }
      services.autoUpdateService.getStatus.mockReturnValue(status)
      services.autoUpdateService.checkForUpdates.mockResolvedValue({
        ...status,
        phase: 'not-available'
      })
      services.autoUpdateService.downloadUpdate.mockResolvedValue({
        ...status,
        phase: 'downloading',
        downloadPercent: 0
      })

      expect(await invoke(IPC_CHANNELS.updaterGetStatus)).toEqual({
        ok: true,
        value: status
      })
      expect(await invoke(IPC_CHANNELS.updaterCheck)).toEqual({
        ok: true,
        value: { ...status, phase: 'not-available' }
      })
      expect(services.autoUpdateService.checkForUpdates).toHaveBeenCalledWith({
        manual: true
      })
      expect(await invoke(IPC_CHANNELS.updaterDownload)).toEqual({
        ok: true,
        value: { ...status, phase: 'downloading', downloadPercent: 0 }
      })
      expect(await invoke(IPC_CHANNELS.updaterInstall)).toEqual({
        ok: true,
        value: undefined
      })
      expect(services.autoUpdateService.installUpdate).toHaveBeenCalledTimes(1)

      services.isShuttingDown.mockReturnValue(true)
      expect(await invoke(IPC_CHANNELS.updaterDownload)).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
      expect(await invoke(IPC_CHANNELS.updaterInstall)).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
    })
  })

  describe('mcp handlers', () => {
    it('forwards CRUD, toggle, probe, picker, and respects shutdown guard', async () => {
      const server = {
        id: 'srv-1',
        name: 'context7',
        displayName: 'context7',
        description: null,
        transport: 'http',
        builtIn: false,
        required: false,
        enabled: true,
        status: 'ready',
        statusMessage: null,
        command: null,
        resolvedCommand: null,
        args: [],
        env: [],
        url: 'http://127.0.0.1:8080/mcp',
        headers: [],
        lastProbe: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
      const probe = {
        ok: true,
        serverId: 'srv-1',
        transport: 'http',
        protocolVersion: '2025-06-18',
        serverName: 'context7',
        serverVersion: '1.0.0',
        toolCount: 1,
        tools: [{ name: 'search', description: null }],
        error: null,
        durationMs: 12,
        checkedAt: '2026-01-01T00:00:00.000Z'
      }
      services.mcpService.list.mockResolvedValue([server])
      services.mcpService.create.mockReturnValue(server)
      services.mcpService.update.mockReturnValue(server)
      services.mcpService.setEnabled.mockReturnValue({ ...server, enabled: false })
      services.mcpService.probeServer.mockResolvedValue(probe)
      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: ['C:\\tools\\mcp.exe']
      })

      expect(await invoke(IPC_CHANNELS.mcpList, true)).toEqual({
        ok: true,
        value: [server]
      })
      expect(services.mcpService.list).toHaveBeenCalledWith(true)

      const input = { name: 'context7', transport: 'http', url: 'http://127.0.0.1:8080/mcp' }
      expect(await invoke(IPC_CHANNELS.mcpCreate, input)).toEqual({
        ok: true,
        value: server
      })
      expect(services.mcpService.create).toHaveBeenCalledWith(input)

      expect(await invoke(IPC_CHANNELS.mcpUpdate, 'srv-1', input)).toEqual({
        ok: true,
        value: server
      })
      expect(services.mcpService.update).toHaveBeenCalledWith('srv-1', input)

      expect((await invoke(IPC_CHANNELS.mcpSetEnabled, 'srv-1', 'yes')).ok).toBe(false)
      expect(await invoke(IPC_CHANNELS.mcpSetEnabled, 'srv-1', false)).toEqual({
        ok: true,
        value: { ...server, enabled: false }
      })
      expect(services.mcpService.setEnabled).toHaveBeenCalledWith('srv-1', false)

      expect(await invoke(IPC_CHANNELS.mcpProbe, 'srv-1')).toEqual({
        ok: true,
        value: probe
      })
      expect(services.mcpService.probeServer).toHaveBeenCalledWith('srv-1')

      expect(await invoke(IPC_CHANNELS.mcpDelete, 'srv-1')).toEqual({
        ok: true,
        value: undefined
      })
      expect(services.mcpService.delete).toHaveBeenCalledWith('srv-1')

      expect(await invoke(IPC_CHANNELS.mcpPickCommand)).toEqual({
        ok: true,
        value: 'C:\\tools\\mcp.exe'
      })

      services.isShuttingDown.mockReturnValue(true)
      expect(await invoke(IPC_CHANNELS.mcpCreate, input)).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
      expect(await invoke(IPC_CHANNELS.mcpUpdate, 'srv-1', input)).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
      expect(await invoke(IPC_CHANNELS.mcpSetEnabled, 'srv-1', false)).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
      expect(await invoke(IPC_CHANNELS.mcpDelete, 'srv-1')).toEqual({
        ok: false,
        error: SHUTTING_DOWN_ERROR
      })
    })
  })

  describe('chat session management handlers', () => {
    it('delegates rename, pin, permission audit, and config option channels', async () => {
      const summary = {
        id: 'session-1',
        title: 'Renamed',
        pinned: true
      } as unknown as ChatSessionSummary
      const detail = { id: 'session-1', parts: [] } as unknown as ChatSessionDetail
      const audit = [{ id: 'audit-1' }] as unknown as PermissionAuditEntry[]
      services.chatService.renameSession.mockReturnValue(summary)
      services.chatService.setSessionPinned.mockReturnValue(summary)
      services.chatService.listPermissionAudit.mockReturnValue(audit)
      services.chatService.setConfigOption.mockResolvedValue(detail)

      expect(
        await invoke(IPC_CHANNELS.chatRenameSession, 'session-1', 'Renamed')
      ).toEqual({ ok: true, value: summary })
      expect(services.chatService.renameSession).toHaveBeenCalledWith(
        'session-1',
        'Renamed'
      )
      expect(
        (await invoke(IPC_CHANNELS.chatRenameSession, 'session-1', 42)).ok
      ).toBe(false)
      expect((await invoke(IPC_CHANNELS.chatRenameSession, '', 'x')).ok).toBe(
        false
      )
      expect(services.chatService.renameSession).toHaveBeenCalledTimes(1)

      expect(
        await invoke(IPC_CHANNELS.chatSetSessionPinned, 'session-1', true)
      ).toEqual({ ok: true, value: summary })
      expect(services.chatService.setSessionPinned).toHaveBeenCalledWith(
        'session-1',
        true
      )
      expect(
        (await invoke(IPC_CHANNELS.chatSetSessionPinned, 'session-1', 'yes'))
          .ok
      ).toBe(false)
      expect(services.chatService.setSessionPinned).toHaveBeenCalledTimes(1)

      expect(
        await invoke(IPC_CHANNELS.chatListPermissionAudit, 'project-1', 25)
      ).toEqual({ ok: true, value: audit })
      expect(services.chatService.listPermissionAudit).toHaveBeenCalledWith(
        'project-1',
        25
      )
      expect(
        await invoke(IPC_CHANNELS.chatListPermissionAudit, 'project-1')
      ).toEqual({ ok: true, value: audit })
      expect(services.chatService.listPermissionAudit).toHaveBeenLastCalledWith(
        'project-1'
      )
      expect(
        (await invoke(IPC_CHANNELS.chatListPermissionAudit, 'project-1', 'x'))
          .ok
      ).toBe(false)

      expect(
        await invoke(IPC_CHANNELS.chatSetConfigOption, 'session-1', 'model', 'deep')
      ).toEqual({ ok: true, value: detail })
      expect(services.chatService.setConfigOption).toHaveBeenCalledWith(
        'session-1',
        'model',
        'deep'
      )
      expect(
        (
          await invoke(
            IPC_CHANNELS.chatSetConfigOption,
            'session-1',
            '',
            'deep'
          )
        ).ok
      ).toBe(false)
      expect(
        (
          await invoke(
            IPC_CHANNELS.chatSetConfigOption,
            'session-1',
            'model',
            '   '
          )
        ).ok
      ).toBe(false)
      expect(services.chatService.setConfigOption).toHaveBeenCalledTimes(1)
    })

    it('exports a session transcript to Markdown through the save dialog', async () => {
      const targetPath = path.join(tempRoot, 'chat-export.md')
      services.chatService.exportSessionMarkdown.mockReturnValue(
        '# My Chat\n\nHello\n'
      )
      services.chatService.getSession.mockReturnValue({
        id: 'session-1',
        title: '../../My Chat'
      } as unknown as ChatSessionDetail)
      electronMock.dialog.showSaveDialog.mockResolvedValue({
        canceled: false,
        filePath: targetPath
      })

      const result = await invoke<ChatExportResult>(
        IPC_CHANNELS.chatExportSession,
        'session-1'
      )
      expect(result).toEqual({
        ok: true,
        value: { saved: true, path: targetPath }
      })
      expect(readFileSync(targetPath, 'utf8')).toBe('# My Chat\n\nHello\n')
      expect(services.chatService.exportSessionMarkdown).toHaveBeenCalledWith(
        'session-1'
      )
      const options = electronMock.dialog.showSaveDialog.mock.calls[0][0] as {
        defaultPath?: string
        filters?: Array<{ name: string; extensions: string[] }>
      }
      expect(options.defaultPath).toBe('My Chat.md')
      expect(options.defaultPath).not.toContain('..')
      expect(options.filters?.[0]?.extensions).toContain('md')

      electronMock.dialog.showSaveDialog.mockResolvedValue({
        canceled: true,
        filePath: ''
      })
      const cancelled = await invoke<ChatExportResult>(
        IPC_CHANNELS.chatExportSession,
        'session-1'
      )
      expect(cancelled).toEqual({
        ok: true,
        value: { saved: false, path: null }
      })
    })
  })

  describe('files search, watch, format, and lint handlers', () => {
    it('forwards files:search and validates caseSensitive', async () => {
      const searchResult = {
        query: 'print',
        matches: [
          { path: 'src/init.luau', line: 1, column: 1, preview: 'print(1)' }
        ],
        truncated: false
      }
      services.filesService.search.mockResolvedValue(searchResult)

      expect(
        await invoke(IPC_CHANNELS.filesSearch, 'project-1', 'print', true)
      ).toEqual({ ok: true, value: searchResult })
      expect(services.filesService.search).toHaveBeenCalledWith(
        'project-1',
        'print',
        { caseSensitive: true }
      )

      expect(
        await invoke(IPC_CHANNELS.filesSearch, 'project-1', 'print')
      ).toEqual({ ok: true, value: searchResult })
      expect(services.filesService.search).toHaveBeenLastCalledWith(
        'project-1',
        'print',
        { caseSensitive: false }
      )

      expect(
        await invoke(IPC_CHANNELS.filesSearch, 'project-1', 'print', {
          caseSensitive: true,
          wholeWord: true,
          regex: false,
          include: '*.luau',
          exclude: '*.min.js'
        })
      ).toEqual({ ok: true, value: searchResult })
      expect(services.filesService.search).toHaveBeenLastCalledWith(
        'project-1',
        'print',
        {
          caseSensitive: true,
          wholeWord: true,
          regex: false,
          include: '*.luau',
          exclude: '*.min.js'
        }
      )

      expect(
        (await invoke(IPC_CHANNELS.filesSearch, 'project-1', 'print', 'yes')).ok
      ).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.filesSearch, '', 'print')).ok
      ).toBe(false)
      expect(services.filesService.search).toHaveBeenCalledTimes(3)
    })

    it('watches and unwatches the active project for file changes', async () => {
      const watchedPath = path.join(tempRoot, 'watched')
      services.projectService.findById.mockReturnValue(
        makeProject({ id: 'project-1', path: watchedPath, exists: true })
      )

      expect(await invoke(IPC_CHANNELS.filesWatch, 'project-1')).toEqual({
        ok: true,
        value: undefined
      })
      expect(services.fileWatcher.watchProject).toHaveBeenCalledWith(
        'project-1',
        watchedPath
      )

      expect(await invoke(IPC_CHANNELS.filesUnwatch)).toEqual({
        ok: true,
        value: undefined
      })
      expect(services.fileWatcher.unwatch).toHaveBeenCalledTimes(1)

      services.projectService.findById.mockReturnValue(null)
      expect((await invoke(IPC_CHANNELS.filesWatch, 'missing')).ok).toBe(false)
      expect(services.fileWatcher.watchProject).toHaveBeenCalledTimes(1)
    })

    it('formats with StyLua and lints with Selene through the toolchain service', async () => {
      const project = makeProject({
        id: 'project-1',
        path: path.join(tempRoot, 'toolchain-project')
      })
      services.projectService.findById.mockReturnValue(project)
      services.toolchainService.formatWithStyLua.mockResolvedValue({
        formatted: 'local x = 1\n',
        changed: true
      })
      services.toolchainService.lintWithSelene.mockResolvedValue({
        available: true,
        diagnostics: [],
        message: null
      })

      expect(
        await invoke(
          IPC_CHANNELS.filesFormatStylua,
          'project-1',
          'src/init.luau',
          'local  x=1'
        )
      ).toEqual({
        ok: true,
        value: { formatted: 'local x = 1\n', changed: true }
      })
      expect(services.toolchainService.formatWithStyLua).toHaveBeenCalledWith(
        project.path,
        'src/init.luau',
        'local  x=1'
      )

      expect(
        (
          await invoke(
            IPC_CHANNELS.filesFormatStylua,
            'project-1',
            '../outside.luau',
            'local x = 1'
          )
        ).ok
      ).toBe(false)
      expect(
        (
          await invoke(
            IPC_CHANNELS.filesFormatStylua,
            'project-1',
            'src/init.luau',
            42
          )
        ).ok
      ).toBe(false)
      expect(services.toolchainService.formatWithStyLua).toHaveBeenCalledTimes(1)

      expect(await invoke(IPC_CHANNELS.filesLintSelene, 'project-1')).toEqual({
        ok: true,
        value: { available: true, diagnostics: [], message: null }
      })
      expect(services.toolchainService.lintWithSelene).toHaveBeenCalledWith(
        project.path
      )
    })
  })

  describe('git commit options, stash, and clone handlers', () => {
    const status = {
      git: { available: true, version: '2.0.0', path: 'git', message: null },
      status: {}
    } as unknown as GitStatusResult

    it('forwards amend commit options and rejects invalid options', async () => {
      services.gitService.commit.mockResolvedValue(status)

      expect(
        await invoke(IPC_CHANNELS.gitCommit, 'project-1', 'Reword', {
          amend: true
        })
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.commit).toHaveBeenCalledWith(
        'project-1',
        'Reword',
        { amend: true }
      )

      expect(
        await invoke(IPC_CHANNELS.gitCommit, 'project-1', 'Normal')
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.commit).toHaveBeenLastCalledWith(
        'project-1',
        'Normal'
      )

      expect(
        (await invoke(IPC_CHANNELS.gitCommit, 'project-1', 'x', { amend: 'yes' }))
          .ok
      ).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.gitCommit, 'project-1', 'x', 'bad')).ok
      ).toBe(false)
      expect(services.gitService.commit).toHaveBeenCalledTimes(2)
    })

    it('delegates stash list, push, pop, and drop with validation', async () => {
      const stashes = [
        {
          ref: 'stash@{0}',
          index: 0,
          message: 'On main: WIP',
          date: '2026-01-01T00:00:00+00:00'
        }
      ]
      services.gitService.listStashes.mockResolvedValue(stashes)
      services.gitService.stashPush.mockResolvedValue(status)
      services.gitService.stashPop.mockResolvedValue(status)
      services.gitService.stashDrop.mockResolvedValue(stashes)

      expect(await invoke(IPC_CHANNELS.gitStashList, 'project-1')).toEqual({
        ok: true,
        value: stashes
      })
      expect(services.gitService.listStashes).toHaveBeenCalledWith('project-1')

      expect(
        await invoke(IPC_CHANNELS.gitStashPush, 'project-1', 'WIP', true)
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.stashPush).toHaveBeenCalledWith(
        'project-1',
        'WIP',
        true
      )

      expect(await invoke(IPC_CHANNELS.gitStashPush, 'project-1')).toEqual({
        ok: true,
        value: status
      })
      expect(services.gitService.stashPush).toHaveBeenLastCalledWith('project-1')
      expect(
        (await invoke(IPC_CHANNELS.gitStashPush, 'project-1', 42)).ok
      ).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.gitStashPush, 'project-1', 'msg', 'yes')).ok
      ).toBe(false)

      expect(await invoke(IPC_CHANNELS.gitStashPop, 'project-1')).toEqual({
        ok: true,
        value: status
      })
      expect(services.gitService.stashPop).toHaveBeenLastCalledWith('project-1')
      expect(
        await invoke(IPC_CHANNELS.gitStashPop, 'project-1', 'stash@{1}')
      ).toEqual({ ok: true, value: status })
      expect(services.gitService.stashPop).toHaveBeenLastCalledWith(
        'project-1',
        'stash@{1}'
      )
      expect(
        (await invoke(IPC_CHANNELS.gitStashPop, 'project-1', 7)).ok
      ).toBe(false)

      expect(
        await invoke(IPC_CHANNELS.gitStashDrop, 'project-1', 'stash@{0}')
      ).toEqual({ ok: true, value: stashes })
      expect(services.gitService.stashDrop).toHaveBeenCalledWith(
        'project-1',
        'stash@{0}'
      )
      expect(
        (await invoke(IPC_CHANNELS.gitStashDrop, 'project-1', '  ')).ok
      ).toBe(false)
      expect(services.gitService.stashDrop).toHaveBeenCalledTimes(1)
    })

    it('enforces folder-picker approval for git:clone and registers the cloned project', async () => {
      const parentDir = path.join(tempRoot, 'clones')
      const targetPath = path.join(parentDir, 'repo')
      const request = {
        url: 'https://github.com/owner/repo.git',
        parentDir,
        folderName: 'repo'
      }

      const rejected = await invoke(IPC_CHANNELS.gitClone, request)
      expect(rejected).toEqual({ ok: false, error: FOLDER_PICKER_ERROR })
      expect(services.gitService.cloneRepository).not.toHaveBeenCalled()

      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [parentDir]
      })
      await invoke(IPC_CHANNELS.projectsPickFolder)

      services.gitService.cloneRepository.mockResolvedValue({
        targetPath,
        output: 'Cloned repository'
      })
      const clonedProject = makeProject({ id: 'cloned-id', path: targetPath })
      services.projectService.register.mockReturnValue(clonedProject)
      services.projectService.open.mockReturnValue(clonedProject)

      const result = await invoke<GitCloneResult>(
        IPC_CHANNELS.gitClone,
        request
      )
      expect(result).toEqual({
        ok: true,
        value: { project: clonedProject, output: 'Cloned repository' }
      })
      expect(services.gitService.cloneRepository).toHaveBeenCalledWith(
        'https://github.com/owner/repo.git',
        parentDir,
        'repo'
      )
      expect(services.projectService.register).toHaveBeenCalledWith(targetPath)
      expect(services.projectService.open).toHaveBeenCalledWith('cloned-id')
      expect(services.settingsService.setActiveProjectId).toHaveBeenCalledWith(
        'cloned-id'
      )

      // The cloned folder is approved so it can be re-registered later.
      services.projectService.listAsync.mockResolvedValue([])
      const registerResult = await invoke<Project>(
        IPC_CHANNELS.projectsRegister,
        targetPath
      )
      expect(registerResult.ok).toBe(true)

      expect((await invoke(IPC_CHANNELS.gitClone, null)).ok).toBe(false)
      expect(
        (
          await invoke(IPC_CHANNELS.gitClone, {
            url: 'https://github.com/owner/repo.git',
            parentDir,
            folderName: 42
          })
        ).ok
      ).toBe(false)
      expect(services.gitService.cloneRepository).toHaveBeenCalledTimes(1)
    })
  })

  describe('project environment handlers and feature gating', () => {
    it('returns environment status, runs setup, and opens fixed install pages', async () => {
      const status = makeEnvironmentStatus()
      services.environmentService.status.mockResolvedValue(status)
      services.environmentService.setup.mockResolvedValue({
        outcome: {
          attempted: true,
          toolsInstalled: true,
          buildVerified: true,
          error: null,
          guidance: []
        },
        status
      })

      expect(await invoke(IPC_CHANNELS.environmentStatus, 'project-1')).toEqual({
        ok: true,
        value: status
      })
      expect(services.environmentService.status).toHaveBeenCalledWith(
        'project-1',
        false
      )

      expect(
        await invoke(IPC_CHANNELS.environmentStatus, 'project-1', true)
      ).toEqual({ ok: true, value: status })
      expect(services.environmentService.status).toHaveBeenCalledWith(
        'project-1',
        true
      )
      expect(
        (await invoke(IPC_CHANNELS.environmentStatus, 'project-1', 'yes')).ok
      ).toBe(false)

      const setupResult = await invoke(
        IPC_CHANNELS.environmentSetup,
        'project-1'
      )
      expect(setupResult).toMatchObject({ ok: true })
      expect(services.environmentService.setup).toHaveBeenCalledWith(
        'project-1'
      )

      expect(
        await invoke(IPC_CHANNELS.environmentOpenInstall, 'rokit')
      ).toEqual({ ok: true, value: undefined })
      expect(electronMock.shell.openExternal).toHaveBeenCalledWith(
        'https://github.com/rojo-rbx/rokit'
      )

      expect(
        (await invoke(IPC_CHANNELS.environmentOpenInstall, 'agent')).ok
      ).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.environmentOpenInstall, 'unknown')).ok
      ).toBe(false)
      expect(electronMock.shell.openExternal).toHaveBeenCalledTimes(1)
    })

    it('invalidates cached environment status when the active agent or project changes', async () => {
      const settings: Settings = {
        activeAgentId: AGENT_IDS.deepseekHarness,
        agentOverridePaths: {
          [AGENT_IDS.deepseekHarness]: '',
          [AGENT_IDS.omp]: ''
        },
        activeProjectId: '',
        desktopNotifications: true,
        autoCheckUpdates: true,
        defaultPermissionMode: 'ask',
        uiDensity: 'comfortable',
        editorFontSize: 13,
        startupView: 'projects',
        themeMode: 'dark',
        customAgents: [],
        defaultModelByAgent: {},
        defaultEffortByAgent: {},
        defaultPermissionByAgent: {},
        featureAgents: {
          chat: { agentId: null, modelId: null },
          assets: { agentId: null, modelId: null },
          git: { agentId: null, modelId: null }
        }
      }
      services.settingsService.setAgentOverridePath.mockReturnValue(settings)
      services.settingsService.setActiveAgentId.mockReturnValue(settings)

      await invoke(
        IPC_CHANNELS.settingsSetAgentOverride,
        AGENT_IDS.deepseekHarness,
        'C:\\tools\\dsh.cmd'
      )
      await invoke(IPC_CHANNELS.settingsSetActiveAgent, AGENT_IDS.omp)
      await invoke(IPC_CHANNELS.projectsRemove, 'project-1')

      expect(services.environmentService.invalidate).toHaveBeenCalledWith()
      expect(services.environmentService.invalidate).toHaveBeenCalledWith(
        'project-1'
      )
    })

    it('blocks StyLua, Selene, Rojo, and chat when their feature gates are disabled', async () => {
      const project = makeProject({
        id: 'project-1',
        path: path.join(tempRoot, 'gated-project')
      })
      services.projectService.findById.mockReturnValue(project)
      services.environmentService.status.mockResolvedValue(
        makeEnvironmentStatusWithBlocked({
          'code.format': 'StyLua is not installed for this project.',
          'code.lint': 'Selene is not installed for this project.',
          'studio.rojo': 'Rojo is not installed for this project.',
          chat: 'No AI agent is ready.'
        })
      )

      const format = await invoke(
        IPC_CHANNELS.filesFormatStylua,
        'project-1',
        'src/init.luau',
        'local x = 1'
      )
      expect(format).toEqual({
        ok: false,
        error: 'StyLua is not installed for this project.'
      })
      expect(services.toolchainService.formatWithStyLua).not.toHaveBeenCalled()

      const lint = await invoke(IPC_CHANNELS.filesLintSelene, 'project-1')
      expect(lint).toEqual({
        ok: true,
        value: {
          available: false,
          diagnostics: [],
          message: 'Selene is not installed for this project.'
        }
      })
      expect(services.toolchainService.lintWithSelene).not.toHaveBeenCalled()

      const rojo = await invoke(IPC_CHANNELS.studioRojoStart, 'project-1')
      expect(rojo).toEqual({
        ok: false,
        error: 'Rojo is not installed for this project.'
      })
      expect(services.studioService.startRojo).not.toHaveBeenCalled()

      const chat = await invoke(IPC_CHANNELS.chatCreateSession, 'project-1')
      expect(chat).toEqual({
        ok: false,
        error: 'No AI agent is ready.'
      })
      expect(services.chatService.createSession).not.toHaveBeenCalled()
    })
  })

  describe('shutdown guard and error redaction', () => {
    it('rejects mutating handlers while shutting down but still allows reads', async () => {
      services.isShuttingDown.mockReturnValue(true)

      const mutations: Array<[string, unknown[]]> = [
        [IPC_CHANNELS.filesWrite, ['project-1', 'a.txt', 'content']],
        [IPC_CHANNELS.projectsRegister, ['C:\\Users\\victim']],
        [IPC_CHANNELS.projectsRemove, ['project-1']],
        [IPC_CHANNELS.gitCommit, ['project-1', 'message']],
        [IPC_CHANNELS.gitDiscard, ['project-1', ['a.txt']]],
        [IPC_CHANNELS.chatSendMessage, ['session-1', 'hello']],
        [IPC_CHANNELS.studioSaveScreenshot, ['project-1', 'data:image/png;base64,AA==']],
        [IPC_CHANNELS.appSetUnsavedChanges, [true]]
      ]

      for (const [channel, args] of mutations) {
        const result = await invoke(channel, ...args)
        expect(result).toEqual({ ok: false, error: SHUTTING_DOWN_ERROR })
      }

      expect(services.filesService.write).not.toHaveBeenCalled()
      expect(services.projectService.register).not.toHaveBeenCalled()
      expect(services.projectService.remove).not.toHaveBeenCalled()
      expect(services.gitService.commit).not.toHaveBeenCalled()
      expect(services.gitService.discardPaths).not.toHaveBeenCalled()
      expect(services.chatService.sendMessage).not.toHaveBeenCalled()
      expect(services.setUnsavedChanges).not.toHaveBeenCalled()

      services.projectService.listAsync.mockResolvedValue([makeProject()])
      const listResult = await invoke<Project[]>(IPC_CHANNELS.projectsList)
      expect(listResult.ok).toBe(true)
      expect(services.projectService.listAsync).toHaveBeenCalled()
    })

    it('redacts secrets from errors returned and logged by handle()', async () => {
      const secretError = new Error(
        'request failed Authorization: Bearer supersecret123 sk-1234567890abcdef'
      )
      services.filesService.write.mockRejectedValue(secretError)

      const result = await invoke(
        IPC_CHANNELS.filesWrite,
        'project-1',
        'a.txt',
        'content'
      )

      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error).not.toContain('supersecret123')
        expect(result.error).not.toContain('sk-1234567890abcdef')
        expect(result.error).toContain('Bearer [redacted]')
        expect(result.error).toContain('[redacted-key]')
      }
      const logged = services.logger.warn.mock.calls[0]?.[1] as
        | { error?: string }
        | undefined
      expect(logged?.error).not.toContain('supersecret123')
      expect(logged?.error).not.toContain('sk-1234567890abcdef')
    })
  })

  describe('setup IPC handlers', () => {
    it('validates setup inputs and auto-approves only the default projects dir', async () => {
      const setupTemp = mkdtempSync(path.join(os.tmpdir(), 'roblue-ipc-setup-'))
      const prevDefault = process.env.ROBLUE_DEFAULT_PROJECTS_DIR
      const prevSkip = process.env.ROBLUE_SKIP_ONBOARDING
      process.env.ROBLUE_DEFAULT_PROJECTS_DIR = path.join(setupTemp, 'Projects')
      delete process.env.ROBLUE_SKIP_ONBOARDING

      try {
        const machineMock = {
          scan: vi.fn(async () => ({
            checkedAt: '2026-01-01T00:00:00.000Z',
            platform: 'win32',
            managedToolsDir: setupTemp,
            defaultProjectsDir: path.join(setupTemp, 'Projects'),
            ready: false,
            coreReady: false,
            studioReady: false,
            agentReady: false,
            summary: 'Setup recommended',
            requiredMissing: [],
            tools: [],
            studio: {
              installed: false,
              versionDir: null,
              studioExecutable: null,
              mcpExecutable: null,
              batchPath: null,
              override: false
            },
            rojoPlugin: {
              installed: false,
              source: 'none',
              path: null,
              pluginsDir: null,
              message: null
            },
            agents: [],
            activeAgentId: AGENT_IDS.deepseekHarness,
            wingetAvailable: false
          }))
        }
        const installerMock = {
          installTool: vi.fn(async () => ({ ok: true })),
          installRokitTools: vi.fn(async () => ({ ok: true })),
          installRojoPlugin: vi.fn(async () => ({ ok: true })),
          launchStudioInstaller: vi.fn(async () => ({ launched: true, message: 'ok' })),
          cancel: vi.fn(async () => undefined)
        }
        const initMock = {
          inspect: vi.fn(async () => ({ needsInit: true })),
          initialize: vi.fn(async () => ({ createdFiles: [] }))
        }
        let completedVersion = 0
        const customServices = createServices()
        Object.assign(customServices.settingsService, {
          getOnboardingCompletedVersion: vi.fn(() => completedVersion),
          setOnboardingCompletedVersion: vi.fn((v: number) => {
            completedVersion = v
          }),
          resetOnboarding: vi.fn(() => {
            completedVersion = 0
          }),
          getDefaultProjectsDir: vi.fn(() => '')
        })
        Object.assign(customServices, {
          setupServices: {
            machineEnvironmentService: machineMock,
            toolInstallerService: installerMock,
            projectInitService: initMock
          }
        })
        electronMock.handlers.clear()
        registerIpcHandlers(customServices as unknown as IpcServices)

        const stateBefore = await invoke<{ shouldShowOnStartup: boolean }>(
          IPC_CHANNELS.setupGetState
        )
        expect(stateBefore.ok && stateBefore.value.shouldShowOnStartup).toBe(true)

        const badTool = await invoke(IPC_CHANNELS.setupInstallTool, { toolId: 'evil' })
        expect(badTool.ok).toBe(false)

        const badRokit = await invoke(IPC_CHANNELS.setupInstallRokitTools, {
          tools: ['rojo'],
          trustApproved: 'yes'
        })
        expect(badRokit.ok).toBe(false)

        const badMode = await invoke(IPC_CHANNELS.setupLaunchStudioInstaller, 'curl-pipe')
        expect(badMode.ok).toBe(false)

        const defaultDirRes = await invoke<string>(IPC_CHANNELS.setupGetDefaultProjectsDir)
        expect(defaultDirRes.ok).toBe(true)

        const badInit = await invoke(IPC_CHANNELS.setupInitializeProject, {
          projectId: 'project-1',
          files: ['../escape']
        })
        expect(badInit.ok).toBe(false)

        const completeRes = await invoke<{ completed: boolean; shouldShowOnStartup: boolean }>(
          IPC_CHANNELS.setupCompleteOnboarding
        )
        expect(completeRes.ok && completeRes.value.completed).toBe(true)
        expect(completeRes.ok && completeRes.value.shouldShowOnStartup).toBe(false)

        const resetRes = await invoke<{ completed: boolean }>(IPC_CHANNELS.setupResetOnboarding)
        expect(resetRes.ok && resetRes.value.completed).toBe(false)
      } finally {
        if (prevDefault === undefined) delete process.env.ROBLUE_DEFAULT_PROJECTS_DIR
        else process.env.ROBLUE_DEFAULT_PROJECTS_DIR = prevDefault
        if (prevSkip === undefined) delete process.env.ROBLUE_SKIP_ONBOARDING
        else process.env.ROBLUE_SKIP_ONBOARDING = prevSkip
        rmSync(setupTemp, { recursive: true, force: true })
      }
    })
  })

  describe('3D Asset Forge IPC handlers', () => {
    it('validates asset payloads and blocks mutating asset channels during shutdown', async () => {
      const assetsService = {
        list: vi.fn(async () => []),
        listTemplates: vi.fn(() => []),
        importBuffer: vi.fn(async () => ({})),
        generate: vi.fn(async () => ({})),
        delete: vi.fn(async () => undefined)
      }
      let shuttingDown = false
      const customServices = createServices()
      Object.assign(customServices, {
        assetsService: assetsService as unknown as IpcServices['assetsService'],
        isShuttingDown: () => shuttingDown
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      const badList = await invoke(IPC_CHANNELS.assetsList, '')
      expect(badList.ok).toBe(false)

      const badBuffer = await invoke(IPC_CHANNELS.assetsImportBuffer, {
        projectId: 'project-1',
        fileName: 'model.glb',
        bytes: 'not-a-buffer'
      })
      expect(badBuffer.ok).toBe(false)

      const badGen = await invoke(IPC_CHANNELS.assetsGenerate, 'invalid')
      expect(badGen.ok).toBe(false)

      const okList = await invoke(IPC_CHANNELS.assetsList, 'project-1')
      expect(okList.ok).toBe(true)

      shuttingDown = true
      const blockedDelete = await invoke(IPC_CHANNELS.assetsDelete, 'project-1', 'asset-1')
      expect(blockedDelete).toEqual({ ok: false, error: SHUTTING_DOWN_ERROR })
      expect(assetsService.delete).not.toHaveBeenCalled()
    })

    it('validates Phase A4 Open Cloud, upload, insert, LOD, split, and budget IPC handlers', async () => {
      const robloxUploadService = {
        getConfigStatus: vi.fn(() => ({
          configured: false,
          encryptionAvailable: true,
          hasApiKey: false,
          maskedKeyHint: null,
          creatorType: 'user',
          creatorId: ''
        })),
        updateConfig: vi.fn(() => ({
          configured: true,
          encryptionAvailable: true,
          hasApiKey: true,
          maskedKeyHint: '••••9999',
          creatorType: 'user',
          creatorId: '42'
        }))
      }
      const assetsService = {
        uploadToRoblox: vi.fn(async () => ({})),
        insertIntoStudio: vi.fn(async () => ({})),
        generateLods: vi.fn(async () => ({})),
        getProjectBudget: vi.fn(async () => ({ totalAssets: 0 }))
      }
      let shuttingDown = false
      const customServices = createServices()
      Object.assign(customServices, {
        assetsService: assetsService as unknown as IpcServices['assetsService'],
        robloxUploadService:
          robloxUploadService as unknown as IpcServices['robloxUploadService'],
        isShuttingDown: () => shuttingDown
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      const ocGet = await invoke(IPC_CHANNELS.settingsGetRobloxOpenCloud)
      expect(ocGet.ok).toBe(true)

      const ocBad = await invoke(IPC_CHANNELS.settingsSetRobloxOpenCloud, 'bad')
      expect(ocBad.ok).toBe(false)

      const insertBad = await invoke(IPC_CHANNELS.assetsInsertIntoStudio, {
        projectId: 'p1',
        assetId: 'a1'
      })
      expect(insertBad.ok).toBe(false)

      const budgetOk = await invoke(IPC_CHANNELS.assetsProjectBudget, 'project-1')
      expect(budgetOk.ok).toBe(true)

      shuttingDown = true
      const blockedUpload = await invoke(IPC_CHANNELS.assetsUploadRoblox, 'p1', 'a1')
      expect(blockedUpload).toEqual({ ok: false, error: SHUTTING_DOWN_ERROR })
      expect(assetsService.uploadToRoblox).not.toHaveBeenCalled()
    })

    it('validates and forwards playbook IPC channels and chatSendMessage options', async () => {
      const playbookService = {
        list: vi.fn(() => ({ chapters: [], roles: [] })),
        getChapter: vi.fn((id: string) => ({
          id,
          title: 'DataStore',
          category: 'Persistence',
          summary: 'Summary',
          tags: [],
          tokenEstimate: 100,
          content: 'content'
        })),
        getProjectConfig: vi.fn((projectId: string) => ({
          projectId,
          enabledChapterIds: [],
          autoMatch: true,
          defaultRoleId: null
        })),
        setProjectConfig: vi.fn((projectId: string, update: Record<string, unknown>) => ({
          projectId,
          enabledChapterIds: [],
          autoMatch: Boolean(update.autoMatch ?? true),
          defaultRoleId: null
        })),
        mapProject: vi.fn(async (projectId: string) => ({
          projectId,
          markdown: 'map',
          existingAgentsMd: null,
          mergedAgentsMd: 'merged',
          includedStudioSummary: false,
          scriptCount: 1,
          moduleCount: 0
        })),
        applyProjectMap: vi.fn(async () => ({ saved: true, path: 'AGENTS.md' }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        playbookService: playbookService as unknown as IpcServices['playbookService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.playbookList)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.playbookGetChapter, 'datastore-saves')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.playbookGetProjectConfig, 'project-1')).ok).toBe(true)
      expect(
        (await invoke(IPC_CHANNELS.playbookSetProjectConfig, 'project-1', { autoMatch: false })).ok
      ).toBe(true)
      expect(
        (await invoke(IPC_CHANNELS.playbookSetProjectConfig, 'project-1', 'bad')).ok
      ).toBe(false)

      const sendOk = await invoke(IPC_CHANNELS.chatSendMessage, 'session-1', 'hello', {
        roleId: 'architect',
        chapterIds: ['datastore-saves']
      })
      expect(sendOk.ok).toBe(true)
      expect(customServices.chatService.sendMessage).toHaveBeenCalledWith(
        'session-1',
        'hello',
        { roleId: 'architect', chapterIds: ['datastore-saves'] }
      )

      const sendBad = await invoke(IPC_CHANNELS.chatSendMessage, 'session-1', 'hello', {
        chapterIds: ['']
      })
      expect(sendBad.ok).toBe(false)
    })

    it('validates and forwards kits:* IPC channels', async () => {
      const kitInstallerService = {
        listKits: vi.fn(() => []),
        previewInstall: vi.fn(() => ({
          projectId: 'project-1',
          requestedKitIds: ['vfx-juice'],
          resolvedKitIds: ['vfx-juice'],
          files: [],
          conflictCount: 0
        })),
        installKits: vi.fn(async () => ({
          projectId: 'project-1',
          installedKitIds: ['vfx-juice'],
          writtenFiles: ['src/client/Kits/VfxJuice.luau'],
          skippedFiles: [],
          setupNotes: [],
          seleneResult: null,
          rojoBuildOk: null,
          rojoBuildMessage: null
        }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        kitInstallerService: kitInstallerService as unknown as IpcServices['kitInstallerService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.kitsList, 'project-1')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.kitsPreview, 'project-1', ['vfx-juice'])).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.kitsPreview, 'project-1', 'bad')).ok).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.kitsInstall, { projectId: 'project-1', kitIds: ['vfx-juice'] }))
          .ok
      ).toBe(true)
      expect((await invoke(IPC_CHANNELS.kitsInstall, 'bad')).ok).toBe(false)
    })

    it('validates assets:visual-critique payloads', async () => {
      const assetsService = {
        visualCritique: vi.fn(async () => ({
          status: 'looks-good' as const,
          message: 'Looks good.',
          asset: null
        }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        assetsService: assetsService as unknown as IpcServices['assetsService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.assetsVisualCritique, 'bad')).ok).toBe(false)
      expect(
        (
          await invoke(IPC_CHANNELS.assetsVisualCritique, {
            projectId: 'p1',
            assetId: 'a1',
            images: [{ angle: 'iso', dataUrl: 'https://evil.example/a.png' }]
          })
        ).ok
      ).toBe(false)
      const ok = await invoke(IPC_CHANNELS.assetsVisualCritique, {
        projectId: 'p1',
        assetId: 'a1',
        images: [{ angle: 'iso', dataUrl: 'data:image/png;base64,AAAA' }]
      })
      expect(ok.ok).toBe(true)
      expect(assetsService.visualCritique).toHaveBeenCalledTimes(1)
    })

    it('validates and forwards creator-store:* IPC channels', async () => {
      const creatorStoreService = {
        search: vi.fn(async () => ({ items: [], page: 0, totalResults: 0, hasMore: false })),
        inspectAsset: vi.fn(async () => ({
          item: { assetId: '123' },
          safety: { badge: 'no-scripts', summary: '', scriptCount: 0, inspectedSource: false, isVerifiedCreator: false, findings: [], note: null }
        })),
        insertIntoStudio: vi.fn(async () => ({
          inserted: true,
          studioId: 's1',
          studioName: 'Place',
          parentPath: 'game.Workspace',
          robloxAssetId: 'rbxassetid://123',
          presetApplied: false,
          message: 'Inserted.'
        }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        creatorStoreService: creatorStoreService as unknown as IpcServices['creatorStoreService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect(
        (await invoke(IPC_CHANNELS.creatorStoreSearch, { query: 'tree', category: 'models' })).ok
      ).toBe(true)
      expect(
        (await invoke(IPC_CHANNELS.creatorStoreSearch, { query: 'tree', category: 'invalid' })).ok
      ).toBe(false)
      expect((await invoke(IPC_CHANNELS.creatorStoreInspect, '123')).ok).toBe(true)
      expect(
        (
          await invoke(IPC_CHANNELS.creatorStoreInsert, {
            projectId: 'project-1',
            studioId: 's1',
            assetId: '123',
            assetName: 'Tree',
            category: 'models',
            safetyBadge: 'no-scripts',
            safetyAcknowledged: false
          })
        ).ok
      ).toBe(true)
      expect(
        (
          await invoke(IPC_CHANNELS.creatorStoreInsert, {
            projectId: 'project-1',
            studioId: 's1',
            assetId: '123',
            assetName: 'Tree',
            category: 'models',
            safetyBadge: 'bad-badge',
            safetyAcknowledged: false
          })
        ).ok
      ).toBe(false)
    })

    it('validates and forwards QA playtest and request-changes IPC channels', async () => {
      const customServices = createServices()
      Object.assign(customServices.chatService, {
        runQaPlaytest: vi.fn(async () => ({ id: 'p1', kind: 'changes', files: [] })),
        cancelQaPlaytest: vi.fn(),
        attachQaSnapshot: vi.fn(async () => ({ id: 'p1', kind: 'changes', files: [] })),
        readQaImage: vi.fn(async () => 'data:image/png;base64,AAAA'),
        readChatMedia: vi.fn(async () => ({
          kind: 'image',
          mimeType: 'image/png',
          fileName: 'preview.png',
          resolvedPath: 'C:/proj/preview.png',
          size: 4,
          bytes: new Uint8Array([1, 2, 3, 4])
        })),
        resolveChatMediaPathForReveal: vi.fn(async () => 'C:/proj/preview.png'),
        requestChanges: vi.fn(async () => ({
          dispatched: false,
          sessionId: 's1',
          prompt: 'revise',
          reason: 'detached'
        }))
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect(
        (await invoke(IPC_CHANNELS.chatRunQaPlaytest, { sessionId: 's1', turnId: 't1' })).ok
      ).toBe(true)
      expect((await invoke(IPC_CHANNELS.chatRunQaPlaytest, 'bad')).ok).toBe(false)
      expect((await invoke(IPC_CHANNELS.chatCancelQaPlaytest, 's1', 't1')).ok).toBe(true)
      expect(
        (await invoke(IPC_CHANNELS.chatAttachQaSnapshot, { sessionId: 's1', turnId: 't1' })).ok
      ).toBe(true)
      expect((await invoke(IPC_CHANNELS.chatReadQaImage, 'C:/snap/qa-after.png')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.chatReadMedia, 'p1', 'preview.png')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.chatReadMedia, '', 'preview.png')).ok).toBe(false)
      expect((await invoke(IPC_CHANNELS.chatRevealMedia, 'p1', 'preview.png')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.chatRevealMedia, 'p1', '')).ok).toBe(false)
      expect(
        (
          await invoke(IPC_CHANNELS.chatRequestChanges, {
            sessionId: 's1',
            turnId: 't1',
            feedback: 'Fix error'
          })
        ).ok
      ).toBe(true)
      expect(
        (await invoke(IPC_CHANNELS.chatRequestChanges, { sessionId: 's1', turnId: 't1', feedback: '' }))
          .ok
      ).toBe(false)
    })

    it('validates and forwards roblue-mcp:* IPC channels', async () => {
      const roblueMcpServer = {
        getStatus: vi.fn(() => ({
          enabled: false,
          listening: false,
          endpoint: null,
          executablePath: 'Roblue.exe',
          hasToken: false,
          maskedTokenHint: null,
          encryptionAvailable: true,
          lastCall: null,
          submittedPlans: [],
          error: null
        })),
        setEnabled: vi.fn(async () => ({ enabled: true, listening: true })),
        rotateToken: vi.fn(() => ({ token: 'rbl_test', status: { hasToken: true } })),
        revokeToken: vi.fn(() => ({ hasToken: false })),
        revealToken: vi.fn(() => 'rbl_test'),
        dismissPlan: vi.fn(() => ({ submittedPlans: [] }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        roblueMcpServer: roblueMcpServer as unknown as IpcServices['roblueMcpServer']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.roblueMcpStatus)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.roblueMcpSetEnabled, true)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.roblueMcpSetEnabled, 'bad')).ok).toBe(false)
      expect((await invoke(IPC_CHANNELS.roblueMcpRotateToken)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.roblueMcpRevokeToken)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.roblueMcpRevealToken)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.roblueMcpDismissPlan, 'plan-1')).ok).toBe(true)
    })

    it('validates and forwards audit:* IPC channels', async () => {
      const robloxAuditService = {
        scanProject: vi.fn(async () => ({
          projectId: 'project-1',
          scannedFiles: 1,
          durationMs: 2,
          counts: { critical: 0, warning: 0, info: 0, total: 0 },
          findings: []
        })),
        buildAiReviewPrompt: vi.fn(async () => ({
          prompt: 'Review',
          includedFiles: [],
          truncated: false
        }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        robloxAuditService: robloxAuditService as unknown as IpcServices['robloxAuditService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.auditScan, { projectId: 'project-1' })).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.auditScan, 'bad')).ok).toBe(false)
      expect(
        (await invoke(IPC_CHANNELS.auditBuildAiPrompt, { projectId: 'project-1', findings: [] }))
          .ok
      ).toBe(true)
    })

    it('validates and forwards market:* IPC channels', async () => {
      const robloxMarketService = {
        getSnapshot: vi.fn(async () => ({
          snapshotId: null,
          fetchedAt: null,
          sourceStatus: 'empty',
          stale: true,
          warning: null,
          hasPreviousSnapshot: false,
          games: [],
          genres: []
        })),
        refresh: vi.fn(async () => ({
          snapshotId: 's1',
          fetchedAt: new Date().toISOString(),
          sourceStatus: 'live',
          stale: false,
          warning: null,
          hasPreviousSnapshot: false,
          games: [],
          genres: []
        })),
        getGameHistory: vi.fn(() => [])
      }
      const customServices = createServices()
      Object.assign(customServices, {
        robloxMarketService: robloxMarketService as unknown as IpcServices['robloxMarketService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.marketGetSnapshot)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.marketRefresh)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.marketGameHistory, '12345', 10)).ok).toBe(true)
    })

    it('validates media:* IPC channels and enforces clip picker approval', async () => {
      const clipPath = path.join(tempRoot, 'clip.mp4')
      const promoVideoService = {
        getFfmpegStatus: vi.fn(async () => ({
          available: true,
          source: 'path',
          path: 'ffmpeg',
          version: '7.1',
          managedInstallSupported: true,
          downloadSizeHint: '~90 MB',
          downloadSource: 'github',
          message: null
        })),
        installManagedFfmpeg: vi.fn(async () => ({ available: true })),
        draftPromoCopy: vi.fn(async () => ({
          hook: 'h',
          subtitle: 's',
          caption: 'c',
          hashtags: ['#Roblox'],
          source: 'template'
        })),
        renderPromo: vi.fn(async () => ({
          rendered: true,
          outputPath: path.join(tempRoot, 'out.mp4'),
          durationSec: 5,
          message: 'ok'
        })),
        cancelRender: vi.fn(async () => undefined)
      }
      const customServices = createServices()
      Object.assign(customServices, {
        promoVideoService: promoVideoService as unknown as IpcServices['promoVideoService']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.mediaFfmpegStatus)).ok).toBe(true)
      expect(
        (
          await invoke(IPC_CHANNELS.mediaRenderPromo, {
            projectId: 'project-1',
            clipPath,
            templateId: 'showcase',
            framing: 'blur-pad',
            hookText: 'Hi'
          })
        ).ok
      ).toBe(false)

      electronMock.dialog.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: [clipPath]
      })
      expect((await invoke(IPC_CHANNELS.mediaPickClip)).ok).toBe(true)
      electronMock.dialog.showSaveDialog.mockResolvedValue({
        canceled: false,
        filePath: path.join(tempRoot, 'out.mp4')
      })
      expect(
        (
          await invoke(IPC_CHANNELS.mediaRenderPromo, {
            projectId: 'project-1',
            clipPath,
            templateId: 'showcase',
            framing: 'blur-pad',
            hookText: 'Hi'
          })
        ).ok
      ).toBe(true)
      expect((await invoke(IPC_CHANNELS.mediaCancelRender)).ok).toBe(true)
    })

    it('validates and forwards companion:* IPC channels', async () => {
      const phoneCompanionServer = {
        getStatus: vi.fn(() => ({
          enabled: false,
          listening: false,
          bindAddress: null,
          port: null,
          url: null,
          pairingUrl: null,
          qrSvg: null,
          connectedClients: 0,
          interfaces: [],
          warning: null
        })),
        enable: vi.fn(async () => ({ enabled: true, listening: true })),
        disable: vi.fn(async () => ({ enabled: false, listening: false })),
        rotateToken: vi.fn(() => ({ enabled: true, listening: true }))
      }
      const customServices = createServices()
      Object.assign(customServices, {
        phoneCompanionServer: phoneCompanionServer as unknown as IpcServices['phoneCompanionServer']
      })
      electronMock.handlers.clear()
      registerIpcHandlers(customServices as unknown as IpcServices)

      expect((await invoke(IPC_CHANNELS.companionStatus)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.companionEnable, '127.0.0.1')).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.companionRotateToken)).ok).toBe(true)
      expect((await invoke(IPC_CHANNELS.companionDisable)).ok).toBe(true)
    })
  })
})
