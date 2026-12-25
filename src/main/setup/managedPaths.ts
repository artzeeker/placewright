import { existsSync, readdirSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RojoPluginStatus } from '@shared/contracts'
import { ROJO_CREATOR_STORE_ASSET_ID } from './toolCatalog'

export const MANAGED_TOOLS_DIR_ENV = 'PLACEWRIGHT_MANAGED_TOOLS_DIR'
export const DEFAULT_PROJECTS_DIR_ENV = 'PLACEWRIGHT_DEFAULT_PROJECTS_DIR'
export const ROBLOX_DIR_ENV = 'PLACEWRIGHT_ROBLOX_DIR'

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
    return path.join(localAppData, 'Placewright', 'tools')
  }
  return path.join(home, '.placewright', 'tools')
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
  return path.join(resolveHomeDir(env), 'Documents', 'Placewright Projects')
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

export function detectRojoPlugin(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): RojoPluginStatus {
  const robloxRoot = getRobloxRootDir(env, platform)
  if (!robloxRoot) {
    return {
      installed: false,
      source: 'none',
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
    path: null,
    pluginsDir,
    message:
      'Rojo Studio plugin is required and was not found in your Roblox Plugins folder. Click Install to run "rojo plugin install".',
    hasDuplicateCloudPlugin: false
  }
}
