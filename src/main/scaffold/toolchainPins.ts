import {
  SCAFFOLD_TEMPLATE_IDS,
  type RbxSetupToolchain,
  type ScaffoldTemplateId,
  type ScaffoldToolsSelection,
  type SetupRokitToolId
} from '@shared/contracts'

export const TOOLCHAIN_PINS: Record<SetupRokitToolId, string> = {
  rojo: 'rojo-rbx/rojo@7.8.1',
  wally: 'UpliftGames/wally@0.3.2',
  selene: 'Kampfkarren/selene@0.33.0',
  stylua: 'JohnnyMorganz/StyLua@2.7.0',
  lune: 'lune-org/lune@0.11.2'
}

export const TOOLCHAIN_REPOS: Record<
  SetupRokitToolId,
  { repo: string; major: number }
> = {
  rojo: { repo: 'rojo-rbx/rojo', major: 7 },
  wally: { repo: 'UpliftGames/wally', major: 0 },
  selene: { repo: 'Kampfkarren/selene', major: 0 },
  stylua: { repo: 'JohnnyMorganz/StyLua', major: 2 },
  lune: { repo: 'lune-org/lune', major: 0 }
}

export interface TemplateDefinition {
  id: ScaffoldTemplateId
  name: string
  version: number
  description: string
}

export const SCAFFOLD_TEMPLATES: Record<ScaffoldTemplateId, TemplateDefinition> = {
  [SCAFFOLD_TEMPLATE_IDS.luauRojoBasic]: {
    id: SCAFFOLD_TEMPLATE_IDS.luauRojoBasic,
    name: 'Luau + Rojo starter',
    version: 1,
    description:
      'A Rojo place with shared, server, and client Luau starter scripts, scene mapping for syncback, pinned Rojo and Wally tools, and optional Selene, StyLua, and Lune support.'
  }
}

export function isScaffoldTemplateId(value: string): value is ScaffoldTemplateId {
  return value === SCAFFOLD_TEMPLATE_IDS.luauRojoBasic
}

export function buildToolchain(
  selection: ScaffoldToolsSelection,
  pins: Record<SetupRokitToolId, string> = TOOLCHAIN_PINS
): RbxSetupToolchain {
  return {
    manager: 'rokit',
    manifest: 'rokit.toml',
    tools: {
      rojo: pins.rojo,
      wally: pins.wally,
      selene: selection.selene ? pins.selene : null,
      stylua: selection.stylua ? pins.stylua : null,
      lune: selection.lune ? pins.lune : null
    }
  }
}

export function rokitManifestContent(toolchain: RbxSetupToolchain): string {
  const entries: Array<[string, string]> = [
    ['rojo', toolchain.tools.rojo],
    ['wally', toolchain.tools.wally]
  ]
  if (toolchain.tools.selene) entries.push(['selene', toolchain.tools.selene])
  if (toolchain.tools.stylua) entries.push(['stylua', toolchain.tools.stylua])
  if (toolchain.tools.lune) entries.push(['lune', toolchain.tools.lune])

  const lines = entries.map(([name, spec]) => `${name} = ${JSON.stringify(spec)}`)
  return [
    '# Pinned Roblox toolchain for this project. Managed by Rokit.',
    '# Run `rokit install` in this folder to install the selected versions.',
    '[tools]',
    ...lines,
    ''
  ].join('\n')
}
