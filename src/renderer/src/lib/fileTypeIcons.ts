export type FileIconKind =
  | 'luau'
  | 'luau-server'
  | 'luau-client'
  | 'lua'
  | 'roblox-place'
  | 'roblox-model'
  | 'rojo'
  | 'wally'
  | 'toolchain'
  | 'typescript'
  | 'typescript-test'
  | 'react'
  | 'javascript'
  | 'css'
  | 'html'
  | 'json'
  | 'npm'
  | 'markdown'
  | 'config'
  | 'git'
  | 'shell'
  | 'xml'
  | 'image'
  | 'model3d'
  | 'audio'
  | 'license'
  | 'text'
  | 'file'

export type FolderIconKind =
  | 'src'
  | 'components'
  | 'lib'
  | 'styles'
  | 'tests'
  | 'assets'
  | 'server'
  | 'client'
  | 'shared'
  | 'config'
  | 'scripts'
  | 'default'

function baseNameLower(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase()
}

export function resolveFileIconKind(filePath: string): FileIconKind {
  const name = baseNameLower(filePath)
  if (!name) return 'file'

  if (
    name === 'package.json' ||
    name === 'package-lock.json' ||
    name === 'npm-shrinkwrap.json'
  ) {
    return 'npm'
  }
  if (name.endsWith('.project.json')) {
    return 'rojo'
  }
  if (name === 'wally.toml' || name === 'wally.lock') {
    return 'wally'
  }
  if (
    name === 'rokit.toml' ||
    name === 'aftman.toml' ||
    name === 'foreman.toml' ||
    name === 'selene.toml' ||
    name === 'stylua.toml' ||
    name === '.stylua.toml'
  ) {
    return 'toolchain'
  }
  if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules') {
    return 'git'
  }
  if (name === 'license' || name.startsWith('license.')) {
    return 'license'
  }
  if (name.endsWith('.server.luau') || name.endsWith('.server.lua')) {
    return 'luau-server'
  }
  if (name.endsWith('.client.luau') || name.endsWith('.client.lua')) {
    return 'luau-client'
  }
  if (
    name.endsWith('.test.ts') ||
    name.endsWith('.spec.ts') ||
    name.endsWith('.test.tsx') ||
    name.endsWith('.spec.tsx') ||
    name.endsWith('.test.mts') ||
    name.endsWith('.spec.mts') ||
    name.endsWith('.test.luau') ||
    name.endsWith('.spec.luau')
  ) {
    return 'typescript-test'
  }
  if (name.endsWith('.rbxl') || name.endsWith('.rbxlx')) {
    return 'roblox-place'
  }
  if (name.endsWith('.rbxm') || name.endsWith('.rbxmx')) {
    return 'roblox-model'
  }
  if (name.endsWith('.luau')) return 'luau'
  if (name.endsWith('.lua')) return 'lua'
  if (name.endsWith('.tsx') || name.endsWith('.jsx')) return 'react'
  if (name.endsWith('.ts') || name.endsWith('.mts') || name.endsWith('.cts')) {
    return 'typescript'
  }
  if (name.endsWith('.js') || name.endsWith('.mjs') || name.endsWith('.cjs')) {
    return 'javascript'
  }
  if (name.endsWith('.css') || name.endsWith('.scss') || name.endsWith('.less')) {
    return 'css'
  }
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html'
  if (name.endsWith('.json') || name.endsWith('.jsonc')) return 'json'
  if (
    name.endsWith('.md') ||
    name.endsWith('.mdx') ||
    name.startsWith('readme') ||
    name === 'agents.md'
  ) {
    return 'markdown'
  }
  if (
    name.endsWith('.toml') ||
    name.endsWith('.yaml') ||
    name.endsWith('.yml') ||
    name.endsWith('.ini') ||
    name.startsWith('.env') ||
    name.includes('.config.')
  ) {
    return 'config'
  }
  if (
    name.endsWith('.sh') ||
    name.endsWith('.bash') ||
    name.endsWith('.ps1') ||
    name.endsWith('.bat') ||
    name.endsWith('.cmd')
  ) {
    return 'shell'
  }
  if (name.endsWith('.xml')) return 'xml'
  if (
    name.endsWith('.png') ||
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.webp') ||
    name.endsWith('.gif') ||
    name.endsWith('.svg') ||
    name.endsWith('.ico')
  ) {
    return 'image'
  }
  if (
    name.endsWith('.glb') ||
    name.endsWith('.gltf') ||
    name.endsWith('.obj') ||
    name.endsWith('.fbx') ||
    name.endsWith('.stl')
  ) {
    return 'model3d'
  }
  if (
    name.endsWith('.mp3') ||
    name.endsWith('.wav') ||
    name.endsWith('.ogg') ||
    name.endsWith('.flac')
  ) {
    return 'audio'
  }
  if (name.endsWith('.txt') || name.endsWith('.log')) return 'text'
  return 'file'
}

const FOLDER_ICON_BY_NAME: Record<string, FolderIconKind> = {
  src: 'src',
  source: 'src',
  components: 'components',
  ui: 'components',
  views: 'components',
  startergui: 'components',
  lib: 'lib',
  utils: 'lib',
  helpers: 'lib',
  hooks: 'lib',
  modules: 'lib',
  packages: 'lib',
  styles: 'styles',
  css: 'styles',
  theme: 'styles',
  tests: 'tests',
  test: 'tests',
  __tests__: 'tests',
  e2e: 'tests',
  unit: 'tests',
  spec: 'tests',
  assets: 'assets',
  images: 'assets',
  img: 'assets',
  icons: 'assets',
  models: 'assets',
  audio: 'assets',
  textures: 'assets',
  media: 'assets',
  public: 'assets',
  resources: 'assets',
  server: 'server',
  serverscriptservice: 'server',
  serverstorage: 'server',
  main: 'server',
  client: 'client',
  renderer: 'client',
  starterplayer: 'client',
  starterplayerscripts: 'client',
  startercharacterscripts: 'client',
  shared: 'shared',
  common: 'shared',
  replicatedstorage: 'shared',
  replicatedfirst: 'shared',
  preload: 'shared',
  types: 'shared',
  '.git': 'config',
  '.github': 'config',
  config: 'config',
  '.vscode': 'config',
  build: 'config',
  dist: 'config',
  out: 'config',
  scripts: 'scripts',
  bin: 'scripts',
  tools: 'scripts',
  workspace: 'scripts',
  place: 'scripts'
}

export function resolveFolderIconKind(folderPath: string): FolderIconKind {
  const normalized = folderPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const segments = normalized.split('/').filter(Boolean)
  const leaf = segments[segments.length - 1]?.toLowerCase() ?? ''
  return FOLDER_ICON_BY_NAME[leaf] ?? 'default'
}
