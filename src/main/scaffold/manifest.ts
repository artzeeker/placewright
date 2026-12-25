import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  RbxSetupManifest,
  RbxSetupToolchain,
  ScaffoldTemplateId,
  ScaffoldToolsSelection,
  SetupRokitToolId
} from '@shared/contracts'
import {
  SCAFFOLD_TEMPLATES,
  buildToolchain,
  isScaffoldTemplateId
} from './toolchainPins'

export const RBXSETUP_MANIFEST_FILE = '.rbxsetup.json'

export interface CreateManifestOptions {
  projectName: string
  templateId: ScaffoldTemplateId
  tools: ScaffoldToolsSelection
  gitInit: boolean
  createdAt: string
  appVersion: string
  pins?: Record<SetupRokitToolId, string>
}

export function createManifest(options: CreateManifestOptions): RbxSetupManifest {
  const template = SCAFFOLD_TEMPLATES[options.templateId]
  if (!template) {
    throw new Error(`Unknown scaffold template: ${options.templateId}`)
  }

  return {
    schemaVersion: 1,
    template: {
      id: template.id,
      name: template.name,
      version: template.version
    },
    project: {
      name: options.projectName
    },
    createdAt: options.createdAt,
    generator: {
      name: 'Placewright',
      version: options.appVersion
    },
    toolchain: buildToolchain(options.tools, options.pins),
    options: {
      gitInit: options.gitInit
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Invalid .rbxsetup.json: ${label} must be a non-empty string.`)
  }
  return value
}

function optionalString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Invalid .rbxsetup.json: ${label} must be a string or null.`)
  }
  return value
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    throw new Error(
      `Invalid .rbxsetup.json: ${label} must be a positive integer.`
    )
  }
  return value
}

function requireIsoTimestamp(value: unknown, label: string): string {
  const text = requireString(value, label)
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(
      text
    )
  let valid = Boolean(match) && !Number.isNaN(Date.parse(text))
  if (match) {
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const hour = Number(match[4])
    const minute = Number(match[5])
    const second = Number(match[6])
    const offsetHour = match[8] !== undefined ? Number(match[8]) : 0
    const offsetMinute = match[9] !== undefined ? Number(match[9]) : 0
    const leapYear =
      year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const daysInMonth = [
      31,
      leapYear ? 29 : 28,
      31,
      30,
      31,
      30,
      31,
      31,
      30,
      31,
      30,
      31
    ]
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > daysInMonth[month - 1] ||
      hour > 23 ||
      minute > 59 ||
      second > 59 ||
      offsetHour > 23 ||
      offsetMinute > 59
    ) {
      valid = false
    }
  }
  if (!valid) {
    throw new Error(
      `Invalid .rbxsetup.json: ${label} must be a valid ISO timestamp.`
    )
  }
  return text
}

function validateToolchain(value: unknown): RbxSetupToolchain {
  if (!isRecord(value)) {
    throw new Error('Invalid .rbxsetup.json: toolchain must be an object.')
  }
  if (value.manager !== 'rokit') {
    throw new Error('Invalid .rbxsetup.json: toolchain.manager must be "rokit".')
  }
  if (value.manifest !== 'rokit.toml') {
    throw new Error('Invalid .rbxsetup.json: toolchain.manifest must be "rokit.toml".')
  }
  if (!isRecord(value.tools)) {
    throw new Error('Invalid .rbxsetup.json: toolchain.tools must be an object.')
  }

  const tools = value.tools
  return {
    manager: 'rokit',
    manifest: 'rokit.toml',
    tools: {
      rojo: requireString(tools.rojo, 'toolchain.tools.rojo'),
      wally: requireString(tools.wally, 'toolchain.tools.wally'),
      selene: optionalString(tools.selene, 'toolchain.tools.selene'),
      stylua: optionalString(tools.stylua, 'toolchain.tools.stylua'),
      lune: optionalString(tools.lune, 'toolchain.tools.lune')
    }
  }
}

export function parseManifest(value: unknown): RbxSetupManifest {
  if (!isRecord(value)) {
    throw new Error('Invalid .rbxsetup.json: manifest must be a JSON object.')
  }

  if (value.schemaVersion !== 1) {
    throw new Error(
      `Unsupported .rbxsetup.json schema version: ${String(value.schemaVersion)}. This version of Placewright understands schema version 1.`
    )
  }

  if (!isRecord(value.template)) {
    throw new Error('Invalid .rbxsetup.json: template must be an object.')
  }
  const templateId = requireString(value.template.id, 'template.id')
  if (!isScaffoldTemplateId(templateId)) {
    throw new Error(`Unsupported scaffold template in .rbxsetup.json: ${templateId}`)
  }

  if (!isRecord(value.project)) {
    throw new Error('Invalid .rbxsetup.json: project must be an object.')
  }
  if (!isRecord(value.generator)) {
    throw new Error('Invalid .rbxsetup.json: generator must be an object.')
  }
  if (!isRecord(value.options)) {
    throw new Error('Invalid .rbxsetup.json: options must be an object.')
  }
  if (typeof value.options.gitInit !== 'boolean') {
    throw new Error('Invalid .rbxsetup.json: options.gitInit must be a boolean.')
  }

  const template = SCAFFOLD_TEMPLATES[templateId]
  const templateVersion = requirePositiveInteger(
    value.template.version,
    'template.version'
  )
  const generatorName = requireString(value.generator.name, 'generator.name')
  if (generatorName !== 'Placewright') {
    throw new Error(
      'Invalid .rbxsetup.json: generator.name must be "Placewright".'
    )
  }
  return {
    schemaVersion: 1,
    template: {
      id: templateId,
      name: requireString(value.template.name, 'template.name') || template.name,
      version: templateVersion
    },
    project: {
      name: requireString(value.project.name, 'project.name')
    },
    createdAt: requireIsoTimestamp(value.createdAt, 'createdAt'),
    generator: {
      name: 'Placewright',
      version: requireString(value.generator.version, 'generator.version')
    },
    toolchain: validateToolchain(value.toolchain),
    options: {
      gitInit: value.options.gitInit
    }
  }
}

export async function readManifest(projectDir: string): Promise<RbxSetupManifest> {
  const manifestPath = path.join(projectDir, RBXSETUP_MANIFEST_FILE)
  let content: string
  try {
    content = await readFile(manifestPath, 'utf8')
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as NodeJS.ErrnoException).code
        : undefined
    if (code === 'ENOENT') {
      throw new Error(`No ${RBXSETUP_MANIFEST_FILE} manifest found in ${projectDir}.`)
    }
    throw new Error(`Could not read ${RBXSETUP_MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (error) {
    throw new Error(
      `Could not parse ${RBXSETUP_MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return parseManifest(parsed)
}
