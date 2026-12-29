import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RojoPluginStatus } from '@shared/contracts'
import { ROJO_CREATOR_STORE_ASSET_ID } from './toolCatalog'

export const MANAGED_TOOLS_DIR_ENV = 'ROBLUE_MANAGED_TOOLS_DIR'
export const DEFAULT_PROJECTS_DIR_ENV = 'ROBLUE_DEFAULT_PROJECTS_DIR'
export const ROBLOX_DIR_ENV = 'ROBLUE_ROBLOX_DIR'

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) {
    return env[name]
  }
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) {
      return value
    }
  }
  return undefined
}

function resolveHomeDir(env: NodeJS.ProcessEnv): string {
  return (
    envValue(env, 'USERPROFILE') ??
    envValue(env, 'HOME') ??
    os.homedir()
  )
}

function isFile(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

export function getManagedToolsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = envValue(env, MANAGED_TOOLS_DIR_ENV)?.trim()
  if (override) {
    return path.resolve(override)
  }
  const home = resolveHomeDir(env)
  if (platform === 'win32') {
    const localAppData =
      envValue(env, 'LOCALAPPDATA')?.trim() || path.join(home, 'AppData', 'Local')
    return path.join(localAppData, 'Roblue', 'tools')
  }
  return path.join(home, '.roblue', 'tools')
}

export function managedGitCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const dir = getManagedToolsDir(env, platform)
  if (platform === 'win32') {
    return [
      path.join(dir, 'git', 'cmd', 'git.exe'),
      path.join(dir, 'git', 'bin', 'git.exe')
    ]
  }
  return [path.join(dir, 'git', 'bin', 'git')]
}

export function managedGhCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const dir = getManagedToolsDir(env, platform)
  if (platform === 'win32') {
    return [
      path.join(dir, 'gh', 'bin', 'gh.exe'),
      path.join(dir, 'gh', 'gh.exe')
    ]
  }
  return [path.join(dir, 'gh', 'bin', 'gh')]
}

export function managedFfmpegCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const dir = getManagedToolsDir(env, platform)
  if (platform === 'win32') {
    return [
      path.join(dir, 'ffmpeg', 'bin', 'ffmpeg.exe'),
      path.join(dir, 'ffmpeg', 'ffmpeg.exe')
    ]
  }
  return [
    path.join(dir, 'ffmpeg', 'bin', 'ffmpeg'),
    path.join(dir, 'ffmpeg', 'ffmpeg')
  ]
}

export function isManagedToolPath(
  candidatePath: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!candidatePath) {
    return false
  }
  const root = path.resolve(getManagedToolsDir(env, platform))
  const resolved = path.resolve(candidatePath)
  const normRoot = platform === 'win32' ? root.toLowerCase() : root
  const normResolved = platform === 'win32' ? resolved.toLowerCase() : resolved
  const sep = platform === 'win32' ? '\\' : path.sep
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
  return normResolved === normRoot || normResolved.startsWith(rootWithSep)
}

export function getDefaultProjectsDir(
  env: NodeJS.ProcessEnv = process.env
): string {
  const override = envValue(env, DEFAULT_PROJECTS_DIR_ENV)?.trim()
  if (override) {
    return path.resolve(override)
  }
  return path.join(resolveHomeDir(env), 'Documents', 'Roblue Projects')
}

export function getRobloxRootDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | null {
  const override = envValue(env, ROBLOX_DIR_ENV)?.trim()
  if (override) {
    return path.resolve(override)
  }
  const home = resolveHomeDir(env)
  if (platform === 'win32') {
    const localAppData =
      envValue(env, 'LOCALAPPDATA')?.trim() ||
      (home ? path.join(home, 'AppData', 'Local') : '')
    return localAppData ? path.join(localAppData, 'Roblox') : null
  }
  if (platform === 'darwin') {
    return path.join(home, 'Documents', 'Roblox')
  }
  return null
}

function hasInstalledPluginEntry(dirPath: string): boolean {
  if (!isDirectory(dirPath)) {
    return false
  }
  try {
    const entries = readdirSync(dirPath)
    return entries.length > 0
  } catch {
    return false
  }
}

function findCreatorStoreRojoPlugin(robloxRoot: string): string | null {
  const directStoreDir = path.join(
    robloxRoot,
    'InstalledPlugins',
    ROJO_CREATOR_STORE_ASSET_ID
  )
  if (hasInstalledPluginEntry(directStoreDir)) {
    return directStoreDir
  }

  if (isDirectory(robloxRoot)) {
    let rootEntries: string[] = []
    try {
      rootEntries = readdirSync(robloxRoot)
    } catch {
      rootEntries = []
    }
    for (const entry of rootEntries) {
      if (!/^\d+$/.test(entry)) {
        continue
      }
      const userStoreDir = path.join(
        robloxRoot,
        entry,
        'InstalledPlugins',
        ROJO_CREATOR_STORE_ASSET_ID
      )
      if (hasInstalledPluginEntry(userStoreDir)) {
        return userStoreDir
      }
    }
  }
  return null
}

