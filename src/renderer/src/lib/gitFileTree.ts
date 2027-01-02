import type { GitFileEntry } from '@shared/contracts'

export interface GitTreeFolderNode {
  kind: 'folder'
  path: string
  name: string
  fileCount: number
  filePaths: string[]
  children: GitTreeNode[]
}

export interface GitTreeFileNode {
  kind: 'file'
  path: string
  name: string
  entry: GitFileEntry
}

export type GitTreeNode = GitTreeFolderNode | GitTreeFileNode

interface MutableFolder {
  path: string
  name: string
  folders: Map<string, MutableFolder>
  files: GitTreeFileNode[]
}

function normalizeEntryPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
}

function finalizeFolder(folder: MutableFolder): GitTreeFolderNode {
  const folderChildren = Array.from(folder.folders.values())
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
    .map(finalizeFolder)

  const fileChildren = folder.files
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))

  const children: GitTreeNode[] = [...folderChildren, ...fileChildren]

  // Compact single-child directory chains (e.g. renderer -> src => renderer/src).
  let compactedPath = folder.path
  let compactedName = folder.name
  let compactedChildren = children
  while (compactedChildren.length === 1 && compactedChildren[0].kind === 'folder') {
    const only = compactedChildren[0]
    compactedPath = only.path
    compactedName = `${compactedName}/${only.name}`
    compactedChildren = only.children
  }

  const filePaths: string[] = []
  for (const child of compactedChildren) {
    if (child.kind === 'folder') {
      filePaths.push(...child.filePaths)
    } else {
      filePaths.push(child.entry.path)
    }
  }

  return {
    kind: 'folder',
    path: compactedPath,
    name: compactedName,
    fileCount: filePaths.length,
    filePaths,
    children: compactedChildren
  }
}

export function buildGitFileTree(entries: GitFileEntry[]): GitTreeNode[] {
  const root: MutableFolder = {
    path: '',
    name: '',
    folders: new Map(),
    files: []
  }

  for (const entry of entries) {
    const normalized = normalizeEntryPath(entry.path)
    const segments = normalized.split('/').filter(Boolean)
    if (segments.length <= 1) {
      root.files.push({
        kind: 'file',
        path: entry.path,
        name: segments[0] ?? entry.path,
        entry
      })
      continue
    }

    let current = root
    let currentPath = ''
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]
      currentPath = currentPath ? `${currentPath}/${seg}` : seg
      let next = current.folders.get(seg)
      if (!next) {
        next = {
          path: currentPath,
          name: seg,
          folders: new Map(),
          files: []
        }
        current.folders.set(seg, next)
      }
      current = next
    }

    const fileName = segments[segments.length - 1]
    current.files.push({
      kind: 'file',
      path: entry.path,
      name: fileName,
      entry
    })
  }

  const folderNodes = Array.from(root.folders.values())
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
    .map(finalizeFolder)

  const fileNodes = root.files
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))

  return [...folderNodes, ...fileNodes]
}

export function flattenGitTreeFiles(nodes: GitTreeNode[]): GitFileEntry[] {
  const out: GitFileEntry[] = []
  for (const node of nodes) {
    if (node.kind === 'folder') {
      out.push(...flattenGitTreeFiles(node.children))
    } else {
      out.push(node.entry)
    }
  }
  return out
}
