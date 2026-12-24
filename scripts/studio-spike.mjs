#!/usr/bin/env node
/**
 * Placewright P0 Studio / Rojo feasibility spike.
 *
 * Inventories the local Roblox Studio installation and Rojo toolchain, then
 * connects to the official StudioMCP.exe proxy over stdio, completes the MCP
 * handshake, lists its tools, and calls list_roblox_studios to see whether a
 * Studio instance is currently available.
 *
 * This script is read-only: it does not open, save, or modify any place.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

function newestStudioVersion(baseDir) {
  if (!existsSync(baseDir)) {
    return null
  }

  const candidates = []
  for (const name of readdirSync(baseDir)) {
    if (!name.startsWith('version-')) continue
    const versionDir = path.join(baseDir, name)
    const mcpExe = path.join(versionDir, 'StudioMCP.exe')
    const studioExe = path.join(versionDir, 'RobloxStudioBeta.exe')
    if (!existsSync(mcpExe) && !existsSync(studioExe)) continue
    let mtime = 0
    try {
      mtime = statSync(versionDir).mtimeMs
    } catch {
      // Ignore unreadable folders.
    }
    candidates.push({ name, versionDir, mcpExe, studioExe, mtime })
  }

  candidates.sort((a, b) => b.mtime - a.mtime)
  return candidates.find((candidate) => existsSync(candidate.studioExe)) ?? candidates[0] ?? null
}

function findOnPath(executable) {
  const pathValue = process.env.PATH ?? process.env.Path ?? ''
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const names =
    process.platform === 'win32'
      ? [`${executable}.exe`, `${executable}.cmd`, `${executable}.bat`, executable]
      : [executable]
  for (const rawEntry of pathValue.split(delimiter)) {
    const entry = rawEntry.trim().replace(/^"(.*)"$/, '$1')
    if (!entry) continue
    for (const name of names) {
      const candidate = path.join(entry, name)
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return path.resolve(candidate)
      }
    }
  }
  return null
}

function commandCapture(file, args, timeoutMs = 5000) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs
  })
  return {
    ok: result.status === 0 && !result.error,
    status: result.status ?? null,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
    error: result.error ? result.error.message : null
  }
}

function isStudioRunning() {
  if (process.platform !== 'win32') {
    return false
  }
  const result = spawnSync(
    'tasklist',
    ['/FI', 'IMAGENAME eq RobloxStudioBeta.exe', '/FO', 'CSV', '/NH'],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 }
  )
  return /RobloxStudioBeta\.exe/i.test(result.stdout ?? '')
}

async function probeStudioMcp(exePath, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const child = spawn(exePath, ['--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    let buffer = ''
    let stderr = ''
    let settled = false
    let tools = []
    let initialize = null
    let activeStudios = null

    const finish = (error = null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.stdin?.end()
      } catch {
        // Ignore.
      }
      setTimeout(() => {
        try {
          child.kill()
        } catch {
          // Ignore.
        }
      }, 100)
      resolve({
        ok: error === null,
        protocolVersion: initialize?.protocolVersion ?? null,
        serverInfo: initialize?.serverInfo ?? null,
        toolCount: tools.length,
        keyTools: {
          start_stop_play: tools.some((tool) => tool.name === 'start_stop_play'),
          get_console_output: tools.some((tool) => tool.name === 'get_console_output'),
          screen_capture: tools.some((tool) => tool.name === 'screen_capture'),
          get_studio_state: tools.some((tool) => tool.name === 'get_studio_state'),
          list_roblox_studios: tools.some((tool) => tool.name === 'list_roblox_studios')
        },
        activeStudios,
        error,
        stderrTail: stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3)
      })
    }

    const timer = setTimeout(() => finish(`Timed out after ${timeoutMs}ms`), timeoutMs)

    child.once('error', (error) => finish(error.message))
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-2000)
    })

    child.stdout.on('data', (chunk) => {
      buffer += String(chunk)
      let newlineIndex
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (!line) continue

        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }

        if (message.id === 1) {
          initialize = message.result ?? null
          child.stdin.write(
            JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n'
          )
        } else if (message.id === 2) {
          tools = message.result?.tools ?? []
          child.stdin.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: { name: 'list_roblox_studios', arguments: {} }
            }) + '\n'
          )
        } else if (message.id === 3) {
          try {
            const text = message.result?.content?.[0]?.text
            const parsed = text ? JSON.parse(text) : null
            activeStudios = parsed?.studios ?? null
          } catch {
            activeStudios = null
          }
          finish()
        }
      }
    })

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'placewright-studio-spike', version: '0.1.0' }
        }
      }) + '\n'
    )
  })
}

async function main() {
  const versionsDir = path.join(process.env.LOCALAPPDATA ?? '', 'Roblox', 'Versions')
  const studio = newestStudioVersion(versionsDir)
  const mcpBatch = path.join(process.env.LOCALAPPDATA ?? '', 'Roblox', 'mcp.bat')

  const rojoPath = findOnPath('rojo')
  const rojo = {
    launcher: rojoPath,
    available: false,
    version: null,
    note: null
  }

  if (rojoPath) {
    const versionResult = commandCapture(rojoPath, ['--version'])
    if (versionResult.ok && versionResult.stdout) {
      rojo.available = true
      rojo.version = versionResult.stdout.split(/\r?\n/)[0]
    } else {
      rojo.note =
        versionResult.stderr ||
        versionResult.error ||
        'Rojo launcher exists but could not be executed (Rokit often needs a project rokit.toml with rojo added).'
    }
  } else {
    rojo.note = 'rojo was not found on PATH.'
  }

  const studioReport = {
    installed: Boolean(studio),
    versionDir: studio?.name ?? null,
    contentFolder: studio?.versionDir ?? null,
    studioExecutable: studio && existsSync(studio.studioExe) ? studio.studioExe : null,
    mcpExecutable: studio && existsSync(studio.mcpExe) ? studio.mcpExe : null,
    mcpBatch: existsSync(mcpBatch) ? mcpBatch : null,
    running: isStudioRunning()
  }

  let studioMcp = {
    ok: false,
    protocolVersion: null,
    serverInfo: null,
    toolCount: 0,
    keyTools: {},
    activeStudios: null,
    error: 'StudioMCP.exe was not found.',
    stderrTail: []
  }

  if (studioReport.mcpExecutable) {
    studioMcp = await probeStudioMcp(studioReport.mcpExecutable)
  }

  const blockers = []
  if (!studioMcp.ok) {
    blockers.push('Studio MCP handshake failed or StudioMCP.exe was not found.')
  }
  if (!studioReport.running || (studioMcp.activeStudios?.length ?? 0) === 0) {
    blockers.push(
      'No running Roblox Studio instance was available, so playtest, console, and screenshot tool calls were not exercised.'
    )
  }
  if (!rojo.available) {
    blockers.push('Rojo is not runnable from this folder yet; verify with a scaffolded project in P3.')
  }

  const report = {
    ok: studioMcp.ok,
    studio: studioReport,
    studioMcp,
    rojo,
    blockers,
    environment: {
      platform: process.platform,
      localAppData: process.env.LOCALAPPDATA ?? null
    }
  }

  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.ok ? 0 : 1
}

await main()
