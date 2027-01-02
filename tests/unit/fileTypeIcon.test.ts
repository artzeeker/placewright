import { describe, expect, it } from 'vitest'
import {
  resolveFileIconKind,
  resolveFolderIconKind
} from '../../src/renderer/src/lib/fileTypeIcons'

describe('resolveFileIconKind', () => {
  it('detects Roblox and Luau files with compound extensions prioritized', () => {
    expect(resolveFileIconKind('src/init.luau')).toBe('luau')
    expect(resolveFileIconKind('src/main.server.luau')).toBe('luau-server')
    expect(resolveFileIconKind('src/hud.client.luau')).toBe('luau-client')
    expect(resolveFileIconKind('src/legacy.lua')).toBe('lua')
    expect(resolveFileIconKind('place/game.rbxlx')).toBe('roblox-place')
    expect(resolveFileIconKind('models/sword.rbxmx')).toBe('roblox-model')
    expect(resolveFileIconKind('default.project.json')).toBe('rojo')
    expect(resolveFileIconKind('wally.toml')).toBe('wally')
    expect(resolveFileIconKind('selene.toml')).toBe('toolchain')
  })

  it('detects web, test, config, doc, and media file types', () => {
    expect(resolveFileIconKind('src/main.ts')).toBe('typescript')
    expect(resolveFileIconKind('src/App.tsx')).toBe('react')
    expect(resolveFileIconKind('tests/unit/demo.spec.ts')).toBe('typescript-test')
    expect(resolveFileIconKind('tests/unit/demo.test.luau')).toBe('typescript-test')
    expect(resolveFileIconKind('src/styles.css')).toBe('css')
    expect(resolveFileIconKind('package.json')).toBe('npm')
    expect(resolveFileIconKind('.gitignore')).toBe('git')
    expect(resolveFileIconKind('assets/hero.glb')).toBe('model3d')
    expect(resolveFileIconKind('assets/icon.png')).toBe('image')
    expect(resolveFileIconKind('README.md')).toBe('markdown')
    expect(resolveFileIconKind('mystery.unknownext')).toBe('file')
  })
})

describe('resolveFolderIconKind', () => {
  it('resolves semantic folder icons using the leaf segment of compacted paths', () => {
    expect(resolveFolderIconKind('src')).toBe('src')
    expect(resolveFolderIconKind('src/renderer/src/components')).toBe('components')
    expect(resolveFolderIconKind('ServerScriptService')).toBe('server')
    expect(resolveFolderIconKind('ReplicatedStorage')).toBe('shared')
    expect(resolveFolderIconKind('tests/e2e')).toBe('tests')
    expect(resolveFolderIconKind('src/renderer/src/styles')).toBe('styles')
    expect(resolveFolderIconKind('assets')).toBe('assets')
    expect(resolveFolderIconKind('some-random-folder')).toBe('default')
  })
})
