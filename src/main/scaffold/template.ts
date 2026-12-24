import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupManifest,
  type ScaffoldTemplateId,
  type ScaffoldToolsSelection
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
      }
    },
    null,
    2
  )}\n`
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
    '## Project files are the source of truth',
    '',
    '- Edit the files in this project folder. Do not make lasting changes only inside the place open in Roblox Studio.',
    '- Rojo syncs this project into Studio. Keep `default.project.json` and the `src/` layout intact unless the task requires changing them.',
    '- `rokit.toml` pins the toolchain. Run `rokit install` if the pinned tools are missing, and `rojo build default.project.json -o build/game.rbxlx` to verify a build.',
    '',
    '## Working with Roblox Studio',
    '',
    '- Use Rojo (`rojo serve`) to sync project files into Studio while you work.',
    '- Use Roblox Studio MCP tools for inspecting the open place, playtesting, running scripts, and asset work.',
    '- Persist intentional script, module, and configuration changes back into the project files so they survive the next sync or reopen.',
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
    appVersion: options.appVersion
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
