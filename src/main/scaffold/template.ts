import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupManifest,
  type ScaffoldTemplateId,
  type ScaffoldToolsSelection,
  type SetupRokitToolId
} from '@shared/contracts'
import { createManifest } from './manifest'
import { SCAFFOLD_TEMPLATES, rokitManifestContent } from './toolchainPins'

export interface ScaffoldFile {
  relativePath: string
  content: string
}

export interface ScaffoldPlan {
  manifest: RbxSetupManifest
  files: ScaffoldFile[]
}

export interface BuildScaffoldPlanOptions {
  projectName: string
  templateId: ScaffoldTemplateId
  tools: ScaffoldToolsSelection
  gitInit: boolean
  createdAt: string
  appVersion: string
  pins?: Record<SetupRokitToolId, string>
}

export function toWallySlug(projectName: string): string {
  const ascii = projectName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return ascii || 'game'
}

function rojoProject(projectName: string): string {
  return `${JSON.stringify(
    {
      name: projectName,
      tree: {
        $className: 'DataModel',
        Workspace: { $path: 'scene/Workspace' },
        Lighting: { $path: 'scene/Lighting' },
        StarterGui: { $path: 'scene/StarterGui' },
        SoundService: { $path: 'scene/SoundService' },
        ReplicatedStorage: {
          $className: 'ReplicatedStorage',
          Shared: { $path: 'src/shared' }
        },
        ServerScriptService: {
          $className: 'ServerScriptService',
          Server: { $path: 'src/server' }
        },
        StarterPlayer: {
          $className: 'StarterPlayer',
          StarterPlayerScripts: {
            $className: 'StarterPlayerScripts',
            Client: { $path: 'src/client' }
          }
        }
      },
      syncbackRules: {
        ignoreTrees: ['Workspace/Terrain', 'Workspace/Camera'],
        syncCurrentCamera: false
      }
    },
    null,
    2
  )}\n`
}

