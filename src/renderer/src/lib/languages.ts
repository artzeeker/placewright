export interface EditorLanguage {
  id: string
  label: string
}

interface LanguageMapping extends EditorLanguage {
  extensions?: string[]
  fileNames?: string[]
}

const LANGUAGE_BY_EXTENSION: Record<string, EditorLanguage> = {
  luau: { id: 'luau', label: 'Luau' },
  lua: { id: 'lua', label: 'Lua' },
  luaurc: { id: 'json', label: 'JSON' },
  json: { id: 'json', label: 'JSON' },
  jsonc: { id: 'json', label: 'JSON' },
  toml: { id: 'ini', label: 'TOML' },
  ini: { id: 'ini', label: 'INI' },
  md: { id: 'markdown', label: 'Markdown' },
  markdown: { id: 'markdown', label: 'Markdown' },
  mdx: { id: 'markdown', label: 'Markdown' },
  yml: { id: 'yaml', label: 'YAML' },
  yaml: { id: 'yaml', label: 'YAML' },
  xml: { id: 'xml', label: 'XML' },
  rbxmx: { id: 'xml', label: 'Roblox XML' },
  rbxlx: { id: 'xml', label: 'Roblox XML' },
  ts: { id: 'typescript', label: 'TypeScript' },
  tsx: { id: 'typescript', label: 'TypeScript' },
  mts: { id: 'typescript', label: 'TypeScript' },
  cts: { id: 'typescript', label: 'TypeScript' },
  js: { id: 'javascript', label: 'JavaScript' },
  mjs: { id: 'javascript', label: 'JavaScript' },
  cjs: { id: 'javascript', label: 'JavaScript' },
  jsx: { id: 'javascript', label: 'JavaScript' },
  css: { id: 'css', label: 'CSS' },
  scss: { id: 'css', label: 'CSS' },
  less: { id: 'css', label: 'CSS' },
  html: { id: 'html', label: 'HTML' },
  htm: { id: 'html', label: 'HTML' },
  ps1: { id: 'powershell', label: 'PowerShell' },
  psm1: { id: 'powershell', label: 'PowerShell' },
  psd1: { id: 'powershell', label: 'PowerShell' },
  sh: { id: 'shell', label: 'Shell' },
  bash: { id: 'shell', label: 'Shell' },
  zsh: { id: 'shell', label: 'Shell' }
}

const LANGUAGE_BY_FILE_NAME: Record<string, EditorLanguage> = {
  '.luaurc': { id: 'json', label: 'JSON' },
  '.gitignore': { id: 'plaintext', label: 'Plain Text' },
  '.gitattributes': { id: 'plaintext', label: 'Plain Text' },
  '.gitmodules': { id: 'ini', label: 'INI' },
  '.editorconfig': { id: 'ini', label: 'INI' },
  '.luau-analyze': { id: 'plaintext', label: 'Plain Text' }
}

const LANGUAGE_LABELS: Record<string, string> = {
  luau: 'Luau',
  lua: 'Lua',
  json: 'JSON',
  ini: 'INI',
  markdown: 'Markdown',
  yaml: 'YAML',
  xml: 'XML',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  css: 'CSS',
  html: 'HTML',
  powershell: 'PowerShell',
  shell: 'Shell',
  plaintext: 'Plain Text'
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

function baseName(filePath: string): string {
  const normalized = normalizePath(filePath)
  const index = normalized.lastIndexOf('/')
  return (index >= 0 ? normalized.slice(index + 1) : normalized).toLowerCase()
}

function extensionOf(base: string): string {
  const index = base.lastIndexOf('.')
  if (index < 0) {
    return ''
  }
  return base.slice(index + 1)
}

export function languageInfoForPath(filePath: string): EditorLanguage {
  const base = baseName(filePath)
  if (!base) {
    return { id: 'plaintext', label: 'Plain Text' }
  }

  const byName = LANGUAGE_BY_FILE_NAME[base]
  if (byName) {
    return { ...byName }
  }

  const byExtension = LANGUAGE_BY_EXTENSION[extensionOf(base)]
  if (byExtension) {
    return { ...byExtension }
  }

  return { id: 'plaintext', label: 'Plain Text' }
}

export function editorLanguageForPath(filePath: string): EditorLanguage {
  return languageInfoForPath(filePath)
}

/**
 * Pure mapping from a project-relative file path to the Monaco language id.
 * Kept free of Monaco imports so non-renderer modules (and unit tests) can use it.
 */
export function languageForPath(filePath: string): string {
  return languageInfoForPath(filePath).id
}

/** Human-readable language label for badges (e.g. `.luau` -> "Luau", `.toml` -> "TOML"). */
export function languageLabelForPath(filePath: string): string {
  return languageInfoForPath(filePath).label
}

/** Display label for a Monaco language id, used when only the id is known. */
export function languageLabel(languageId: string): string {
  return LANGUAGE_LABELS[languageId] ?? languageId
}

export type { LanguageMapping }
