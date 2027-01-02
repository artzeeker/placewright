import { describe, expect, it } from 'vitest'
import type { GitFileEntry } from '@shared/contracts'
import { buildGitFileTree, flattenGitTreeFiles } from '../../src/renderer/src/lib/gitFileTree'

function entry(filePath: string): GitFileEntry {
  return {
    path: filePath,
    originalPath: null,
    indexStatus: null,
    workTreeStatus: 'M',
    status: 'modified',
    staged: false,
    unstaged: true,
    conflicted: false
  }
}

describe('buildGitFileTree', () => {
  it('places folders before root files and sorts each group alphabetically', () => {
    const tree = buildGitFileTree([
      entry('z.md'),
      entry('src/b.luau'),
      entry('README.md'),
      entry('assets/icon.png'),
      entry('src/a.luau')
    ])

    expect(tree.map((node) => `${node.kind}:${node.name}`)).toEqual([
      'folder:assets',
      'folder:src',
      'file:README.md',
      'file:z.md'
    ])

    const src = tree[1]
    expect(src.kind).toBe('folder')
    if (src.kind === 'folder') {
      expect(src.fileCount).toBe(2)
      expect(src.filePaths).toEqual(['src/a.luau', 'src/b.luau'])
      expect(src.children.map((child) => child.name)).toEqual(['a.luau', 'b.luau'])
    }
  })

  it('compacts single-child folder chains and aggregates descendant counts', () => {
    const tree = buildGitFileTree([
      entry('src/renderer/src/components/ChatView.tsx'),
      entry('src/renderer/src/components/GitRightPane.tsx'),
      entry('src/renderer/src/styles/tokens.css')
    ])

    expect(tree).toHaveLength(1)
    const rootFolder = tree[0]
    expect(rootFolder.kind).toBe('folder')
    if (rootFolder.kind === 'folder') {
      expect(rootFolder.name).toBe('src/renderer/src')
      expect(rootFolder.path).toBe('src/renderer/src')
      expect(rootFolder.fileCount).toBe(3)
      expect(rootFolder.filePaths).toEqual([
        'src/renderer/src/components/ChatView.tsx',
        'src/renderer/src/components/GitRightPane.tsx',
        'src/renderer/src/styles/tokens.css'
      ])
      expect(rootFolder.children.map((child) => `${child.kind}:${child.name}`)).toEqual([
        'folder:components',
        'folder:styles'
      ])
    }
  })

  it('flattens files in exact visual tree order', () => {
    const tree = buildGitFileTree([
      entry('package.json'),
      entry('src/b.ts'),
      entry('src/nested/c.ts'),
      entry('src/a.ts')
    ])

    expect(flattenGitTreeFiles(tree).map((item) => item.path)).toEqual([
      'src/nested/c.ts',
      'src/a.ts',
      'src/b.ts',
      'package.json'
    ])
  })

  it('normalizes backslashes and leading ./ prefixes', () => {
    const tree = buildGitFileTree([entry('.\\src\\init.luau')])
    expect(tree).toHaveLength(1)
    const folder = tree[0]
    expect(folder.kind).toBe('folder')
    if (folder.kind === 'folder') {
      expect(folder.name).toBe('src')
      expect(folder.path).toBe('src')
      expect(folder.filePaths).toEqual(['.\\src\\init.luau'])
    }
  })
})
