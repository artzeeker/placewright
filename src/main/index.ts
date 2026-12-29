import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  Notification,
  session,
  shell
} from 'electron'
import {
  IPC_CHANNELS,
  type AgentInstallProgressEvent,
  type AppInfo,
  type AppUpdateStatus,
  type AssetGenerationEvent,
  type AssetUploadEvent,
  type ChatEvent,
  type DirectApiProviderId,
  type FileChangedEvent,
  type PromoRenderProgressEvent
} from '@shared/contracts'
import {
  DEFAULT_THEME_PREFERENCE,
  ROBLUE_THEME_TOKENS,
  resolveThemeMode,
  type ThemePreference
} from '@shared/themeTokens'
import { AppDatabase } from './database/database'
import { ProjectRepository } from './database/projectRepository'
import { SettingsRepository } from './database/settingsRepository'
import { ChatRepository } from './database/chatRepository'
import { McpRepository } from './database/mcpRepository'
import { AssetRepository } from './database/assetRepository'
import { MarketRepository } from './database/marketRepository'
import { AssetsService } from './assets/assetsService'
import { RobloxUploadService } from './assets/robloxUploadService'
import { SecretVault } from './security/secretVault'
import { ProjectService } from './projects/projectService'
import { SettingsService } from './settings/settingsService'
import { AgentService } from './agents/agentService'
import { AgentModelsService } from './agents/agentModelsService'
import { AgentInstallerService } from './agents/agentInstallerService'
import { DIRECT_API_PROVIDER_PRESETS } from './agents/directApiModels'
import { GitHubAuthService } from './git/githubAuthService'
import { ProcessSupervisor } from './process/processSupervisor'
import { Logger } from './logging/logger'
import { registerIpcHandlers } from './ipc/registerIpc'
import { ChatService } from './chat/chatService'
import { ToolchainService } from './scaffold/toolchainService'
import { ScaffoldService } from './scaffold/scaffoldService'
import { FilesService } from './files/filesService'
import { ProjectFileWatcher } from './files/fileWatcher'
import { GitService } from './git/gitService'
import { StudioService } from './studio/studioService'
import { ProjectEnvironmentService } from './environment/projectEnvironmentService'
import { MachineEnvironmentService } from './setup/machineEnvironmentService'
import { ToolInstallerService } from './setup/toolInstallerService'
import { ProjectInitService } from './setup/projectInitService'
import { ToolchainUpdateService } from './setup/toolchainUpdateService'
import { AiCommitService } from './git/aiCommitService'
import { SceneSyncService } from './studio/sceneSyncService'
import { AutoUpdateService } from './updater/autoUpdateService'
import { McpService } from './mcp/mcpService'
import { RoblueMcpServer } from './mcp/roblueMcpServer'
import { runRoblueMcpBridgeCli } from './mcp/roblueMcpBridge'
import { PlaybookService } from './playbook/playbookService'
import { KitInstallerService } from './kits/kitInstallerService'
import { CreatorStoreService } from './studio/creatorStoreService'
import { RobloxAuditService } from './audit/robloxAuditService'
import { RobloxMarketService } from './market/robloxMarketService'
import { PromoVideoService } from './media/promoVideoService'
import { PhoneCompanionServer } from './companion/phoneCompanionServer'

interface Runtime {
  database: AppDatabase
  logger: Logger
  supervisor: ProcessSupervisor
  settingsService: SettingsService
  chatService: ChatService
  studioService: StudioService
  gitService: GitService
  toolInstallerService: ToolInstallerService
  sceneSyncService: SceneSyncService
  autoUpdateService: AutoUpdateService
  assetsService: AssetsService
  roblueMcpServer: RoblueMcpServer
  promoVideoService: PromoVideoService
  phoneCompanionServer: PhoneCompanionServer
  fileWatcher: ProjectFileWatcher
  userDataPath: string
  databasePath: string
  logPath: string
  appInfo: () => AppInfo
}

