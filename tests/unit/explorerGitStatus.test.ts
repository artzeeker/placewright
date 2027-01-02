import { describe, expect, it } from 'vitest'
import type { FileNode, GitFileEntry } from '@shared/contracts'
import {
  buildExplorerGitDecorations,
  collectSubtreeDirectoryPaths,
  joinProjectAbsolutePath
} from '../../src/renderer/src/lib/explorerGitStatus'

function makeGitFile(
  filePath: string,
  status: GitFileEntry['status'],
  conflicted = false
): GitFileEntry {
  return {
    path: filePath,
    originalPath: null,
    indexStatus: status === 'untracked' ? '?' : ' ',
    workTreeStatus: status === 'untracked' ? '?' : 'M',
    status,
    staged: false,
    unstaged: true,
    conflicted
  }
}

describe('explorerGitStatus helpers', () => {
  it('propagates highest-priority Git status decorations to ancestor folders', () => {
    const map = buildExplorerGitDecorations([
      makeGitFile('src/a/untracked.luau', 'untracked'),
      makeGitFile('src/a/modified.luau', 'modified'),
      makeGitFile('src/b/renamed.luau', 'renamed'),
      makeGitFile('src/c/deleted.luau', 'deleted'),
      makeGitFile('src/d/conflict.luau', 'modified', true)
    ])

    expect(map.get('src/a/untracked.luau')).toEqual({ kind: 'untracked', code: 'U' })
    expect(map.get('src/a/modified.luau')).toEqual({ kind: 'modified', code: 'M' })
    expect(map.get('src/a')).toEqual({ kind: 'modified', code: 'M' })
    expect(map.get('src/b')).toEqual({ kind: 'renamed', code: 'R' })
    expect(map.get('src/c')).toEqual({ kind: 'deleted', code: 'D' })
    expect(map.get('src/d')).toEqual({ kind: 'conflicted', code: '!' })
    expect(map.get('src')).toEqual({ kind: 'conflicted', code: '!' })
  })

  it('collects subtree directory paths recursively while skipping files', () => {
    const tree: FileNode = {
      name: 'src',
      path: 'src',
      kind: 'directory',
      children: [
        { name: 'init.luau', path: 'src/init.luau', kind: 'file' },
        {
          name: 'nested',
          path: 'src/nested',
          kind: 'directory',
          children: [
            { name: 'deep', path: 'src/nested/deep', kind: 'directory', children: [] }
          ]
        }
      ]
    }
    expect(collectSubtreeDirectoryPaths(tree)).toEqual([
      'src',
      'src/nested',
      'src/nested/deep'
    ])
    expect(
      collectSubtreeDirectoryPaths({
        name: 'init.luau',
        path: 'src/init.luau',
        kind: 'file'
      })
    ).toEqual([])
  })

  it('joins absolute paths cleanly for Windows and POSIX roots', () => {
    expect(joinProjectAbsolutePath('C:\\Users\\Dev\\Game\\', 'src/init.luau')).toBe(
      'C:\\Users\\Dev\\Game\\src\\init.luau'
    )
    expect(joinProjectAbsolutePath('/home/dev/game/', '/src/init.luau')).toBe(
      '/home/dev/game/src/init.luau'
    )
  })
})
