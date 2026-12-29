import { readFileSync } from 'node:fs'
import path from 'node:path'

export const ALLOWED_DOWNLOAD_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'setup.rbxcdn.com'
] as const

export const ROBLOX_STUDIO_INSTALLER_URL =
  'https://setup.rbxcdn.com/RobloxStudioInstaller.exe'
export const ROBLOX_CREATOR_HUB_URL = 'https://create.roblox.com/'
export const ROJO_CREATOR_STORE_ASSET_ID = '13916111004'
export const ROJO_CREATOR_STORE_URL =
  'https://create.roblox.com/store/asset/13916111004/Rojo'

export const TEST_TOOL_CATALOG_PATH_ENV = 'ROBLUE_TEST_TOOL_CATALOG_PATH'

export type CatalogToolId = 'git' | 'rokit' | 'gh'

export interface ToolCatalogEntry {
  id: CatalogToolId
  version: string
  url: string
  sha256: string
  verifyRelativePaths: string[]
  archiveFormat: 'zip'
}

export interface ToolCatalog {
  tools: Record<CatalogToolId, ToolCatalogEntry>
  studioInstallerUrl: string
  allowLocalhostHttp: boolean
}

export const DEFAULT_TOOL_CATALOG: ToolCatalog = {
  tools: {
    git: {
      id: 'git',
      version: '2.56.1.windows.2',
      url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
      sha256: 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28',
      verifyRelativePaths: ['cmd/git.exe'],
      archiveFormat: 'zip'
    },
    rokit: {
      id: 'rokit',
      version: '1.2.0',
      url: 'https://github.com/rojo-rbx/rokit/releases/download/v1.2.0/rokit-1.2.0-windows-x86_64.zip',
      sha256: 'f9ba1704014ff67d51e8005f605955c7c26d2429a5312a9419dc477fc310e96d',
      verifyRelativePaths: ['rokit.exe'],
      archiveFormat: 'zip'
    },
    gh: {
      id: 'gh',
      version: '2.108.0',
      url: 'https://github.com/cli/cli/releases/download/v2.108.0/gh_2.108.0_windows_amd64.zip',
      sha256: 'fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7',
      verifyRelativePaths: ['bin/gh.exe'],
      archiveFormat: 'zip'
    }
  },
  studioInstallerUrl: ROBLOX_STUDIO_INSTALLER_URL,
  allowLocalhostHttp: false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function mergeCatalogEntry(
  fallback: ToolCatalogEntry,
  raw: unknown
): ToolCatalogEntry {
  if (!isRecord(raw)) {
    return fallback
  }
  const version =
    typeof raw.version === 'string' && raw.version.trim()
      ? raw.version.trim()
      : fallback.version
  const url =
    typeof raw.url === 'string' && raw.url.trim()
      ? raw.url.trim()
      : fallback.url
  const sha256 =
    typeof raw.sha256 === 'string' && raw.sha256.trim()
      ? raw.sha256.trim().toLowerCase()
      : fallback.sha256
  const verifyRelativePaths =
    Array.isArray(raw.verifyRelativePaths) &&
    raw.verifyRelativePaths.length > 0 &&
    raw.verifyRelativePaths.every(
      (item) => typeof item === 'string' && item.trim().length > 0
    )
      ? raw.verifyRelativePaths.map((item) => String(item).trim())
      : fallback.verifyRelativePaths
  return {
    id: fallback.id,
    version,
    url,
    sha256,
    verifyRelativePaths,
    archiveFormat: 'zip'
  }
}

export interface ManagedFfmpegCatalogEntry {
  version: string
  url: string
  sha256: string
  downloadSizeHint: string
  downloadSource: string
  verifyRelativePaths: string[]
}

export const FFMPEG_MANAGED_ENTRY: ManagedFfmpegCatalogEntry = {
  version: '7.1',
  url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2025-02-28-12-59/ffmpeg-n7.1-latest-win64-gpl-7.1.zip',
  sha256: '0000000000000000000000000000000000000000000000000000000000000000',
  downloadSizeHint: '~90 MB (opt-in, not bundled)',
  downloadSource: 'github.com/BtbN/FFmpeg-Builds',
  verifyRelativePaths: ['bin/ffmpeg.exe']
}

export function loadToolCatalog(
  env: NodeJS.ProcessEnv = process.env
): ToolCatalog {
  const overridePath =
    env[TEST_TOOL_CATALOG_PATH_ENV]?.trim() ??
    Object.entries(env).find(
      ([key]) => key.toLowerCase() === TEST_TOOL_CATALOG_PATH_ENV.toLowerCase()
    )?.[1]?.trim()

  if (!overridePath) {
    return DEFAULT_TOOL_CATALOG
  }

  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(overridePath), 'utf8')
  )
  if (!isRecord(parsed)) {
    throw new Error('Test tool catalog override must be a JSON object.')
  }
  const toolsObj = isRecord(parsed.tools) ? parsed.tools : {}
  const studioInstallerUrl =
    typeof parsed.studioInstallerUrl === 'string' &&
    parsed.studioInstallerUrl.trim()
      ? parsed.studioInstallerUrl.trim()
      : DEFAULT_TOOL_CATALOG.studioInstallerUrl

  return {
    tools: {
      git: mergeCatalogEntry(DEFAULT_TOOL_CATALOG.tools.git, toolsObj.git),
      rokit: mergeCatalogEntry(
        DEFAULT_TOOL_CATALOG.tools.rokit,
        toolsObj.rokit
      ),
      gh: mergeCatalogEntry(DEFAULT_TOOL_CATALOG.tools.gh, toolsObj.gh)
    },
    studioInstallerUrl,
    allowLocalhostHttp: parsed.allowLocalhostHttp === true
  }
}
