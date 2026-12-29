export interface RolePresetDef {
  id: string
  label: string
  shortDescription: string
  defaultChapters: string[]
  recommendedEffort: 'low' | 'medium' | 'high' | null
  systemInstruction: string
}

export const ROLE_PRESETS: readonly RolePresetDef[] = [
  {
    id: 'architect',
    label: 'Architect',
    shortDescription: 'Plans Luau module boundaries, remotes, saves, and Rojo structure.',
    defaultChapters: ['datastore-saves', 'remote-security', 'mobile-optimization'],
    recommendedEffort: 'high',
    systemInstruction:
      'Act as a senior Roblox Systems Architect. Before editing files, map out clean Rojo module boundaries (`src/shared`, `src/server`, `src/client`), remote contracts, data schema, and failure modes. Prefer minimal, decoupled, strongly typed Luau modules.'
  },
  {
    id: 'scripter',
    label: 'Gameplay Scripter',
    shortDescription: 'Implements clean, server-authoritative Luau gameplay systems.',
    defaultChapters: ['remote-security', 'combat-game-feel', 'mobile-optimization'],
    recommendedEffort: 'medium',
    systemInstruction:
      'Act as a Roblox Gameplay Scripter. Write clean, typed, Selene- and StyLua-friendly Luau under `src/`. Enforce server authority, validate remote inputs, clean up connections, and keep client feedback snappy.'
  },
  {
    id: 'ui-mobile',
    label: 'Mobile UI Designer',
    shortDescription: 'Builds responsive, phone-first HUDs, menus, and shops.',
    defaultChapters: ['phone-first-ui', 'vfx-audio-juice'],
    recommendedEffort: 'medium',
    systemInstruction:
      'Act as a Phone-First Roblox UI Designer & Scripter. Design for small mobile screens first using Scale sizing, constraints, safe-area padding, generous touch targets, clear hierarchy, and crisp tweened feedback.'
  },
  {
    id: 'qa-tester',
    label: 'QA Tester',
    shortDescription: 'Reviews edge cases, runs playtests, and files exact repro steps.',
    defaultChapters: ['remote-security', 'datastore-saves', 'mobile-optimization'],
    recommendedEffort: 'medium',
    systemInstruction:
      'Act as a Roblox QA Tester. Focus on verifying behavior thoroughly, checking console output/errors, testing edge cases (late join, respawn, rapid clicks, mobile layout, DataStore failure), and reporting concrete reproducible steps with severity.'
  },
  {
    id: 'fixer',
    label: 'Bug Fixer',
    shortDescription: 'Pinpoints root causes, applies minimal fixes, and verifies them.',
    defaultChapters: ['mobile-optimization', 'datastore-saves'],
    recommendedEffort: 'high',
    systemInstruction:
      'Act as a Roblox Bug Fixer. Diagnose the exact root cause before changing code. Make the smallest surgical fix that resolves the bug without unrelated refactors, and state clearly how you verified the fix.'
  },
  {
    id: 'economy',
    label: 'Economy Designer',
    shortDescription: 'Balances prices, progression curves, passes, and drop rates.',
    defaultChapters: ['monetization-economy', 'core-loops-retention'],
    recommendedEffort: 'medium',
    systemInstruction:
      'Act as a Roblox Economy & Monetization Designer. Propose fair, motivating progression curves, balanced sinks and faucets, clear odds disclosures, and idempotent server-side purchase handling.'
  }
]

export function findRolePreset(id: string): RolePresetDef | undefined {
  return ROLE_PRESETS.find((role) => role.id === id)
}
