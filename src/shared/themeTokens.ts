export const THEME_MODES = ['dark', 'light'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const DEFAULT_THEME_MODE: ThemeMode = 'dark'

export const THEME_PREFERENCES = ['dark', 'light', 'system'] as const

export type ThemePreference = (typeof THEME_PREFERENCES)[number]

export const DEFAULT_THEME_PREFERENCE: ThemePreference = DEFAULT_THEME_MODE

export function isThemePreference(value: unknown): value is ThemePreference {
  return (
    typeof value === 'string' &&
    (THEME_PREFERENCES as readonly string[]).includes(value)
  )
}

export function resolveThemeMode(
  preference: ThemePreference,
  systemPrefersDark: boolean
): ThemeMode {
  if (preference === 'dark') return 'dark'
  if (preference === 'light') return 'light'
  return systemPrefersDark ? 'dark' : 'light'
}

export interface MonacoTokenRule {
  token: string
  foreground: string
  fontStyle?: string
}

export interface RoblueThemeTokenSet {
  window: {
    background: string
    titleBarOverlayColor: string
    titleBarSymbolColor: string
    titleBarHeight: number
  }
  brand: {
    primary: string
    accent: string
    accentStrong: string
  }
  semantic: {
    success: string
    warning: string
    danger: string
    info: string
  }
  monaco: {
    id: 'roblue-dark' | 'roblue-light'
    base: 'vs-dark' | 'vs'
    rules: MonacoTokenRule[]
    colors: Record<string, string>
  }
  viewport: {
    studioBg: string
    darkBg: string
    daylightBg: string
    sunsetBg: string
    thumbnailBg: string
    uvCheckerLight: string
    uvCheckerDark: string
    uvCheckerBorder: string
    wireframeHex: number
    boundsHex: number
    rimDarkHex: number
    collisionBoxHex: number
    collisionHullHex: number
    collisionDefaultHex: number
  }
  gitLaneColors: readonly string[]
}

export const ROBLUE_THEME_TOKENS: Record<ThemeMode, RoblueThemeTokenSet> = {
  dark: {
    window: {
      background: '#151515',
      titleBarOverlayColor: '#222222',
      titleBarSymbolColor: '#a3a3a3',
      titleBarHeight: 40
    },
    brand: {
      primary: '#3661ff',
      accent: '#4d75ff',
      accentStrong: '#87a5ff'
    },
    semantic: {
      success: '#4ea87b',
      warning: '#c9984c',
      danger: '#cf636f',
      info: '#689be0'
    },
    monaco: {
      id: 'roblue-dark',
      base: 'vs-dark',
      rules: [
        { token: 'comment', foreground: '737373', fontStyle: 'italic' },
        { token: 'keyword', foreground: '87a5ff' },
        { token: 'string', foreground: '7cc4a0' },
        { token: 'number', foreground: 'dfb879' },
        { token: 'type', foreground: '94baf0' },
        { token: 'delimiter', foreground: 'a3a3a3' },
        { token: 'annotation', foreground: 'd99a7e' },
        { token: 'operator', foreground: 'a3a3a3' }
      ],
      colors: {
        'editor.background': '#151515',
        'editor.foreground': '#e8e8e8',
        'editorLineNumber.foreground': '#575757',
        'editorLineNumber.activeForeground': '#87a5ff',
        'editorCursor.foreground': '#4d75ff',
        'editor.selectionBackground': '#26355c',
        'editor.inactiveSelectionBackground': '#1f2840',
        'editor.lineHighlightBackground': '#1f1f1f',
        'editor.lineHighlightBorder': '#00000000',
        'editorIndentGuide.background1': '#262626',
        'editorIndentGuide.activeBackground1': '#3c3c3c',
        'editorGutter.background': '#151515',
        'editorWidget.background': '#222222',
        'editorWidget.border': '#333333',
        'editorSuggestWidget.background': '#222222',
        'editorSuggestWidget.border': '#333333',
        'editorSuggestWidget.selectedBackground': '#2b2b2b',
        'editorHoverWidget.background': '#222222',
        'editorHoverWidget.border': '#333333',
        'input.background': '#1a1a1a',
        'dropdown.background': '#222222',
        'scrollbarSlider.background': '#ffffff1a',
        'scrollbarSlider.hoverBackground': '#ffffff30',
        'scrollbarSlider.activeBackground': '#4d75ff66',
        'minimap.background': '#151515'
      }
    },
    viewport: {
      studioBg: '#151515',
      darkBg: '#111111',
      daylightBg: '#1e2636',
      sunsetBg: '#1e1824',
      thumbnailBg: '#151515',
      uvCheckerLight: '#e6e6e6',
      uvCheckerDark: '#383838',
      uvCheckerBorder: '#4d75ff',
      wireframeHex: 0x87a5ff,
      boundsHex: 0x4d75ff,
      rimDarkHex: 0x4d75ff,
      collisionBoxHex: 0x4ea87b,
      collisionHullHex: 0x689be0,
      collisionDefaultHex: 0x4d75ff
    },
    gitLaneColors: [
      '#4d75ff',
      '#4ea87b',
      '#c9984c',
      '#a984d9',
      '#cf636f',
      '#5caed6',
      '#cbb35b',
      '#8d96a6'
    ]
  },
  light: {
    window: {
      background: '#f5f6f9',
      titleBarOverlayColor: '#f5f6f9',
      titleBarSymbolColor: '#4b5563',
      titleBarHeight: 40
    },
    brand: {
      primary: '#3661ff',
      accent: '#3661ff',
      accentStrong: '#2448d6'
    },
    semantic: {
      success: '#168a58',
      warning: '#b87414',
      danger: '#c93848',
      info: '#2563eb'
    },
    monaco: {
      id: 'roblue-light',
      base: 'vs',
      rules: [
        { token: 'comment', foreground: '6b7485', fontStyle: 'italic' },
        { token: 'keyword', foreground: '1e42c6' },
        { token: 'string', foreground: '137a4e' },
        { token: 'number', foreground: '9c5c0e' },
        { token: 'type', foreground: '1d4ed8' },
        { token: 'delimiter', foreground: '5b6474' },
        { token: 'annotation', foreground: 'b24926' },
        { token: 'operator', foreground: '5b6474' }
      ],
      colors: {
        'editor.background': '#f5f6f9',
        'editor.foreground': '#14171f',
        'editorLineNumber.foreground': '#9aa3b2',
        'editorLineNumber.activeForeground': '#2b55eb',
        'editorCursor.foreground': '#2b55eb',
        'editor.selectionBackground': '#d6e2ff',
        'editor.inactiveSelectionBackground': '#e5ebf7',
        'editor.lineHighlightBackground': '#edf0f5',
        'editor.lineHighlightBorder': '#00000000',
        'editorIndentGuide.background1': '#e0e4ec',
        'editorIndentGuide.activeBackground1': '#c3cad8',
        'editorGutter.background': '#f5f6f9',
        'editorWidget.background': '#ffffff',
        'editorWidget.border': '#d5dae3',
        'editorSuggestWidget.background': '#ffffff',
        'editorSuggestWidget.border': '#d5dae3',
        'editorSuggestWidget.selectedBackground': '#eef2f9',
        'editorHoverWidget.background': '#ffffff',
        'editorHoverWidget.border': '#d5dae3',
        'input.background': '#eef0f4',
        'dropdown.background': '#ffffff',
        'scrollbarSlider.background': '#1113181e',
        'scrollbarSlider.hoverBackground': '#11131833',
        'scrollbarSlider.activeBackground': '#2b55eb66',
        'minimap.background': '#f5f6f9'
      }
    },
    viewport: {
      studioBg: '#eceef3',
      darkBg: '#161820',
      daylightBg: '#dce6f4',
      sunsetBg: '#e8dfd6',
      thumbnailBg: '#eceef3',
      uvCheckerLight: '#f2f4f8',
      uvCheckerDark: '#475063',
      uvCheckerBorder: '#2b55eb',
      wireframeHex: 0x2b55eb,
      boundsHex: 0x2b55eb,
      rimDarkHex: 0x4c7bff,
      collisionBoxHex: 0x168a58,
      collisionHullHex: 0x2563eb,
      collisionDefaultHex: 0x2b55eb
    },
    gitLaneColors: [
      '#2b55eb',
      '#168a58',
      '#c27a14',
      '#9333ea',
      '#dc3852',
      '#0284c7',
      '#a16207',
      '#64748b'
    ]
  }
}
