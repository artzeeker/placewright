import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupManifest,
  type ScaffoldTemplateId,
  type ScaffoldToolsSelection,
  type SetupRokitToolId
} from '@shared/contracts'
import { getStarterBaseplateRbxlx } from './baseplateTemplate'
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

export function sanitizePlaceFileName(projectName: string): string {
  const cleaned = projectName
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\- ]+|[.\- ]+$/g, '')
  return cleaned.slice(0, 64) || 'game'
}

export function starterPlaceRelativePath(projectName: string): string {
  return `place/${sanitizePlaceFileName(projectName)}.rbxlx`
}

function rojoProject(projectName: string): string {
  return `${JSON.stringify(
    {
      name: projectName,
      tree: {
        $className: 'DataModel',
        ReplicatedStorage: {
          $className: 'ReplicatedStorage',
          $ignoreUnknownInstances: true,
          Shared: { $path: 'src/shared' }
        },
        ServerScriptService: {
          $className: 'ServerScriptService',
          $ignoreUnknownInstances: true,
          Server: { $path: 'src/server' }
        },
        StarterPlayer: {
          $className: 'StarterPlayer',
          $ignoreUnknownInstances: true,
          StarterPlayerScripts: {
            $className: 'StarterPlayerScripts',
            $ignoreUnknownInstances: true,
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
  const placePath = starterPlaceRelativePath(manifest.project.name)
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
    `- \`${placePath}\` — official Roblox Studio Baseplate place file tracked directly in Git`,
    '- `src/server/init.server.luau` — server entry script (synced by Rojo)',
    '- `src/client/init.client.luau` — client entry script (synced by Rojo)',
    '- `src/shared/init.luau` — shared module required by both scripts (synced by Rojo)',
    '- `default.project.json` — code-only Rojo project file',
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
    'rojo serve',
    '~~~',
    '',
    'If Rokit asks you to approve a first-time tool, review it and run the suggested',
    '`rokit trust <owner>/<repo>` command in a terminal, then run `rokit install` again.',
    '',
    '## Code and scene workflow',
    '',
    `- Rojo syncs Luau code in \`src/\` live into Roblox Studio while you work.`,
    `- Save your 3D scene directly in Roblox Studio (\`Ctrl+S\`) to update \`${placePath}\` in Git alongside your code so commits and rollbacks keep both aligned.`,
    '- Studio MCP is for inspecting, playtesting, and asset work.',
    ''
  ].join('\n')
}

function agentsGuide(projectName: string): string {
  const placePath = starterPlaceRelativePath(projectName)
  return [
    `# AGENTS.md`,
    '',
    `Guidance for AI coding agents working in **${projectName}**, a Placewright Roblox project.`,
    '',
    '## Clean separation: Rojo for code, Git for code + place file',
    '',
    '- `src/` contains Luau code and is live-synced into Roblox Studio by Rojo (`rojo serve`).',
    `- \`${placePath}\` is the official Roblox Studio Baseplate place file tracked directly in Git alongside \`src/\` so commits and rollbacks keep code and scene aligned.`,
    '- `default.project.json` is intentionally code-only (with `$ignoreUnknownInstances: true`). Do not map `Workspace` or `Lighting` into Rojo unless the user explicitly asks to.',
    '- `rokit.toml` pins the toolchain. Run `rokit install` if the pinned tools are missing, and `rojo build default.project.json -o build/code-check.rbxlx` to verify the code tree builds.',
    '',
    '## Working with Roblox Studio',
    '',
    '- Edit Luau scripts and modules in `src/` so Rojo syncs them live into Studio.',
    `- Use Roblox Studio MCP tools for inspecting the open place, playtesting, running scripts, and scene/asset work. Saving in Studio (\`Ctrl+S\`) updates \`${placePath}\` directly in Git.`,
    '',
    '## 3D Assets',
    '',
    '- Project 3D assets live under `assets/models/<slug>/` (`model.glb`, `asset.meta.json`, and optional `generator.js`).',
    '- `assets/catalog.json` indexes every asset with stud dimensions, Roblox readiness status, and presets.',
    '- `src/shared/AssetCatalog.luau` is auto-generated for Rojo sync; use `AssetCatalog.get(slug)` or `AssetCatalog.applyPreset(part, slug)` in Luau scripts instead of hardcoding Asset IDs.',
    '',
    '## Git commits',
    '',
    `- When asked by the user to create a commit, inspect \`git status\` and \`git diff\`, stage the relevant files (including \`${placePath}\` when the scene changed), and run \`git commit\` with a concise Conventional Commit message.`,
    '- Placewright will ask the user for permission before executing commit commands.',
    '- Never commit `/build/` files, `*.lock` files, or secrets.',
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
  files.push({
    relativePath: starterPlaceRelativePath(options.projectName),
    content: getStarterBaseplateRbxlx()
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
    '*.rbxl.lock',
    '*.rbxlx.lock',
    '*.rbxlx.bak',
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
