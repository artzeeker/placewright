import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/languages/definitions/lua/register'
import 'monaco-editor/languages/definitions/markdown/register'
import 'monaco-editor/languages/definitions/ini/register'
import 'monaco-editor/languages/definitions/yaml/register'
import 'monaco-editor/languages/definitions/xml/register'
import 'monaco-editor/languages/definitions/typescript/register'
import 'monaco-editor/languages/definitions/javascript/register'
import 'monaco-editor/languages/definitions/powershell/register'
import 'monaco-editor/languages/definitions/shell/register'
import 'monaco-editor/languages/definitions/css/register'
import 'monaco-editor/languages/definitions/html/register'
import 'monaco-editor/languages/features/json/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker'

type MonacoEnvironment = {
  getWorker: (moduleId: string, label: string) => Worker
}

const scope = self as unknown as {
  MonacoEnvironment?: MonacoEnvironment
}

scope.MonacoEnvironment = {
  getWorker(_moduleId: string, label: string): Worker {
    if (label === 'json') {
      return new JsonWorker()
    }
    return new EditorWorker()
  }
}

export interface EditorLanguage {
  id: string
  label: string
}

const LANGUAGE_BY_EXTENSION: Record<string, EditorLanguage> = {
  luau: { id: 'lua', label: 'Luau' },
  lua: { id: 'lua', label: 'Lua' },
  json: { id: 'json', label: 'JSON' },
  toml: { id: 'ini', label: 'TOML' },
  ini: { id: 'ini', label: 'INI' },
  md: { id: 'markdown', label: 'Markdown' },
  markdown: { id: 'markdown', label: 'Markdown' },
  yml: { id: 'yaml', label: 'YAML' },
  yaml: { id: 'yaml', label: 'YAML' },
  xml: { id: 'xml', label: 'XML' },
  rbxmx: { id: 'xml', label: 'Roblox XML' },
  rbxlx: { id: 'xml', label: 'Roblox XML' },
  ts: { id: 'typescript', label: 'TypeScript' },
  tsx: { id: 'typescript', label: 'TypeScript' },
  js: { id: 'javascript', label: 'JavaScript' },
  mjs: { id: 'javascript', label: 'JavaScript' },
  cjs: { id: 'javascript', label: 'JavaScript' },
  jsx: { id: 'javascript', label: 'JavaScript' },
  css: { id: 'css', label: 'CSS' },
  html: { id: 'html', label: 'HTML' },
  htm: { id: 'html', label: 'HTML' },
  ps1: { id: 'powershell', label: 'PowerShell' },
  sh: { id: 'shell', label: 'Shell' },
  bash: { id: 'shell', label: 'Shell' }
}

export function languageForPath(filePath: string): EditorLanguage {
  const baseName = filePath.split('/').pop() ?? filePath
  const lower = baseName.toLowerCase()
  if (lower === '.gitignore' || lower === '.luau-analyze' || lower === '.luaurc') {
    return { id: 'plaintext', label: 'Text' }
  }
  const extension = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
  return LANGUAGE_BY_EXTENSION[extension] ?? { id: 'plaintext', label: 'Plain Text' }
}

monaco.editor.defineTheme('placewright-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '60758a', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'ffb256' },
    { token: 'string', foreground: '9fe0b5' },
    { token: 'number', foreground: 'f1c40f' },
    { token: 'type', foreground: '72c7ff' },
    { token: 'delimiter', foreground: 'a8bdd2' }
  ],
  colors: {
    'editor.background': '#0b131c',
    'editor.foreground': '#d6e6f8',
    'editorLineNumber.foreground': '#415569',
    'editorLineNumber.activeForeground': '#ffb256',
    'editorCursor.foreground': '#ffb256',
    'editor.selectionBackground': '#274764',
    'editor.inactiveSelectionBackground': '#1a3046',
    'editor.lineHighlightBackground': '#101c29',
    'editor.lineHighlightBorder': '#00000000',
    'editorIndentGuide.background1': '#1c2b3a',
    'editorIndentGuide.activeBackground1': '#37516b',
    'editorGutter.background': '#0b131c',
    'editorWidget.background': '#101b28',
    'editorWidget.border': '#233445',
    'editorSuggestWidget.background': '#101b28',
    'editorSuggestWidget.border': '#233445',
    'editorSuggestWidget.selectedBackground': '#203142',
    'editorHoverWidget.background': '#101b28',
    'editorHoverWidget.border': '#233445',
    'input.background': '#0b131c',
    'dropdown.background': '#101b28',
    'scrollbarSlider.background': '#2a3f5488',
    'scrollbarSlider.hoverBackground': '#3b566faa',
    'scrollbarSlider.activeBackground': '#ffb25666',
    'minimap.background': '#0b131c'
  }
})

export { monaco }
