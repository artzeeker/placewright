import { describe, expect, it } from 'vitest'
import {
  classifyMediaPath,
  detectCalloutKind,
  extractToolTargetSummary,
  isSafeDataImageUrl,
  parseWorkspaceFileHref,
  safeMarkdownUrlTransform
} from '../../src/renderer/src/lib/chatRichContent'

describe('chatRichContent helpers', () => {
  it('preserves safe local, file://, https, and raster data URLs in safeMarkdownUrlTransform', () => {
    expect(safeMarkdownUrlTransform('file:///C:/Users/Dev/preview.png')).toBe(
      'file:///C:/Users/Dev/preview.png'
    )
    expect(safeMarkdownUrlTransform('C:\\Users\\Dev\\preview.png')).toBe(
      'C:\\Users\\Dev\\preview.png'
    )
    expect(safeMarkdownUrlTransform('C:/Users/Dev/preview.png')).toBe(
      'C:/Users/Dev/preview.png'
    )
    expect(safeMarkdownUrlTransform('data:image/png;base64,AAAA')).toBe(
      'data:image/png;base64,AAAA'
    )
    expect(safeMarkdownUrlTransform('https://example.com/a.png')).toBe(
      'https://example.com/a.png'
    )
    expect(safeMarkdownUrlTransform('src/init.luau:12')).toBe('src/init.luau:12')
    expect(safeMarkdownUrlTransform('javascript:alert(1)')).toBe('')
    expect(safeMarkdownUrlTransform('data:image/svg+xml;base64,PHN2Zz4=')).toBe('')
  })

  it('classifies local media paths and rejects remote or non-media links', () => {
    expect(classifyMediaPath('preview.png')).toBe('image')
    expect(classifyMediaPath('assets/logo.SVG?v=2#top')).toBe('image')
    expect(classifyMediaPath('captures/demo.mp4')).toBe('video')
    expect(classifyMediaPath('clips/run.webm')).toBe('video')
    expect(classifyMediaPath('sfx/jump.mp3')).toBe('audio')
    expect(classifyMediaPath('sfx/coin.ogg')).toBe('audio')
    expect(classifyMediaPath('https://example.com/a.png')).toBeNull()
    expect(classifyMediaPath('data:image/png;base64,AAAA')).toBeNull()
    expect(classifyMediaPath('src/init.luau')).toBeNull()
  })

  it('allows only raster base64 data URLs and blocks inline SVG data URLs', () => {
    expect(isSafeDataImageUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(isSafeDataImageUrl('data:image/webp;base64,BBBB')).toBe(true)
    expect(isSafeDataImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isSafeDataImageUrl('javascript:alert(1)')).toBe(false)
  })

  it('parses workspace file links including Windows file:// URLs and rejects escapes', () => {
    const winProject = 'C:\\Users\\Dev\\MyGame'
    expect(
      parseWorkspaceFileHref('file:///C:/Users/Dev/MyGame/src/init.luau#L10-L20', winProject)
    ).toEqual({
      relativePath: 'src/init.luau',
      line: 10
    })
    expect(
      parseWorkspaceFileHref('file:///c:/users/dev/mygame/src/main.luau:25:4', winProject)
    ).toEqual({
      relativePath: 'src/main.luau',
      line: 25
    })
    expect(parseWorkspaceFileHref('./src/server/game.luau#L12', winProject)).toEqual({
      relativePath: 'src/server/game.luau',
      line: 12
    })
    expect(parseWorkspaceFileHref('src/client.luau:42', winProject)).toEqual({
      relativePath: 'src/client.luau',
      line: 42
    })
    expect(parseWorkspaceFileHref('../outside.luau', winProject)).toBeNull()
    expect(parseWorkspaceFileHref('file:///C:/Other/secret.luau', winProject)).toBeNull()
    expect(parseWorkspaceFileHref('https://roblox.com/docs', winProject)).toBeNull()
    expect(parseWorkspaceFileHref('javascript:void(0)', winProject)).toBeNull()
  })

  it('extracts tool target summary from locations or JSON rawInputPreview', () => {
    expect(
      extractToolTargetSummary({
        toolName: 'read_file',
        title: 'Read file',
        locations: ['src/init.luau:14'],
        rawInputPreview: null
      })
    ).toEqual({
      primary: 'src/init.luau:14',
      filePath: 'src/init.luau',
      line: 14
    })
    expect(
      extractToolTargetSummary({
        toolName: 'edit_file',
        title: 'Edit',
        locations: [],
        rawInputPreview: JSON.stringify({ file_path: 'src/game.luau', start_line: 7 })
      })
    ).toEqual({
      primary: 'src/game.luau:7',
      filePath: 'src/game.luau',
      line: 7
    })
    expect(
      extractToolTargetSummary({
        toolName: 'shell',
        title: 'Run command',
        locations: [],
        rawInputPreview: JSON.stringify({ command: 'npm test' })
      })
    ).toEqual({
      primary: 'npm test',
      filePath: null
    })
  })

  it('detects GitHub-style alert callouts case-insensitively', () => {
    expect(detectCalloutKind('[!TIP] Press Edit to inspect')).toEqual({
      kind: 'tip',
      label: 'Tip',
      remainder: 'Press Edit to inspect'
    })
    expect(detectCalloutKind('[!warning]\nBe careful here')).toEqual({
      kind: 'warning',
      label: 'Warning',
      remainder: 'Be careful here'
    })
    expect(detectCalloutKind('Normal blockquote text')).toBeNull()
  })
})
