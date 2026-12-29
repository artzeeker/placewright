import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PREFERENCE,
  ROBLUE_THEME_TOKENS,
  THEME_MODES,
  THEME_PREFERENCES,
  isThemePreference,
  resolveThemeMode
} from '@shared/themeTokens'

const ROOT_DIR = path.resolve(import.meta.dirname, '../..')
const STYLES_DIR = path.join(ROOT_DIR, 'src/renderer/src')
const TOKENS_CSS_PATH = path.join(ROOT_DIR, 'src/renderer/src/styles/tokens.css')

const LEGACY_AMBER_HEX_RE = /#(?:d89b52|eab875|e4b878|f0b975)\b/i
const RAW_HEX_RE = /#[0-9a-fA-F]{3,8}\b/g
const RGB_CALL_RE = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,[^)]+)?\)/gi

const RUNTIME_CSS_VARS = new Set(['--code-font-size'])

function collectFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const stats = statSync(full)
    if (stats.isDirectory()) {
      out.push(...collectFiles(full, predicate))
    } else if (predicate(full)) {
      out.push(full)
    }
  }
  return out
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractDeclaredVars(source: string): Set<string> {
  const vars = new Set<string>()
  for (const match of source.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
    vars.add(match[1])
  }
  return vars
}

describe('Roblue design tokens', () => {
  it('defines complete dark and light token sets without legacy amber accent', () => {
    expect(DEFAULT_THEME_MODE).toBe('dark')
    expect(DEFAULT_THEME_PREFERENCE).toBe('dark')
    expect(THEME_PREFERENCES).toEqual(['dark', 'light', 'system'])
    expect(isThemePreference('dark')).toBe(true)
    expect(isThemePreference('light')).toBe(true)
    expect(isThemePreference('system')).toBe(true)
    expect(isThemePreference('sepia')).toBe(false)
    expect(resolveThemeMode('dark', false)).toBe('dark')
    expect(resolveThemeMode('light', true)).toBe('light')
    expect(resolveThemeMode('system', true)).toBe('dark')
    expect(resolveThemeMode('system', false)).toBe('light')
    for (const mode of THEME_MODES) {
      const tokens = ROBLUE_THEME_TOKENS[mode]
      expect(tokens.window.background).toMatch(/^#[0-9a-f]{6}$/i)
      expect(tokens.brand.primary).toBe('#3661ff')
      expect(tokens.monaco.id).toBe(`roblue-${mode}`)
      expect(tokens.gitLaneColors.length).toBeGreaterThanOrEqual(6)
      expect(JSON.stringify(tokens)).not.toMatch(LEGACY_AMBER_HEX_RE)
    }

    const darkTokens = ROBLUE_THEME_TOKENS.dark
    const lightTokens = ROBLUE_THEME_TOKENS.light
    expect(Object.keys(lightTokens.window).sort()).toEqual(
      Object.keys(darkTokens.window).sort()
    )
    expect(Object.keys(lightTokens.brand).sort()).toEqual(
      Object.keys(darkTokens.brand).sort()
    )
    expect(Object.keys(lightTokens.semantic).sort()).toEqual(
      Object.keys(darkTokens.semantic).sort()
    )
    expect(Object.keys(lightTokens.monaco.colors).sort()).toEqual(
      Object.keys(darkTokens.monaco.colors).sort()
    )
    expect(Object.keys(lightTokens.viewport).sort()).toEqual(
      Object.keys(darkTokens.viewport).sort()
    )
    const tokensCss = readFileSync(TOKENS_CSS_PATH, 'utf8')
    expect(tokensCss).toContain(":root[data-theme='light']")
  })

  it('forbids raw hex and colored rgba() values in CSS outside tokens.css', () => {
    const cssFiles = collectFiles(
      STYLES_DIR,
      (filePath) =>
        filePath.endsWith('.css') && path.resolve(filePath) !== path.resolve(TOKENS_CSS_PATH)
    )
    expect(cssFiles.length).toBeGreaterThan(0)

    const violations: string[] = []
    for (const filePath of cssFiles) {
      const rel = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/')
      const cleaned = stripCssComments(readFileSync(filePath, 'utf8'))
      const lines = cleaned.split(/\r?\n/)
      lines.forEach((line, index) => {
        const hexMatches = line.match(RAW_HEX_RE)
        if (hexMatches) {
          violations.push(`${rel}:${index + 1} raw hex: ${hexMatches.join(', ')}`)
        }
        for (const match of line.matchAll(RGB_CALL_RE)) {
          const [, r, g, b] = match
          const isMono =
            (r === '0' && g === '0' && b === '0') || (r === '255' && g === '255' && b === '255')
          if (!isMono) {
            violations.push(`${rel}:${index + 1} colored rgb/rgba: ${match[0]}`)
          }
        }
      })
    }

    expect(violations).toEqual([])
  })

  it('ensures every var(--*) referenced in CSS is declared in tokens.css or locally', () => {
    const tokensSource = stripCssComments(readFileSync(TOKENS_CSS_PATH, 'utf8'))
    const globalVars = extractDeclaredVars(tokensSource)
    expect(globalVars.size).toBeGreaterThan(80)

    const cssFiles = collectFiles(STYLES_DIR, (filePath) => filePath.endsWith('.css'))
    const missing: string[] = []

    for (const filePath of cssFiles) {
      const rel = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/')
      const cleaned = stripCssComments(readFileSync(filePath, 'utf8'))
      const localVars = extractDeclaredVars(cleaned)
      for (const match of cleaned.matchAll(/var\((--[a-zA-Z0-9-]+)/g)) {
        const name = match[1]
        if (!globalVars.has(name) && !localVars.has(name) && !RUNTIME_CSS_VARS.has(name)) {
          missing.push(`${rel}: undefined ${name}`)
        }
      }
    }

    expect(missing).toEqual([])
  })

  it('forbids hardcoded hex literals in theme-consuming TS/TSX files', () => {
    const guardedFiles = [
      'src/main/index.ts',
      'src/renderer/src/lib/monaco.ts',
      'src/renderer/src/components/ThreeViewport.tsx',
      'src/renderer/src/lib/gitGraph.ts',
      'src/renderer/src/lib/studioCache.ts',
      'src/renderer/src/components/ChatComposer.tsx'
    ]

    const violations: string[] = []
    for (const rel of guardedFiles) {
      const content = readFileSync(path.join(ROOT_DIR, rel), 'utf8')
      const lines = content.split(/\r?\n/)
      lines.forEach((line, index) => {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) return
        const matches = line.match(RAW_HEX_RE)
        if (matches) {
          violations.push(`${rel}:${index + 1} raw hex: ${matches.join(', ')}`)
        }
      })
    }

    expect(violations).toEqual([])
  })
})
