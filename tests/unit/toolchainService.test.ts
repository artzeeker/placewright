import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupManifest
} from '@shared/contracts'
import { createManifest } from '../../src/main/scaffold/manifest'
import {
  parseRokitTools,
  readRokitTools,
  ToolchainService,
  type ToolCommandOptions,
  type ToolCommandResult,
  type ToolCommandRunner
} from '../../src/main/scaffold/toolchainService'

function touch(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, '')
}

function ok(stdout = ''): ToolCommandResult {
  return { ok: true, code: 0, stdout, stderr: '', error: null }
}

function fail(stderr: string): ToolCommandResult {
  return { ok: false, code: 1, stdout: '', stderr, error: null }
}

interface RunnerOverrides {
  rokitVersion?: ToolCommandResult
  gitVersion?: ToolCommandResult
  gitInit?: ToolCommandResult
  install?: ToolCommandResult
  build?: ToolCommandResult
  toolVersionFailure?: string
}

interface RecordedCall {
  command: string
  args: string[]
  cwd?: string
}

function createRunner(overrides: RunnerOverrides = {}): {
  runner: ToolCommandRunner
  calls: RecordedCall[]
} {
  const calls: RecordedCall[] = []
  const runner: ToolCommandRunner = async (
    command: string,
    args: string[],
    options: ToolCommandOptions
  ) => {
    calls.push({ command, args, cwd: options.cwd })
    const base = path.basename(command).toLowerCase()

    if (base.startsWith('rokit')) {
      if (args[0] === '--version') return overrides.rokitVersion ?? ok('rokit 1.2.0')
      if (args[0] === 'install') return overrides.install ?? ok('installed')
    }
    if (base.startsWith('git')) {
      if (args[0] === '--version') {
        return overrides.gitVersion ?? ok('git version 2.56.1.windows.2')
      }
      if (args[0] === 'init') {
        return overrides.gitInit ?? ok('Initialized empty Git repository')
      }
    }
    if (base.startsWith('rojo')) {
      if (args[0] === '--version') return ok('Rojo 7.7.1')
      if (args[0] === 'build') {
        if (overrides.build) return overrides.build
        const outputIndex = args.indexOf('-o')
        if (outputIndex >= 0 && args[outputIndex + 1]) {
          writeFileSync(args[outputIndex + 1], '<roblox/>')
        }
        return ok('built')
      }
    }
    for (const tool of ['wally', 'selene', 'stylua', 'lune']) {
      if (base.startsWith(tool) && args[0] === '--version') {
        if (overrides.toolVersionFailure === tool) {
          return fail(`${tool} could not start`)
        }
        return ok(`${tool} 1.0.0`)
      }
    }
    return fail(`Unexpected command: ${command} ${args.join(' ')}`)
  }
  return { runner, calls }
}