const ROJO_PLUGIN_MAX_BYTES = 10 * 1024 * 1024
const ROJO_PLUGIN_VERSION_MARKER = Buffer.from('\x05\x00\x00\x00Value\x01', 'latin1')
const ROJO_PLUGIN_VERSION_NAME = Buffer.from('Version', 'ascii')
const SEMVER_EXACT_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

export function readRojoPluginVersion(filePath: string): string | null {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size === 0 || info.size > ROJO_PLUGIN_MAX_BYTES) {
      return null
    }
    const buf = readFileSync(filePath)
    const head = buf.subarray(0, Math.min(64, buf.length)).toString('utf8').trimStart()
    const isBinaryRbxm = head.startsWith('<roblox!')
    if (!isBinaryRbxm && head.startsWith('<roblox')) {
      const xml = buf.toString('utf8')
      const match =
        /<string\s+name="Name">Version<\/string>[\s\S]{0,400}?<string\s+name="Value">(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)<\/string>/.exec(
          xml
        )
      return match?.[1] ?? null
    }

    let searchFrom = 0
    while (searchFrom < buf.length) {
      const nameIdx = buf.indexOf(ROJO_PLUGIN_VERSION_NAME, searchFrom)
      if (nameIdx < 0) break
      const windowEnd = Math.min(buf.length, nameIdx + ROJO_PLUGIN_VERSION_NAME.length + 64)
      const markerIdx = buf.indexOf(
        ROJO_PLUGIN_VERSION_MARKER,
        nameIdx + ROJO_PLUGIN_VERSION_NAME.length
      )
      if (markerIdx >= 0 && markerIdx < windowEnd) {
        const lenOffset = markerIdx + ROJO_PLUGIN_VERSION_MARKER.length
        if (lenOffset + 4 <= buf.length) {
          const len = buf.readUInt32LE(lenOffset)
          const valStart = lenOffset + 4
          if (len >= 3 && len <= 32 && valStart + len <= buf.length) {
            const candidate = buf.toString('utf8', valStart, valStart + len)
            if (SEMVER_EXACT_PATTERN.test(candidate)) {
              return candidate
            }
          }
        }
      }
      searchFrom = nameIdx + ROJO_PLUGIN_VERSION_NAME.length
    }
    return null
  } catch {
    return null
  }
}

export function detectRojoPlugin(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): RojoPluginStatus {
  const robloxRoot = getRobloxRootDir(env, platform)
  if (!robloxRoot) {
    return {
      installed: false,
      source: 'none',
      version: null,
      path: null,
      pluginsDir: null,
      message: 'Could not determine Roblox local data folder.',
      hasDuplicateCloudPlugin: false
    }
  }

  const pluginsDir = path.join(robloxRoot, 'Plugins')
  const cloudPluginPath = findCreatorStoreRojoPlugin(robloxRoot)

  if (isDirectory(pluginsDir)) {
    let entries: string[] = []
    try {
      entries = readdirSync(pluginsDir)
    } catch {
      entries = []
    }
    const exactMatch = entries.find((name) =>
      /^rojo(?:managedplugin)?\.(?:rbxm|rbxmx)$/i.test(name)
    )
    const broadMatch =
      exactMatch ??
      entries.find((name) => /rojo.*\.(?:rbxm|rbxmx)$/i.test(name))
    if (broadMatch) {
      const fullPath = path.join(pluginsDir, broadMatch)
      if (isFile(fullPath)) {
        return {
          installed: true,
          source: 'local',
          version: readRojoPluginVersion(fullPath),
          path: fullPath,
          pluginsDir,
          message: cloudPluginPath
            ? 'Local Rojo plugin is ready, but a duplicate Creator Store copy was also detected. Disable the duplicate in Roblox Studio → Plugins → Manage Plugins.'
            : null,
          hasDuplicateCloudPlugin: Boolean(cloudPluginPath)
        }
      }
    }
  }

  if (cloudPluginPath) {
    return {
      installed: true,
      source: 'creator-store',
      version: null,
      path: cloudPluginPath,
      pluginsDir,
      message:
        'Detected a Creator Store Rojo plugin. Click Install to install the exact CLI-matching local Rojo.rbxm via "rojo plugin install", then disable the cloud copy in Studio.',
      hasDuplicateCloudPlugin: true
    }
  }

  return {
    installed: false,
    source: 'none',
    version: null,
    path: null,
    pluginsDir,
    message:
      'Rojo Studio plugin is required and was not found in your Roblox Plugins folder. Click Install to run "rojo plugin install".',
    hasDuplicateCloudPlugin: false
  }
}
