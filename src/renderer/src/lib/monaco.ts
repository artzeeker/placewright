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
import { ROBLUE_THEME_TOKENS } from '@shared/themeTokens'
import {
  editorLanguageForPath,
  languageForPath,
  languageInfoForPath,
  languageLabel,
  languageLabelForPath,
  type EditorLanguage
} from './languages'

export {
  editorLanguageForPath,
  languageForPath,
  languageInfoForPath,
  languageLabel,
  languageLabelForPath
}
export type { EditorLanguage }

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

const LUAU_KEYWORDS = [
  'and',
  'break',
  'continue',
  'do',
  'else',
  'elseif',
  'end',
  'export',
  'false',
  'for',
  'function',
  'if',
  'in',
  'local',
  'nil',
  'not',
  'or',
  'repeat',
  'return',
  'then',
  'true',
  'type',
  'typeof',
  'until',
  'while'
]

const LUAU_TYPE_KEYWORDS = [
  'any',
  'boolean',
  'buffer',
  'never',
  'number',
  'string',
  'thread',
  'unknown',
  'userdata',
  'vector'
]

const LUAU_ATTRIBUTES = ['native', 'checked', 'deprecated']

const luauLanguageConfiguration: monaco.languages.LanguageConfiguration = {
  comments: {
    lineComment: '--',
    blockComment: ['--[[', ']]']
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string', 'comment'] },
    { open: "'", close: "'", notIn: ['string', 'comment'] },
    { open: '`', close: '`', notIn: ['string', 'comment'] }
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' }
  ],
  folding: {
    markers: {
      start: /^\s*--\s*#?region\b/i,
      end: /^\s*--\s*#?endregion\b/i
    }
  }
}

const luauMonarchLanguage: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.luau',
  keywords: LUAU_KEYWORDS,
  typeKeywords: LUAU_TYPE_KEYWORDS,
  attributes: LUAU_ATTRIBUTES,
  brackets: [
    { open: '{', close: '}', token: 'delimiter' },
    { open: '[', close: ']', token: 'delimiter' },
    { open: '(', close: ')', token: 'delimiter' }
  ],
  escapes:
    /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{2,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|\d{1,3})/,
  tokenizer: {
    root: [
      { include: '@whitespace' },
      // Luau attributes: @native, @checked, @deprecated (and future custom attributes)
      [/@(?:native|checked|deprecated)\b/, 'annotation'],
      [/@[a-zA-Z_]\w*/, 'annotation'],
      // Identifiers, keywords, and type keywords (types get the theme's `type` token)
      [
        /[a-zA-Z_]\w*/,
        {
          cases: {
            '@typeKeywords': 'type',
            '@keywords': 'keyword',
            '@attributes': 'annotation',
            '@default': 'identifier'
          }
        }
      ],
      // Long strings before table brackets: [[...]] / [=[...]=]
      [/\[(=*)\[/, 'string', '@longString.$1'],
      // Backtick interpolated strings: `Hello {name}`
      [/`/, 'string', '@interpString'],
      [/"/, 'string', '@stringDouble'],
      [/'/, 'string', '@stringSingle'],
      // Numeric literals: hex, binary, decimals with separators, floats, exponents
      [/\b0[xX][0-9a-fA-F_]+/, 'number.hex'],
      [/\b0[bB][01_]+/, 'number.binary'],
      [/\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?/, 'number'],
      [/\.\d[\d_]*(?:[eE][+-]?\d[\d_]*)?/, 'number.float'],
      [/[{}()[\]]/, '@brackets'],
      // Operators and compound assignments (longest match first)
      [
        /(?:\.\.\.|\.\.=|\.\.|->|::|\/\/=|\/\/|\+=|-=|\*=|\/=|%=|\^=|==|~=|<=|>=|=|<|>|\+|-|\*|\/|%|\^|#|:|;|,|\?)/,
        'operator'
      ],
      [/\./, 'delimiter']
    ],
    whitespace: [
      [/[ \t\r\n]+/, ''],
      [/--\[(=*)\[/, 'comment', '@comment.$1'],
      [/--.*$/, 'comment']
    ],
    comment: [
      [/[^\]]+/, 'comment'],
      [
        /\](=*)\]/,
        {
          cases: {
            '$1==$S2': { token: 'comment', next: '@pop' },
            '@default': 'comment'
          }
        }
      ],
      [/./, 'comment']
    ],
    longString: [
      [/[^\]]+/, 'string'],
      [
        /\](=*)\]/,
        {
          cases: {
            '$1==$S2': { token: 'string', next: '@pop' },
            '@default': 'string'
          }
        }
      ],
      [/./, 'string']
    ],
    stringDouble: [
      [/[^\\"]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/"/, 'string', '@pop']
    ],
    stringSingle: [
      [/[^\\']+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/'/, 'string', '@pop']
    ],
    interpString: [
      [/[^`{\\]+/, 'string'],
      [/@escapes/, 'string.escape'],
      [/\\./, 'string.escape.invalid'],
      [/\{/, { token: 'delimiter', next: '@interpExpression' }],
      [/`/, 'string', '@pop']
    ],
    interpExpression: [
      [/\}/, { token: 'delimiter', next: '@pop' }],
      { include: '@root' }
    ]
  }
}

monaco.languages.register({
  id: 'luau',
  extensions: ['.luau'],
  aliases: ['Luau', 'luau']
})
monaco.languages.setLanguageConfiguration('luau', luauLanguageConfiguration)
monaco.languages.setMonarchTokensProvider('luau', luauMonarchLanguage)

for (const mode of ['dark', 'light'] as const) {
  const theme = ROBLUE_THEME_TOKENS[mode].monaco
  monaco.editor.defineTheme(theme.id, {
    base: theme.base,
    inherit: true,
    rules: theme.rules,
    colors: theme.colors
  })
}

export { monaco }