export function buildStarterSceneFiles(): ScaffoldFile[] {
  return [
    {
      relativePath: 'scene/Workspace/init.meta.json',
      content: `${JSON.stringify(
        { className: 'Workspace', ignoreUnknownInstances: true },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/Workspace/Baseplate.model.json',
      content: `${JSON.stringify(
        {
          className: 'Part',
          properties: {
            Anchored: true,
            Locked: true,
            Material: 'SmoothPlastic',
            TopSurface: 'Smooth',
            BottomSurface: 'Smooth',
            Color: { Color3uint8: [91, 93, 105] },
            Size: [2048, 16, 2048],
            CFrame: [0, -8, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]
          }
        },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/Workspace/SpawnLocation.model.json',
      content: `${JSON.stringify(
        {
          className: 'SpawnLocation',
          properties: {
            Anchored: true,
            Material: 'SmoothPlastic',
            TopSurface: 'Smooth',
            BottomSurface: 'Smooth',
            Size: [12, 1, 12],
            CFrame: [0, 0.5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]
          }
        },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/Lighting/init.meta.json',
      content: `${JSON.stringify(
        {
          className: 'Lighting',
          properties: {
            Technology: 'Future',
            LightingStyle: 'Realistic',
            PrioritizeLightingQuality: true,
            GlobalShadows: true,
            ClockTime: 14.5,
            Brightness: 3,
            EnvironmentDiffuseScale: 1,
            EnvironmentSpecularScale: 1
          }
        },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/Lighting/Atmosphere.model.json',
      content: `${JSON.stringify(
        {
          className: 'Atmosphere',
          properties: {
            Density: 0.3,
            Offset: 0.25
          }
        },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/StarterGui/init.meta.json',
      content: `${JSON.stringify(
        { className: 'StarterGui', ignoreUnknownInstances: true },
        null,
        2
      )}\n`
    },
    {
      relativePath: 'scene/SoundService/init.meta.json',
      content: `${JSON.stringify(
        { className: 'SoundService', ignoreUnknownInstances: true },
        null,
        2
      )}\n`
    }
  ]
}

function projectReadme(manifest: RbxSetupManifest): string {
  const toolLines = [
    `- Rojo: ${manifest.toolchain.tools.rojo}`,
    `- Wally: ${manifest.toolchain.tools.wally}`,
    ...(manifest.toolchain.tools.selene ? [`- Selene: ${manifest.toolchain.tools.selene}`] : []),
    ...(manifest.toolchain.tools.stylua ? [`- StyLua: ${manifest.toolchain.tools.stylua}`] : []),
    ...(manifest.toolchain.tools.lune ? [`- Lune: ${manifest.toolchain.tools.lune}`] : [])
  ]

  return [
    `# ${manifest.project.name}`,
    '',
    'Created with **Placewright** from the Luau + Rojo starter.',
    '',
    '## Project layout',
    '',
    '- `src/server/init.server.luau` — server entry script',
    '- `src/client/init.client.luau` — client entry script',
    '- `src/shared/init.luau` — shared module required by both scripts',
    '- `default.project.json` — Rojo project file',
    '- `rokit.toml` — pinned toolchain versions',
    '- `wally.toml` — Wally package manifest',
    '- `.rbxsetup.json` — Placewright scaffold manifest (schema version 1)',
    '',
    '## Toolchain',
    '',
    'Pinned tool specs:',
    '',
    ...toolLines,
    '',
    '~~~powershell',
    'rokit install',
    'rojo build default.project.json -o build/game.rbxlx',
    'rojo serve',
    '~~~',
    '',
    'If Rokit asks you to approve a first-time tool, review it and run the suggested',
    '`rokit trust <owner>/<repo>` command in a terminal, then run `rokit install` again.',
    '',
    '## Files are the source of truth',
    '',
    'Edit files in this folder, not just the place in Studio. Rojo syncs the files into',
    'Studio while you work; Studio MCP is for inspecting, playtesting, and asset work.',
    ''
  ].join('\n')
}

function agentsGuide(projectName: string): string {
  return [
    `# AGENTS.md`,
    '',
    `Guidance for AI coding agents working in **${projectName}**, a Placewright Roblox project.`,
    '',
    '## Project files and scene are the source of truth',
    '',
    '- Both `src/` (Luau code) and `scene/` (Rojo-synced `Workspace`, `Lighting`, `StarterGui`, and `SoundService`) are versioned in Git as the single source of truth.',
    '- Do not treat edits made only inside Roblox Studio as final. Placewright builds `build/<Project>.rbxlx` fresh from Git and uses `rojo syncback` to pull Studio scene edits back into `scene/`.',
    '- Keep `default.project.json`, `syncbackRules`, `src/`, and `scene/` intact unless the task requires changing them.',
    '- `rokit.toml` pins the toolchain. Run `rokit install` if the pinned tools are missing, and `rojo build default.project.json -o build/game.rbxlx` to verify a build.',
    '',
    '## Working with Roblox Studio',
    '',
    '- Use Rojo (`rojo serve`) to sync project files and scene into Studio while you work.',
    '- Use Roblox Studio MCP tools for inspecting the open place, playtesting, running scripts, and asset work.',
    '- Persist intentional script, module, UI, and scene changes back into `src/` and `scene/` so they survive the next rebuild, branch switch, or rollback.',
    '',
    '## Git commits',
    '',
    '- When asked by the user to create a commit, inspect `git status` and `git diff`, stage the relevant files (including updated `scene/` files when applicable), and run `git commit` with a concise Conventional Commit message.',
    '- Placewright will ask the user for permission before executing commit commands.',
    '- Never commit `build/` files, `.rbxl`/`.rbxlx` binaries, or secrets.',
    '',
    '## Safety and secrets',
    '',
    '- Never commit secrets, API keys, passwords, cookies, or `.ROBLOSECURITY` tokens to this repository.',
    '- Keep credentials out of source files, `AGENTS.md`, and `.rbxsetup.json`. Use local environment variables or the operating system credential store instead.',
    '- Do not edit `.git/` or `node_modules/` by hand.',
    ''
  ].join('\n')
}

export function buildScaffoldPlan(options: BuildScaffoldPlanOptions): ScaffoldPlan {
  const manifest = createManifest({
    projectName: options.projectName,
    templateId: options.templateId,
    tools: options.tools,
    gitInit: options.gitInit,
    createdAt: options.createdAt,
    appVersion: options.appVersion,
    pins: options.pins
  })
  const template = SCAFFOLD_TEMPLATES[options.templateId]
  const files: ScaffoldFile[] = []

  files.push({ relativePath: '.gitignore', content: gitignoreContent() })
  files.push({ relativePath: 'default.project.json', content: rojoProject(options.projectName) })
  files.push({ relativePath: 'rokit.toml', content: rokitManifestContent(manifest.toolchain) })
  files.push({
    relativePath: 'wally.toml',
    content: wallyManifest(options.projectName, manifest)
  })
  files.push({ relativePath: 'README.md', content: projectReadme(manifest) })
  files.push({ relativePath: 'AGENTS.md', content: agentsGuide(options.projectName) })
  files.push({
    relativePath: 'src/shared/init.luau',
    content: `local Shared = {}

function Shared.greet(name: string): string
    return "Hello, " .. name .. ", from Placewright!"
end

return Shared
`
  })
  files.push({
    relativePath: 'src/server/init.server.luau',
    content: `local Players = game:GetService("Players")
local Shared = require(game:GetService("ReplicatedStorage"):WaitForChild("Shared"))

print(Shared.greet("server"))

Players.PlayerAdded:Connect(function(player)
    print(Shared.greet(player.Name) .. " joined")
end)
`
  })
  files.push({
    relativePath: 'src/client/init.client.luau',
    content: `local Shared = require(game:GetService("ReplicatedStorage"):WaitForChild("Shared"))

print(Shared.greet("client"))
`
  })
  files.push(...buildStarterSceneFiles())

  if (options.tools.selene) {
    files.push({ relativePath: 'selene.toml', content: 'std = "roblox"\n' })
  }
  if (options.tools.stylua) {
    files.push({ relativePath: 'stylua.toml', content: styluaConfig() })
  }
  if (options.tools.lune) {
    files.push({
      relativePath: 'scripts/hello.luau',
      content: `print("Hello from Lune and Placewright!")
`
    })
  }

  files.push({
    relativePath: '.rbxsetup.json',
    content: `${JSON.stringify(manifest, null, 2)}\n`
  })

  if (!template) {
    throw new Error(`Unknown scaffold template: ${options.templateId}`)
  }

  return { manifest, files }
}

function gitignoreContent(): string {
  return [
    '/build/',
    '/Packages/',
    '/ServerPackages/',
    '/DevPackages/',
    '*.rbxl',
    '*.rbxlx',
    '*.rbxl.lock',
    '*.rbxlx.lock',
    'sourcemap.json',
    ''
  ].join('\n')
}

function styluaConfig(): string {
  return [
    'column_width = 100',
    'line_endings = "Unix"',
    'indent_type = "Spaces"',
    'indent_width = 4',
    'quote_style = "AutoPreferDouble"',
    'call_parentheses = "Always"',
    ''
  ].join('\n')
}

function wallyManifest(projectName: string, manifest: RbxSetupManifest): string {
  const slug = toWallySlug(projectName)
  return [
    '[package]',
    `name = "placewright/${slug}"`,
    'version = "0.1.0"',
    'registry = "https://github.com/UpliftGames/wally-index"',
    'realm = "shared"',
    '',
    '[dependencies]',
    '',
    `# Scaffold template: ${manifest.template.id}@${manifest.template.version}`,
    ''
  ].join('\n')
}

export { SCAFFOLD_TEMPLATE_IDS }
