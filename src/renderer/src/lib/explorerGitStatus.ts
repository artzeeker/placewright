import type { FileNode, GitFileEntry } from '@shared/contracts'

export type ExplorerGitDecorationKind =
  | 'conflicted'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'added'
  | 'untracked'

export interface ExplorerGitDecoration {
  kind: ExplorerGitDecorationKind
  code: string
}

const DECORATION_PRIORITY: Record<ExplorerGitDecorationKind, number> = {
  untracked: 1,
  added: 1,
  renamed: 2,
  modified: 3,
  deleted: 4,
  conflicted: 5
}

function classifyGitFileEntry(entry: GitFileEntry): ExplorerGitDecoration {
  if (entry.conflicted) {
    return { kind: 'conflicted', code: '!' }
  }
  switch (entry.status) {
    case 'deleted':
      return { kind: 'deleted', code: 'D' }
    case 'modified':
    case 'typechange':
      return { kind: 'modified', code: 'M' }
    case 'renamed':
    case 'copied':
      return { kind: 'renamed', code: 'R' }
    case 'added':
      return { kind: 'added', code: 'A' }
    case 'untracked':
    default:
      return { kind: 'untracked', code: 'U' }
  }
}

function setHigherPriority(
  map: Map<string, ExplorerGitDecoration>,
  targetPath: string,
  candidate: ExplorerGitDecoration
): void {
  const existing = map.get(targetPath)
  if (!existing || DECORATION_PRIORITY[candidate.kind] > DECORATION_PRIORITY[existing.kind]) {
    map.set(targetPath, candidate)
  }
}

export function buildExplorerGitDecorations(
  files: readonly GitFileEntry[] | null | undefined
): Map<string, ExplorerGitDecoration> {
  const map = new Map<string, ExplorerGitDecoration>()
  if (!files || files.length === 0) {
    return map
  }
  for (const entry of files) {
    const normalized = entry.path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalized) continue
    const decoration = classifyGitFileEntry(entry)
    setHigherPriority(map, normalized, decoration)

    const segments = normalized.split('/')
    for (let i = 1; i < segments.length; i += 1) {
      const ancestor = segments.slice(0, i).join('/')
      if (ancestor) {
        setHigherPriority(map, ancestor, decoration)
      }
    }
  }
  return map
}

export function collectSubtreeDirectoryPaths(node: FileNode): string[] {
  if (node.kind !== 'directory') {
    return []
  }
  const result: string[] = [node.path]
  const walk = (children: FileNode[] | undefined): void => {
    if (!children) return
    for (const child of children) {
      if (child.kind === 'directory') {
        result.push(child.path)
        walk(child.children)
      }
    }
  }
  walk(node.children)
  return result
}

export function joinProjectAbsolutePath(projectPath: string, relativePath: string): string {
  const isWindows = projectPath.includes('\\') || /^[a-zA-Z]:/.test(projectPath)
  const sep = isWindows ? '\\' : '/'
  const cleanRoot = projectPath.replace(/[\\/]+$/, '')
  const cleanRel = relativePath
    .replace(/[\\/]+/g, sep)
    .replace(/^[\\/]+/, '')
  if (!cleanRel) {
    return cleanRoot
  }
  return `${cleanRoot}${sep}${cleanRel}`
}