describe('ToolchainService', () => {
  let tempRoot: string
  let fakeBin: string
  let env: NodeJS.ProcessEnv
  let projectDir: string
  let manifest: RbxSetupManifest

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-toolchain-test-'))
    fakeBin = path.join(tempRoot, 'rokit-bin')
    env = {
      PATH: fakeBin,
      USERPROFILE: path.join(tempRoot, 'home'),
      LOCALAPPDATA: path.join(tempRoot, 'local'),
      ProgramFiles: path.join(tempRoot, 'program-files')
    }
    for (const file of ['rokit.exe', 'git.exe', 'rojo.exe', 'wally.exe', 'selene.exe', 'stylua.exe', 'lune.exe']) {
      touch(path.join(fakeBin, file))
    }
    projectDir = path.join(tempRoot, 'project')
    mkdirSync(projectDir)
    manifest = createManifest({
      projectName: 'Toolchain Test',
      templateId: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
      tools: { selene: true, stylua: true, lune: true },
      gitInit: true,
      createdAt: '2026-01-02T03:04:05.000Z',
      appVersion: '0.1.0'
    })
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  function service(runner: ToolCommandRunner, customEnv: NodeJS.ProcessEnv = env): ToolchainService {
    return new ToolchainService({ env: customEnv, platform: 'win32', runner })
  }

  it('reports available Rokit and Git with parsed versions', async () => {
    const { runner, calls } = createRunner()
    const result = await service(runner).preflight()

    expect(result.rokit).toMatchObject({
      available: true,
      version: '1.2.0',
      message: null
    })
    expect(result.rokit.path).toBe(path.resolve(fakeBin, 'rokit.exe'))
    expect(result.git).toMatchObject({
      available: true,
      version: '2.56.1.windows.2',
      message: null
    })
    expect(result.git.path).toBe(path.resolve(fakeBin, 'git.exe'))
    expect(calls.map((call) => call.args)).toEqual(
      expect.arrayContaining([['--version']])
    )
  })

  it('reports missing tools with remediation messages and runs no commands', async () => {
    const { runner, calls } = createRunner()
    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-pf')
    }

    const result = await service(runner, emptyEnv).preflight()

    expect(result.rokit.available).toBe(false)
    expect(result.rokit.path).toBeNull()
    expect(result.rokit.message).toMatch(/Rokit was not found/i)
    expect(result.git.available).toBe(false)
    expect(result.git.path).toBeNull()
    expect(result.git.message).toMatch(/Git was not found/i)
    expect(calls).toHaveLength(0)
  })

  it('finds Rokit in the default per-user location when it is not on PATH', async () => {
    const home = path.join(tempRoot, 'fallback-home')
    const fallbackRokit = path.join(home, '.rokit', 'bin', 'rokit.exe')
    touch(fallbackRokit)
    const { runner } = createRunner()
    const fallbackEnv = { ...env, PATH: '', USERPROFILE: home }

    const result = await service(runner, fallbackEnv).preflight()

    expect(result.rokit.available).toBe(true)
    expect(result.rokit.path).toBe(path.resolve(fallbackRokit))
  })

  it('reports a broken Rokit launcher instead of pretending it is ready', async () => {
    const { runner } = createRunner({
      rokitVersion: fail('Rokit crashed on startup')
    })
    const result = await service(runner).preflight()

    expect(result.rokit.available).toBe(false)
    expect(result.rokit.version).toBeNull()
    expect(result.rokit.path).not.toBeNull()
    expect(result.rokit.message).toMatch(/could not be run/i)
    expect(result.git.available).toBe(true)
  })

  it('initializes Git in the project and surfaces failures', async () => {
    const { runner, calls } = createRunner()
    await service(runner).initGit(projectDir)
    expect(calls).toContainEqual({
      command: path.resolve(fakeBin, 'git.exe'),
      args: ['init'],
      cwd: projectDir
    })

    const failing = createRunner({ gitInit: fail('fatal: permission denied') })
    await expect(service(failing.runner).initGit(projectDir)).rejects.toThrow(
      /Could not initialize Git.*permission denied/i
    )

    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-pf')
    }
    await expect(service(runner, emptyEnv).initGit(projectDir)).rejects.toThrow(
      /Git was not found/i
    )
  })

  it('installs the pinned toolchain, verifies every selected tool, and checks rojo build', async () => {
    const { runner, calls } = createRunner()
    const outcome = await service(runner).install(projectDir, manifest)

    expect(outcome).toEqual({
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    })
    expect(calls).toContainEqual({
      command: path.resolve(fakeBin, 'rokit.exe'),
      args: ['install'],
      cwd: projectDir
    })
    for (const tool of ['rojo', 'wally', 'selene', 'stylua', 'lune']) {
      expect(
        calls.some(
          (call) =>
            path.basename(call.command).toLowerCase() === `${tool}.exe` &&
            call.args[0] === '--version' &&
            call.cwd === projectDir
        )
      ).toBe(true)
    }
    const buildCall = calls.find(
      (call) => path.basename(call.command).toLowerCase() === 'rojo.exe' && call.args[0] === 'build'
    )
    expect(buildCall).toBeTruthy()
    expect(buildCall?.args).toEqual(
      expect.arrayContaining(['default.project.json', '-o'])
    )
    const outputIndex = buildCall?.args.indexOf('-o') ?? -1
    const outputPath = outputIndex >= 0 ? buildCall?.args[outputIndex + 1] : undefined
    expect(outputPath).toBeTruthy()
    expect(existsSync(outputPath as string)).toBe(false)
  })

  it('returns Rokit trust guidance when a pinned tool is not trusted yet', async () => {
    const { runner, calls } = createRunner({
      install: fail(
        'A tool is not yet trusted and needs your approval.\nERROR The following tool has not been marked as trusted: UpliftGames/wally\nRun `rokit add UpliftGames/wally` to install and trust this tool.'
      )
    })
    const outcome = await service(runner).install(projectDir, manifest)

    expect(outcome.attempted).toBe(true)
    expect(outcome.toolsInstalled).toBe(false)
    expect(outcome.buildVerified).toBe(false)
    expect(outcome.error).toMatch(/could not install the pinned toolchain/i)
    expect(outcome.guidance.join(' ')).toMatch(/rokit trust UpliftGames\/wally/)
    expect(outcome.guidance.join(' ')).toMatch(/Manual fallback/i)
    expect(calls.some((call) => call.args[0] === 'build')).toBe(false)
  })

  it('adds network guidance when Rokit cannot download tools', async () => {
    const { runner } = createRunner({
      install: fail('error sending request: dns error: failed to lookup address')
    })
    const outcome = await service(runner).install(projectDir, manifest)

    expect(outcome.toolsInstalled).toBe(false)
    expect(outcome.guidance.join(' ')).toMatch(/network connection/i)
    expect(outcome.guidance.join(' ')).toMatch(/rokit install/i)
  })

  it('fails verification when a selected tool cannot start and skips the build check', async () => {
    const { runner, calls } = createRunner({ toolVersionFailure: 'wally' })
    const outcome = await service(runner).install(projectDir, manifest)

    expect(outcome.attempted).toBe(true)
    expect(outcome.toolsInstalled).toBe(false)
    expect(outcome.error).toMatch(/wally.*could not be started/i)
    expect(outcome.guidance.join(' ')).toMatch(/rokit install --force/i)
    expect(calls.some((call) => call.args[0] === 'build')).toBe(false)
  })

  it('reports installed tools when the Rojo build check fails', async () => {
    const { runner, calls } = createRunner({
      build: fail('Rojo failed: invalid project')
    })
    const outcome = await service(runner).install(projectDir, manifest)

    expect(outcome.attempted).toBe(true)
    expect(outcome.toolsInstalled).toBe(true)
    expect(outcome.buildVerified).toBe(false)
    expect(outcome.error).toMatch(/Rojo build check.*invalid project/i)
    expect(outcome.guidance.join(' ')).toMatch(/rojo build default\.project\.json/)
    const buildCall = calls.find((call) => call.args[0] === 'build')
    const outputIndex = buildCall?.args.indexOf('-o') ?? -1
    const outputPath = outputIndex >= 0 ? buildCall?.args[outputIndex + 1] : undefined
    expect(existsSync(outputPath as string)).toBe(false)
  })

  it('returns remediation when Rokit is missing during install', async () => {
    const { runner, calls } = createRunner()
    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-pf')
    }
    const outcome = await service(runner, emptyEnv).install(projectDir, manifest)

    expect(outcome.attempted).toBe(true)
    expect(outcome.toolsInstalled).toBe(false)
    expect(outcome.buildVerified).toBe(false)
    expect(outcome.error).toMatch(/Rokit was not found/i)
    expect(outcome.guidance.join(' ')).toMatch(/install Rokit/i)
    expect(calls).toHaveLength(0)
  })

  it('finds Rokit and shims in ROKIT_HOME/bin first and prepends the shim directory to PATH', async () => {
    const rokitHome = path.join(tempRoot, 'custom-rokit')
    const rokitHomeBin = path.join(rokitHome, 'bin')
    const homeRokitBin = path.join(env.USERPROFILE as string, '.rokit', 'bin')
    for (const tool of ['rokit', 'rojo', 'wally', 'selene', 'stylua', 'lune']) {
      touch(path.join(rokitHomeBin, `${tool}.exe`))
    }
    // Lower-priority decoys must not win over ROKIT_HOME/bin.
    touch(path.join(homeRokitBin, 'rokit.exe'))
    touch(path.join(homeRokitBin, 'rojo.exe'))

    const recorded: Array<{
      command: string
      args: string[]
      env?: NodeJS.ProcessEnv
    }> = []
    const runner: ToolCommandRunner = async (command, args, options) => {
      recorded.push({ command, args, env: options.env })
      const base = path.basename(command).toLowerCase()
      if (base.startsWith('rokit')) {
        return args[0] === '--version' ? ok('rokit 1.2.0') : ok('installed')
      }
      if (base.startsWith('rojo') && args[0] === 'build') {
        const outputIndex = args.indexOf('-o')
        if (outputIndex >= 0 && args[outputIndex + 1]) {
          writeFileSync(args[outputIndex + 1], '<roblox/>')
        }
        return ok('built')
      }
      return ok(`${base} 1.0.0`)
    }
    const customEnv = { ...env, ROKIT_HOME: rokitHome }

    const preflight = await service(runner, customEnv).preflight()
    expect(preflight.rokit.path).toBe(path.resolve(rokitHomeBin, 'rokit.exe'))

    const outcome = await service(runner, customEnv).install(projectDir, manifest)
    expect(outcome).toEqual({
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    })
    expect(recorded.length).toBeGreaterThan(0)
    for (const call of recorded) {
      if (path.basename(call.command).toLowerCase().startsWith('git')) {
        continue
      }
      expect(path.dirname(call.command)).toBe(path.resolve(rokitHomeBin))
    }
    const buildCall = recorded.find(
      (call) =>
        path.basename(call.command).toLowerCase() === 'rojo.exe' &&
        call.args[0] === 'build'
    )
    expect(buildCall).toBeTruthy()
    const pathKey =
      Object.keys(buildCall?.env ?? {}).find((key) => key.toLowerCase() === 'path') ??
      'PATH'
    expect(buildCall?.env?.[pathKey]?.startsWith(path.resolve(rokitHomeBin))).toBe(true)
  })

  it('formats Luau through StyLua stdin with --stdin-filepath', async () => {
    const recorded: Array<{
      command: string
      args: string[]
      cwd?: string
      input?: string
    }> = []
    const runner: ToolCommandRunner = async (command, args, options) => {
      recorded.push({
        command,
        args,
        cwd: options.cwd,
        input: options.input
      })
      if (path.basename(command).toLowerCase().startsWith('stylua')) {
        return ok('local x = 1\n')
      }
      return fail(`Unexpected command: ${command}`)
    }

    const result = await service(runner).formatWithStyLua(
      projectDir,
      'src/init.luau',
      'local  x=1\n'
    )
    expect(result).toEqual({ formatted: 'local x = 1\n', changed: true })
    expect(recorded).toHaveLength(1)
    expect(recorded[0].command).toBe(path.resolve(fakeBin, 'stylua.exe'))
    expect(recorded[0].args).toEqual([
      '--stdin-filepath',
      'src/init.luau',
      '-'
    ])
    expect(recorded[0].cwd).toBe(projectDir)
    expect(recorded[0].input).toBe('local  x=1\n')

    const unchangedRunner: ToolCommandRunner = async () => ok('local x = 1\n')
    expect(
      await service(unchangedRunner).formatWithStyLua(
        projectDir,
        'src/init.luau',
        'local x = 1\n'
      )
    ).toEqual({ formatted: 'local x = 1\n', changed: false })

    const failingRunner: ToolCommandRunner = async () =>
      fail('error: expected identifier')
    await expect(
      service(failingRunner).formatWithStyLua(
        projectDir,
        'src/init.luau',
        'local = 1'
      )
    ).rejects.toThrow(/StyLua could not format.*expected identifier/i)

    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-pf')
    }
    await expect(
      service(runner, emptyEnv).formatWithStyLua(
        projectDir,
        'src/init.luau',
        'local x = 1'
      )
    ).rejects.toThrow(/StyLua was not found.*Rokit/i)
  })

  it('lints a project with Selene JSON output and reports missing or failing Selene cleanly', async () => {
    const recorded: Array<{ command: string; args: string[]; cwd?: string }> = []
    const diagnosticLines = [
      JSON.stringify({
        severity: 'Warning',
        code: 'unused_variable',
        message: 'unused variable `x`',
        primary_label: {
          filename: 'src\\init.luau',
          span: { start: 3, start_column: 7, end: 3, end_column: 8 }
        }
      }),
      JSON.stringify({
        severity: 'Error',
        code: 'parse_error',
        message: 'parse error',
        primary_label: {
          filename: 'src/bad.luau',
          span: { start: 1, start_column: 1, end: 2, end_column: 5 }
        }
      })
    ].join('\n')
    const runner: ToolCommandRunner = async (command, args, options) => {
      recorded.push({ command, args, cwd: options.cwd })
      if (path.basename(command).toLowerCase().startsWith('selene')) {
        return {
          ok: false,
          code: 1,
          stdout: diagnosticLines,
          stderr: '',
          error: null
        }
      }
      return fail(`Unexpected command: ${command}`)
    }

    const result = await service(runner).lintWithSelene(projectDir)
    expect(result).toEqual({
      available: true,
      message: null,
      diagnostics: [
        {
          path: 'src/init.luau',
          line: 3,
          column: 7,
          endLine: 3,
          endColumn: 8,
          severity: 'warning',
          code: 'unused_variable',
          message: 'unused variable `x`'
        },
        {
          path: 'src/bad.luau',
          line: 1,
          column: 1,
          endLine: 2,
          endColumn: 5,
          severity: 'error',
          code: 'parse_error',
          message: 'parse error'
        }
      ]
    })
    expect(recorded).toHaveLength(1)
    expect(recorded[0].command).toBe(path.resolve(fakeBin, 'selene.exe'))
    expect(recorded[0].args).toEqual(['--display-style=json', '.'])
    expect(recorded[0].cwd).toBe(projectDir)

    const cleanRunner: ToolCommandRunner = async () => ok('')
    expect(await service(cleanRunner).lintWithSelene(projectDir)).toEqual({
      available: true,
      diagnostics: [],
      message: null
    })

    const brokenRunner: ToolCommandRunner = async () =>
      fail('config error: invalid selene.toml')
    const broken = await service(brokenRunner).lintWithSelene(projectDir)
    expect(broken.available).toBe(true)
    expect(broken.diagnostics).toEqual([])
    expect(broken.message).toMatch(/invalid selene\.toml/i)

    const spawnFailureRunner: ToolCommandRunner = async () => ({
      ok: false,
      code: null,
      stdout: '',
      stderr: '',
      error: 'spawn selene ENOENT'
    })
    const spawnFailure = await service(spawnFailureRunner).lintWithSelene(projectDir)
    expect(spawnFailure.available).toBe(false)
    expect(spawnFailure.diagnostics).toEqual([])
    expect(spawnFailure.message).toMatch(/Selene could not be run.*ENOENT/i)

    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: '',
      USERPROFILE: path.join(tempRoot, 'empty-home'),
      LOCALAPPDATA: path.join(tempRoot, 'empty-local'),
      ProgramFiles: path.join(tempRoot, 'empty-pf')
    }
    const missing = await service(runner, emptyEnv).lintWithSelene(projectDir)
    expect(missing.available).toBe(false)
    expect(missing.diagnostics).toEqual([])
    expect(missing.message).toMatch(/Selene was not found.*Rokit/i)
    expect(recorded).toHaveLength(1)
  })

  it('parses supported tools from rokit.toml and ignores comments, other sections, and unknown tools', () => {
    const parsed = parseRokitTools(
      [
        '# comment',
        '[tools]',
        'rojo = "rojo-rbx/rojo@7.7.1"',
        '"stylua" = \'JohnnyMorganz/StyLua@2.6.0\' # inline',
        'lune = "lune-org/lune@0.11.2"',
        'lute = "lune-org/lute@0.1.0"',
        '',
        '[other]',
        'wally = "UpliftGames/wally@0.3.2"',
        ''
      ].join('\n')
    )
    expect(parsed).toEqual({
      rojo: 'rojo-rbx/rojo@7.7.1',
      stylua: 'JohnnyMorganz/StyLua@2.6.0',
      lune: 'lune-org/lune@0.11.2'
    })
  })

  it('installs from rokit.toml, verifies pinned tools, and builds the project file found', async () => {
    writeFileSync(
      path.join(projectDir, 'rokit.toml'),
      '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\nselene = "Kampfkarren/selene@0.33.0"\n'
    )
    writeFileSync(
      path.join(projectDir, 'default.project.json'),
      '{"name":"Toolchain Test"}\n'
    )
    const { runner, calls } = createRunner()

    const outcome = await service(runner).installFromRokit(projectDir)

    expect(outcome).toEqual({
      attempted: true,
      toolsInstalled: true,
      buildVerified: true,
      error: null,
      guidance: []
    })
    expect(calls).toContainEqual({
      command: path.resolve(fakeBin, 'rokit.exe'),
      args: ['install'],
      cwd: projectDir
    })
    const buildCall = calls.find(
      (call) =>
        path.basename(call.command).toLowerCase() === 'rojo.exe' &&
        call.args[0] === 'build'
    )
    expect(buildCall?.args).toEqual(
      expect.arrayContaining(['default.project.json', '-o'])
    )
    expect(calls.some((call) => call.command.endsWith('wally.exe'))).toBe(false)
  })

  it('skips the Rojo build check when installFromRokit has no project file and rejects missing rokit.toml', async () => {
    await expect(readRokitTools(projectDir)).rejects.toThrow(/No rokit\.toml/i)
    await expect(service(createRunner().runner).installFromRokit(projectDir)).rejects.toThrow(
      /No rokit\.toml/i
    )

    writeFileSync(
      path.join(projectDir, 'rokit.toml'),
      '[tools]\nrojo = "rojo-rbx/rojo@7.7.1"\n'
    )
    const { runner, calls } = createRunner()
    const outcome = await service(runner).installFromRokit(projectDir)
    expect(outcome).toMatchObject({
      attempted: true,
      toolsInstalled: true,
      buildVerified: null,
      error: null
    })
    expect(outcome.guidance.join(' ')).toMatch(/No Rojo project file/i)
    expect(calls.some((call) => call.args[0] === 'build')).toBe(false)
  })

  it('returns a guidance outcome when rokit.toml pins no supported tools', async () => {
    writeFileSync(
      path.join(projectDir, 'rokit.toml'),
      '[tools]\nlute = "lune-org/lute@0.1.0"\n'
    )
    const { runner, calls } = createRunner()
    const outcome = await service(runner).installFromRokit(projectDir)
    expect(outcome).toMatchObject({
      attempted: false,
      toolsInstalled: false,
      buildVerified: null,
      error: expect.stringMatching(/does not pin any supported tools/i)
    })
    expect(calls).toHaveLength(0)
  })
})