let mainWindow: BrowserWindow | null = null
let runtime: Runtime | null = null
let cleanupStarted = false
let cleanupPromise: Promise<void> | null = null
let shuttingDown = false
let hasUnsavedChanges = false
let allowCloseWithUnsaved = false

app.setName('Roblue')

const userDataOverride = process.env.ROBLUE_USER_DATA
if (userDataOverride) {
  const resolved = path.resolve(userDataOverride)
  mkdirSync(resolved, { recursive: true })
  app.setPath('userData', resolved)
}

function buildContentSecurityPolicy(): string {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  let devOrigin: string | null = null
  if (rendererUrl) {
    try {
      const parsed = new URL(rendererUrl)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        devOrigin = parsed.origin
      }
    } catch {
      devOrigin = null
    }
  }

  if (!devOrigin) {
    return [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self' blob: data:",
      "worker-src 'self' blob:",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'"
    ].join('; ')
  }

  const wsOrigin = devOrigin.replace(/^http/i, 'ws')
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' ${devOrigin}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' blob: data: ${devOrigin} ${wsOrigin} ws: http:`,
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}

function resolveAppIconPath(
  preferredExt: 'ico' | 'png' = process.platform === 'win32' ? 'ico' : 'png'
): string | null {
  const candidates =
    preferredExt === 'ico' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  for (const name of candidates) {
    const candidate = path.join(app.getAppPath(), 'build', name)
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function initializeRuntime(): Runtime {
  const userDataPath = app.getPath('userData')
  mkdirSync(userDataPath, { recursive: true })

  const logPath = path.join(userDataPath, 'logs', 'roblue.log')
  const logger = new Logger(logPath)
  const databasePath = path.join(userDataPath, 'roblue.db')
  const database = new AppDatabase(databasePath)

  const projectRepository = new ProjectRepository(database.connection)
  const settingsRepository = new SettingsRepository(database.connection)
  const chatRepository = new ChatRepository(database.connection)
  const mcpRepository = new McpRepository(database.connection)
  const assetRepository = new AssetRepository(database.connection)
  const marketRepository = new MarketRepository(database.connection)
  const robloxMarketService = new RobloxMarketService({
    repository: marketRepository,
    logger
  })
  const projectService = new ProjectService(projectRepository)
  const settingsService = new SettingsService(settingsRepository)
  const secretVault = new SecretVault(path.join(userDataPath, 'secrets.vault.json'))
  const githubAuthService = new GitHubAuthService({
    vault: secretVault,
    settingsService,
    logger
  })
  const getDirectApiAuth = (): {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null => {
    const cfg = settingsService.getDirectApiConfig()
    if (!secretVault.isAvailable()) return null
    let apiKey: string | null = null
    try {
      apiKey = secretVault.get(`directApi.key.${cfg.provider}`)
    } catch {
      return null
    }
    if (!apiKey?.trim()) return null
    if (cfg.provider === 'custom' && !cfg.baseUrl.trim()) return null
    return {
      provider: cfg.provider,
      apiKey: apiKey.trim(),
      baseUrl: cfg.baseUrl,
      customModel: cfg.customModel
    }
  }
  const getDirectApiStatus = (): {
    ready: boolean
    providerName: string
    model: string | null
    message: string | null
  } => {
    const cfg = settingsService.getDirectApiConfig()
    const preset = DIRECT_API_PROVIDER_PRESETS[cfg.provider]
    const auth = getDirectApiAuth()
    const ready = Boolean(auth?.apiKey)
    return {
      ready,
      providerName: preset?.name ?? cfg.provider,
      model: cfg.customModel || preset?.defaultModel || null,
      message: ready
        ? null
        : cfg.provider === 'custom' && secretVault.has(`directApi.key.${cfg.provider}`) && !cfg.baseUrl
          ? 'Enter a Base URL for your custom OpenAI-compatible provider.'
          : 'Add an API key in Agent & Settings to use Roblue without installing a CLI agent.'
    }
  }
  const agentService = new AgentService({
    getCustomAgents: () => settingsService.getCustomAgents(),
    getDirectApiStatus
  })
  const supervisor = new ProcessSupervisor()
  const agentInstallerService = new AgentInstallerService({
    agentService,
    settingsService,
    supervisor,
    logger,
    emitProgress: (event: AgentInstallProgressEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.agentInstallProgress, event)
        }
      }
    }
  })
  const agentModelsService = new AgentModelsService({
    agentService,
    settingsService,
    supervisor,
    logger,
    defaultCwd: userDataPath,
    appVersion: app.getVersion(),
    getDirectApiAuth
  })
  const studioService = new StudioService({
    projectService,
    supervisor,
    appVersion: app.getVersion(),
    logger
  })
  const creatorStoreService = new CreatorStoreService({
    studioService,
    logger
  })
  const mcpService = new McpService({
    repository: mcpRepository,
    getStudioSnapshot: (refresh) =>
      studioService.getInstallationSnapshot(refresh),
    githubAuth: githubAuthService,
    supervisor,
    logger,
    appVersion: app.getVersion()
  })
  const playbookService = new PlaybookService({
    settingsRepository,
    projectService,
    studioService,
    logger
  })
  let phoneCompanionServerRef: PhoneCompanionServer | null = null
  const chatService = new ChatService({
    repository: chatRepository,
    projectService,
    settingsService,
    agents: agentService,
    getDirectApiAuth,
    mcpService,
    playbookService,
    studioService,
    supervisor,
    logger,
    appVersion: app.getVersion(),
    snapshotRoot: path.join(userDataPath, 'change-snapshots'),
    emitEvent: (event: ChatEvent) => {
      phoneCompanionServerRef?.pushChatEvent(event)
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.chatEvent, event)
        }
      }
    },
    onNotify: ({ title, body }) => {
      if (process.platform === 'win32' && !app.isPackaged) {
        return
      }
      if (!mainWindow?.isFocused() && Notification.isSupported()) {
        try {
          const notificationIcon = resolveAppIconPath()
          new Notification({
            title,
            body,
            ...(notificationIcon ? { icon: notificationIcon } : {})
          }).show()
        } catch (error) {
          logger.warn('Failed to show desktop notification', {
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
    }
  })
  const toolchainService = new ToolchainService()
  const kitInstallerService = new KitInstallerService({
    projectService,
    toolchainService,
    logger
  })
  let toolchainUpdateServiceRef: ToolchainUpdateService | null = null
  const scaffoldService = new ScaffoldService({
    toolchain: toolchainService,
    logger,
    appVersion: app.getVersion(),
    resolvePins: async () => {
      if (!toolchainUpdateServiceRef) {
        const { TOOLCHAIN_PINS } = await import('./scaffold/toolchainPins')
        return { ...TOOLCHAIN_PINS }
      }
      return (await toolchainUpdateServiceRef.resolveLatestPins(false)).pins
    }
  })
  const filesService = new FilesService(projectService)
  const robloxAuditService = new RobloxAuditService({
    projectService,
    filesService,
    playbookService,
    logger
  })
  const gitService = new GitService({
    projectService,
    githubAuth: githubAuthService
  })
  const fileWatcher = new ProjectFileWatcher({
    logger,
    onChange: (event: FileChangedEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.filesChanged, event)
        }
      }
    }
  })
  const projectEnvironmentService = new ProjectEnvironmentService({
    projectService,
    toolchain: toolchainService,
    getAgentDetection: () => {
      const settings = settingsService.getSettings()
      const agentId = settings.activeAgentId
      return agentService.detect(
        agentId,
        settings.agentOverridePaths[agentId] ?? ''
      )
    },
    getStudioSnapshot: (refresh) =>
      studioService.getInstallationSnapshot(refresh)
  })
  const machineEnvironmentService = new MachineEnvironmentService({
    agentService,
    settingsService,
    studioService
  })
  const toolInstallerService = new ToolInstallerService({
    machineService: machineEnvironmentService,
    toolchainService,
    projectEnvironmentService,
    settingsService,
    supervisor,
    logger,
    openExternal: (url) => shell.openExternal(url),
    openPath: (targetPath) => shell.openPath(targetPath),
    emitProgress: (event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.setupProgress, event)
        }
      }
    }
  })
  const projectInitService = new ProjectInitService({
    projectService,
    toolchainService,
    environmentService: projectEnvironmentService,
    appVersion: app.getVersion(),
    logger
  })
  const toolchainUpdateService = new ToolchainUpdateService({
    projectService,
    toolchainService,
    environmentService: projectEnvironmentService,
    logger
  })
  toolchainUpdateServiceRef = toolchainUpdateService
  const aiCommitService = new AiCommitService({
    projectService,
    gitService,
    agentService,
    settingsService,
    supervisor,
    logger,
    appVersion: app.getVersion(),
    getDirectApiAuth
  })
  const sceneSyncService = new SceneSyncService({
    projectService,
    studioService,
    toolchainService,
    logger,
    openPath: (targetPath) => shell.openPath(targetPath),
    emitUpdated: (event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.sceneUpdated, event)
        }
      }
    }
  })
  const emitUploadEvent = (event: AssetUploadEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.assetsUploadEvent, event)
      }
    }
  }
  const robloxUploadService = new RobloxUploadService({
    vault: secretVault,
    settingsService,
    logger,
    emitEvent: emitUploadEvent
  })
  const assetsService = new AssetsService({
    repository: assetRepository,
    projectService,
    agentService,
    settingsService,
    supervisor,
    logger,
    appVersion: app.getVersion(),
    getDirectApiAuth,
    robloxUploadService,
    studioService,
    emitUploadEvent,
    emitGenerationEvent: (event: AssetGenerationEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.assetsGenerationEvent, event)
        }
      }
    }
  })

  const roblueMcpServer = new RoblueMcpServer({
    userDataPath,
    executablePath: process.execPath,
    secretVault,
    settingsService,
    projectService,
    environmentService: projectEnvironmentService,
    studioService,
    assetsService,
    logger
  })
  const promoVideoService = new PromoVideoService({
    projectService,
    supervisor,
    logger,
    getDirectApiAuth,
    emitProgress: (event: PromoRenderProgressEvent) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.mediaRenderProgress, event)
        }
      }
    }
  })
  const phoneCompanionServer = new PhoneCompanionServer({
    chatService,
    projectService,
    logger
  })
  phoneCompanionServerRef = phoneCompanionServer
  if (settingsService.getRoblueMcpEnabled()) {
    void roblueMcpServer.start().catch((error: unknown) => {
      logger.warn('Failed to start local Roblue MCP server', {
        error: error instanceof Error ? error.message : String(error)
      })
    })
  }

  const autoUpdateService = new AutoUpdateService({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    getAutoCheckEnabled: () => settingsService.getAutoCheckUpdates(),
    emitStatus: (status: AppUpdateStatus) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.updaterStatusChanged, status)
        }
      }
    },
    logger,
    onBeforeInstall: async () => {
      allowCloseWithUnsaved = true
      hasUnsavedChanges = false
      await cleanupRuntime()
    }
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
    agentModelsService,
    agentInstallerService,
    githubAuthService,
    secretVault,
    mcpService,
    playbookService,
    kitInstallerService,
    creatorStoreService,
    roblueMcpServer,
    robloxAuditService,
    robloxMarketService,
    promoVideoService,
    phoneCompanionServer,
    supervisor,
    logger,
    defaultProbeCwd: userDataPath,
    chatService,
    scaffoldService,
    filesService,
    gitService,
    studioService,
    environmentService: projectEnvironmentService,
    setupServices: {
      machineEnvironmentService,
      toolInstallerService,
      projectInitService
    },
    toolchainUpdateService,
    aiCommitService,
    sceneSyncService,
    autoUpdateService,
    assetsService,
    robloxUploadService,
    toolchainService,
    fileWatcher,
    setUnsavedChanges: (dirty) => {
      hasUnsavedChanges = dirty
    },
    onThemePreferenceChanged: (preference) => {
      applyWindowTheme(mainWindow, preference)
    },
    isShuttingDown: () => shuttingDown || cleanupStarted
  })

  logger.info('Roblue started', {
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
    settingsService,
    chatService,
    studioService,
    gitService,
    toolInstallerService,
    sceneSyncService,
    autoUpdateService,
    assetsService,
    roblueMcpServer,
    promoVideoService,
    phoneCompanionServer,
    fileWatcher,
    userDataPath,
    databasePath,
    logPath,
    appInfo
  }
}

function applyWindowTheme(
  window: BrowserWindow | null,
  preference: ThemePreference
): void {
  if (nativeTheme.themeSource !== preference) {
    nativeTheme.themeSource = preference
  }
  const mode = resolveThemeMode(preference, nativeTheme.shouldUseDarkColors)
  const windowTheme = ROBLUE_THEME_TOKENS[mode].window
  if (!window || window.isDestroyed()) {
    return
  }
  try {
    window.setBackgroundColor(windowTheme.background)
  } catch {
    // Platform or window teardown may reject background updates.
  }
  if (process.platform === 'win32') {
    try {
      window.setTitleBarOverlay({
        color: windowTheme.titleBarOverlayColor,
        symbolColor: windowTheme.titleBarSymbolColor,
        height: windowTheme.titleBarHeight
      })
    } catch {
      // Older or headless environments may not support titleBarOverlay updates.
    }
  }
}

function createWindow(): void {
  const iconPath = resolveAppIconPath()
  const initialPreference =
    runtime?.settingsService.getThemeMode() ?? DEFAULT_THEME_PREFERENCE
  if (nativeTheme.themeSource !== initialPreference) {
    nativeTheme.themeSource = initialPreference
  }
  const initialMode = resolveThemeMode(
    initialPreference,
    nativeTheme.shouldUseDarkColors
  )
  const windowTheme = ROBLUE_THEME_TOKENS[initialMode].window
  const window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    backgroundColor: windowTheme.background,
    title: 'Roblue',
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: windowTheme.titleBarOverlayColor,
            symbolColor: windowTheme.titleBarSymbolColor,
            height: windowTheme.titleBarHeight
          }
        }
      : {}),
    ...(iconPath ? { icon: iconPath } : {}),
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
    allowCloseWithUnsaved = false
  })

  window.on('close', (event) => {
    if (hasUnsavedChanges && !allowCloseWithUnsaved) {
      event.preventDefault()
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning',
        buttons: ['Stay', 'Discard and close'],
        defaultId: 0,
        cancelId: 0,
        title: 'Unsaved changes',
        message: 'You have unsaved changes in the Code editor.',
        detail: 'Closing Roblue now will discard your unsaved edits.'
      })
      if (choice === 1) {
        allowCloseWithUnsaved = true
        hasUnsavedChanges = false
        window.close()
      }
    }
  })

  window.once('ready-to-show', () => {
    window.maximize()
    window.show()
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.username === '' &&
        parsed.password === ''
      ) {
        void shell.openExternal(parsed.toString())
      }
    } catch {
      // Ignore malformed URLs and deny the window open request.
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

const isMcpBridgeMode = process.argv.slice(1).includes('mcp')
const allowMultipleInstances = process.env.ROBLUE_ALLOW_MULTIPLE_INSTANCES === '1'
const hasSingleInstanceLock =
  !isMcpBridgeMode && (allowMultipleInstances || app.requestSingleInstanceLock())

if (isMcpBridgeMode) {
  void runRoblueMcpBridgeCli({
    userDataPath: app.getPath('userData'),
    version: app.getVersion()
  }).finally(() => {
    app.exit(0)
  })
} else if (!hasSingleInstanceLock) {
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
      app.setAppUserModelId(
        app.isPackaged ? 'com.roblue.app' : 'com.roblue.app.dev'
      )
    }
    const aboutIcon = resolveAppIconPath('png')
    app.setAboutPanelOptions({
      applicationName: 'Roblue',
      applicationVersion: app.getVersion(),
      copyright: 'Copyright © 2026 Roblue',
      website: 'https://github.com/artzeeker/roblue',
      ...(aboutIcon ? { iconPath: aboutIcon } : {})
    })

    Menu.setApplicationMenu(null)
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false)
    })
    session.defaultSession.setPermissionCheckHandler(() => false)
    const contentSecurityPolicy = buildContentSecurityPolicy()
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders: Record<string, string[]> = {}
      for (const [key, value] of Object.entries(details.responseHeaders ?? {})) {
        if (key.toLowerCase() === 'content-security-policy') {
          continue
        }
        responseHeaders[key] = value
      }
      responseHeaders['Content-Security-Policy'] = [contentSecurityPolicy]
      callback({ responseHeaders })
    })

    runtime = initializeRuntime()
    createWindow()
    nativeTheme.on('updated', () => {
      if (
        runtime &&
        runtime.settingsService.getThemeMode() === 'system' &&
        mainWindow &&
        !mainWindow.isDestroyed()
      ) {
        applyWindowTheme(mainWindow, 'system')
      }
    })
    void runtime.autoUpdateService.start()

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
    void cleanupRuntime().finally(() => {
      app.quit()
    })
  })
}

function cleanupRuntime(): Promise<void> {
  if (cleanupPromise) {
    return cleanupPromise
  }
  cleanupStarted = true
  shuttingDown = true
  cleanupPromise = (async () => {
    if (!runtime) {
      return
    }
    const current = runtime
    runtime = null

    try {
      current.autoUpdateService.shutdown()
    } catch (error) {
      current.logger.error('Failed to stop auto-update service', error)
    }

    try {
      current.fileWatcher.shutdown()
    } catch (error) {
      current.logger.error('Failed to stop file watcher', error)
    }

    try {
      await current.assetsService.shutdown()
    } catch (error) {
      current.logger.error('Failed to stop assets service', error)
    }

    try {
      await current.roblueMcpServer.stop()
    } catch (error) {
      current.logger.error('Failed to stop local MCP server', error)
    }

    try {
      await current.promoVideoService.cancelRender()
    } catch (error) {
      current.logger.error('Failed to cancel promo render', error)
    }

    try {
      await current.phoneCompanionServer.stop()
    } catch (error) {
      current.logger.error('Failed to stop LAN phone companion', error)
    }

    try {
      await current.chatService.shutdown()
    } catch (error) {
      current.logger.error('Failed to close chat sessions', error)
    }

    try {
      await current.studioService.shutdown()
    } catch (error) {
      current.logger.error('Failed to close Studio services', error)
    }

    try {
      await current.gitService.shutdown()
    } catch (error) {
      current.logger.error('Failed to close Git processes', error)
    }

    try {
      current.sceneSyncService.shutdown()
    } catch (error) {
      current.logger.error('Failed to stop scene sync watcher', error)
    }

    try {
      await current.toolInstallerService.cancel()
    } catch (error) {
      current.logger.error('Failed to cancel active setup operation', error)
    }

    try {
      await current.supervisor.terminateAll()
    } catch (error) {
      current.logger.error('Failed to terminate child processes', error)
    }

    try {
      current.logger.info('Roblue stopped')
      current.database.close()
    } catch (error) {
      current.logger.error('Failed to close database', error)
    }
  })()
  return cleanupPromise
}
