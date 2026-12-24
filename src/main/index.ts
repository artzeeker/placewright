import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, session, shell } from 'electron'
import { IPC_CHANNELS, type AppInfo, type ChatEvent } from '@shared/contracts'
import { AppDatabase } from './database/database'
import { ProjectRepository } from './database/projectRepository'
import { SettingsRepository } from './database/settingsRepository'
import { ChatRepository } from './database/chatRepository'
import { ProjectService } from './projects/projectService'
import { SettingsService } from './settings/settingsService'
import { AgentService } from './agents/agentService'
import { ProcessSupervisor } from './process/processSupervisor'
import { Logger } from './logging/logger'
import { registerIpcHandlers } from './ipc/registerIpc'
import { ChatService } from './chat/chatService'
import { ToolchainService } from './scaffold/toolchainService'
import { ScaffoldService } from './scaffold/scaffoldService'
import { FilesService } from './files/filesService'
import { GitService } from './git/gitService'
import { StudioService } from './studio/studioService'

interface Runtime {
  database: AppDatabase
  logger: Logger
  supervisor: ProcessSupervisor
  chatService: ChatService
  studioService: StudioService
  userDataPath: string
  databasePath: string
  logPath: string
  appInfo: () => AppInfo
}

let mainWindow: BrowserWindow | null = null
let runtime: Runtime | null = null
let cleanupStarted = false

app.setName('Placewright')

const userDataOverride = process.env.PLACEWRIGHT_USER_DATA
if (userDataOverride) {
  const resolved = path.resolve(userDataOverride)
  mkdirSync(resolved, { recursive: true })
  app.setPath('userData', resolved)
}

function initializeRuntime(): Runtime {
  const userDataPath = app.getPath('userData')
  mkdirSync(userDataPath, { recursive: true })

  const logPath = path.join(userDataPath, 'logs', 'placewright.log')
  const logger = new Logger(logPath)
  const databasePath = path.join(userDataPath, 'placewright.db')
  const database = new AppDatabase(databasePath)

  const projectRepository = new ProjectRepository(database.connection)
  const settingsRepository = new SettingsRepository(database.connection)
  const chatRepository = new ChatRepository(database.connection)
  const projectService = new ProjectService(projectRepository)
  const settingsService = new SettingsService(settingsRepository)
  const agentService = new AgentService()
  const supervisor = new ProcessSupervisor()
  const chatService = new ChatService({
    repository: chatRepository,
    projectService,
    settingsService,
    agents: agentService,
    supervisor,
    logger,
    appVersion: app.getVersion(),
    snapshotRoot: path.join(userDataPath, 'change-snapshots'),
    emitEvent: (event: ChatEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.chatEvent, event)
        }
      }
    }
  })
  const scaffoldService = new ScaffoldService({
    toolchain: new ToolchainService(),
    logger,
    appVersion: app.getVersion()
  })
  const filesService = new FilesService(projectService)
  const gitService = new GitService({ projectService })
  const studioService = new StudioService({
    projectService,
    supervisor,
    appVersion: app.getVersion(),
    logger
  })

  const appInfo = (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    userDataPath,
    databasePath,
    logPath,
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node ?? ''
  })

  registerIpcHandlers({
    appInfo,
    projectService,
    settingsService,
    agentService,
    supervisor,
    logger,
    defaultProbeCwd: userDataPath,
    chatService,
    scaffoldService,
    filesService,
    gitService,
    studioService
  })

  logger.info('Placewright started', {
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
    userDataPath
  })

  return {
    database,
    logger,
    supervisor,
    chatService,
    studioService,
    userDataPath,
    databasePath,
    logPath,
    appInfo
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    backgroundColor: '#0a0f15',
    title: 'Placewright',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  mainWindow = window
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null
    }
  })

  window.once('ready-to-show', () => {
    window.show()
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault()
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

const allowMultipleInstances = process.env.PLACEWRIGHT_ALLOW_MULTIPLE_INSTANCES === '1'
const hasSingleInstanceLock = allowMultipleInstances || app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) {
      createWindow()
      return
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.placewright.app')
    }

    Menu.setApplicationMenu(null)
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false)
    })
    session.defaultSession.setPermissionCheckHandler(() => false)

    runtime = initializeRuntime()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('before-quit', (event) => {
    if (cleanupStarted) {
      return
    }
    event.preventDefault()
    cleanupStarted = true

    void (async () => {
      if (runtime) {
        try {
          await runtime.chatService.shutdown()
        } catch (error) {
          runtime.logger.error('Failed to close chat sessions', error)
        }

        try {
          await runtime.studioService.shutdown()
        } catch (error) {
          runtime.logger.error('Failed to close Studio services', error)
        }

        try {
          await runtime.supervisor.terminateAll()
        } catch (error) {
          runtime.logger.error('Failed to terminate child processes', error)
        }

        try {
          runtime.logger.info('Placewright stopped')
          runtime.database.close()
        } catch (error) {
          runtime.logger.error('Failed to close database', error)
        }
        runtime = null
      }
      app.quit()
    })()
  })
}
