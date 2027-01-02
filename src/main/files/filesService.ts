import { randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import type {
  FileNode,
  FileSearchMatch,
  FileSearchOptions,
  FileSearchResult,
  Project,
  ProjectFileTree,
  SavedFile,
  TextFileContent
} from '@shared/contracts'
import type { ProjectService } from '../projects/projectService'

const MAX_EDITOR_BYTES = 2 * 1024 * 1024
const MAX_TREE_NODES = 8000
const MAX_TREE_DEPTH = 24
const DEFAULT_MAX_SEARCH_RESULTS = 200
const MAX_SEARCH_RESULTS_CAP = 2000
const MAX_SEARCH_FILES = 20_000
const SEARCH_PREVIEW_CHARS = 200
const MAX_SEARCH_QUERY_LENGTH = 1024
const MAX_GLOB_PATTERNS = 20
const MAX_GLOB_LENGTH = 200

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function globToRegExp(rawPattern: string): { regex: RegExp; matchBaseOnly: boolean } {
  const normalized = rawPattern.replace(/\\/g, '/').replace(/^\.\//, '')
  const matchBaseOnly = !normalized.includes('/')
  let source = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i += 1
        }
      } else {
        source += '[^/]*'
      }
    } else if (ch === '?') {
      source += '[^/]'
    } else {
      source += escapeRegex(ch)
    }
  }
  source += '$'
  return {
    regex: new RegExp(source, process.platform === 'win32' ? 'i' : ''),
    matchBaseOnly
  }
}

function compileGlobPatterns(
  raw: string | undefined
): Array<{ regex: RegExp; matchBaseOnly: boolean }> {
  if (!raw || !raw.trim()) {
    return []
  }
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, MAX_GLOB_PATTERNS)
    .map((part) => part.slice(0, MAX_GLOB_LENGTH))
    .map(globToRegExp)
}

function matchesGlobPatterns(
  relativePath: string,
  patterns: ReadonlyArray<{ regex: RegExp; matchBaseOnly: boolean }>
): boolean {
  const normalized = relativePath.replace(/\\/g, '/')
  const baseName = normalized.slice(normalized.lastIndexOf('/') + 1)
  return patterns.some((entry) =>
    entry.regex.test(normalized) || (entry.matchBaseOnly && entry.regex.test(baseName))
  )
}
const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules'])
const LIST_EXCLUDED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'packages',
  'serverpackages',
  'devpackages',
  'build',
  'dist',
  'out',
  '.rokit'
])
const WINDOWS_INVALID_SEGMENT_CHARS = /[<>:"|?*\u0000-\u001f]/

// `fs.promises.realpath` already matches the native semantics on modern Node,
// but some Node versions expose the explicit native variant. Prefer it when
// available and fall back to the promise API otherwise.
const realpathNative: typeof realpath =
  (realpath as unknown as { native?: typeof realpath }).native ?? realpath

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as NodeJS.ErrnoException).code === code
  )
}

function normalizeForComparison(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(
    normalizeForComparison(root),
    normalizeForComparison(target)
  )
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

function isWithinOrEqual(root: string, target: string): boolean {
  return (
    normalizeForComparison(root) === normalizeForComparison(target) ||
    isWithin(root, target)
  )
}

function assertNotExcludedRelative(root: string, target: string): void {
  const relative = path.relative(root, target)
  const segments = relative.split(/[\\/]+/).filter(Boolean)
  if (segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment.toLowerCase()))) {
    throw new Error('Files inside .git or node_modules are not available in the editor.')
  }
}

function validateRelativePath(relativePath: string): string[] {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') {
    throw new Error('File path is required.')
  }
  if (relativePath.length > 1024 || relativePath.includes('\0')) {
    throw new Error('File path is invalid.')
  }

  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..'
    )
  ) {
    throw new Error('File path must be relative to the project folder.')
  }
  if (process.platform === 'win32') {
    if (segments.some((segment) => WINDOWS_INVALID_SEGMENT_CHARS.test(segment))) {
      throw new Error('File path contains characters that are not allowed on Windows.')
    }
    if (segments.some((segment) => /[ .]$/.test(segment))) {
      throw new Error('File path segments cannot end with a period or space on Windows.')
    }
  }
  if (segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment.toLowerCase()))) {
    throw new Error('Files inside .git or node_modules are not available in the editor.')
  }
  return segments
}

async function assertNoSymlinkAncestors(root: string, target: string): Promise<void> {
  const parent = path.dirname(target)
  const relative = path.relative(root, parent)
  if (!relative) {
    return
  }
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('File path must stay inside the project folder.')
  }

  let current = root
  for (const segment of relative.split(path.sep)) {
    if (!segment) {
      continue
    }
    current = path.join(current, segment)
    let info
    try {
      info = await lstat(current)
    } catch {
      throw new Error(`Path not found: ${relative}`)
    }
    if (info.isSymbolicLink()) {
      throw new Error('Symbolic links and junctions cannot be opened in the editor.')
    }
    if (!info.isDirectory()) {
      throw new Error('Path is not a directory.')
    }
  }
}

interface ResolvedEntry {
  root: string
  target: string
  relativePath: string
  segments: string[]
  isDirectory: boolean
}

interface ResolvedTarget {
  root: string
  target: string
  relativePath: string
  segments: string[]
}

export class FilesService {
  constructor(private readonly projectService: ProjectService) {}

  async list(projectId: string): Promise<ProjectFileTree> {
    const project = this.requireProject(projectId)
    let root: string
    try {
      root = await realpathNative(project.path)
    } catch {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    let nodeCount = 0
    let truncated = false

    const walk = async (
      directory: string,
      relativeDirectory: string,
      depth: number
    ): Promise<FileNode[]> => {
      if (depth > MAX_TREE_DEPTH) {
        truncated = true
        return []
      }

      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (depth === 0) {
          throw new Error(
            `Could not read project folder: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        return []
      }

      entries.sort((left, right) => {
        const leftDirectory = left.isDirectory() ? 0 : 1
        const rightDirectory = right.isDirectory() ? 0 : 1
        if (leftDirectory !== rightDirectory) {
          return leftDirectory - rightDirectory
        }
        return left.name.localeCompare(right.name)
      })

      const nodes: FileNode[] = []
      for (const entry of entries) {
        if (nodeCount >= MAX_TREE_NODES) {
          truncated = true
          break
        }
        if (entry.isSymbolicLink()) {
          continue
        }

        const relativePath = relativeDirectory
          ? `${relativeDirectory}/${entry.name}`
          : entry.name
        if (entry.isDirectory()) {
          if (LIST_EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
            continue
          }
          nodeCount += 1
          const children = await walk(
            path.join(directory, entry.name),
            relativePath,
            depth + 1
          )
          nodes.push({
            name: entry.name,
            path: relativePath,
            kind: 'directory',
            children
          })
        } else if (entry.isFile()) {
          nodeCount += 1
          nodes.push({
            name: entry.name,
            path: relativePath,
            kind: 'file'
          })
        }
      }
      return nodes
    }

    const nodes = await walk(root, '', 0)
    return {
      projectId: project.id,
      projectName: project.name,
      nodes,
      truncated
    }
  }

  async search(
    projectId: string,
    query: string,
    options: FileSearchOptions = {}
  ): Promise<FileSearchResult> {
    if (typeof query !== 'string' || query.trim().length === 0) {
      throw new Error('Search query cannot be empty.')
    }
    if (query.length > MAX_SEARCH_QUERY_LENGTH) {
      throw new Error(
        `Search query is too long (max ${MAX_SEARCH_QUERY_LENGTH} characters).`
      )
    }
    const project = this.requireProject(projectId)
    let root: string
    try {
      root = await realpathNative(project.path)
    } catch {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const caseSensitive = options?.caseSensitive === true
    const wholeWord = options?.wholeWord === true
    const useRegex = options?.regex === true
    const includePatterns = compileGlobPatterns(options?.include)
    const excludePatterns = compileGlobPatterns(options?.exclude)
    const rawMaxResults = options?.maxResults
    const maxResults =
      typeof rawMaxResults === 'number' && Number.isFinite(rawMaxResults)
        ? Math.min(MAX_SEARCH_RESULTS_CAP, Math.max(1, Math.trunc(rawMaxResults)))
        : DEFAULT_MAX_SEARCH_RESULTS
    const needle = caseSensitive ? query : query.toLowerCase()
    let lineMatcher: RegExp | null = null
    if (useRegex || wholeWord) {
      const basePattern = useRegex ? query : escapeRegex(query)
      const wrapped = wholeWord ? `(?<![A-Za-z0-9_])(?:${basePattern})(?![A-Za-z0-9_])` : basePattern
      try {
        lineMatcher = new RegExp(wrapped, caseSensitive ? 'g' : 'gi')
      } catch (err) {
        throw new Error(
          `Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    const matches: FileSearchMatch[] = []
    let truncated = false
    let stop = false
    let visitedFiles = 0

    const searchFile = async (
      absolutePath: string,
      relativePath: string
    ): Promise<void> => {
      if (includePatterns.length > 0 && !matchesGlobPatterns(relativePath, includePatterns)) {
        return
      }
      if (excludePatterns.length > 0 && matchesGlobPatterns(relativePath, excludePatterns)) {
        return
      }
      let info
      try {
        info = await lstat(absolutePath)
      } catch {
        return
      }
      if (!info.isFile() || info.isSymbolicLink()) {
        return
      }
      if (info.size > MAX_EDITOR_BYTES) {
        return
      }
      let buffer: Buffer
      try {
        buffer = await readFile(absolutePath)
      } catch {
        return
      }
      if (buffer.length > MAX_EDITOR_BYTES || buffer.includes(0)) {
        return
      }
      let text: string
      try {
        text = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true
        }).decode(buffer)
      } catch {
        return
      }
      if (!text) {
        return
      }

      const lines = text.split(/\r?\n/)
      for (let index = 0; index < lines.length; index += 1) {
        const rawLine = lines[index]
        if (lineMatcher) {
          lineMatcher.lastIndex = 0
          let match: RegExpExecArray | null
          while (!stop && (match = lineMatcher.exec(rawLine)) !== null) {
            matches.push({
              path: relativePath,
              line: index + 1,
              column: match.index + 1,
              preview: rawLine.trim().slice(0, SEARCH_PREVIEW_CHARS)
            })
            if (matches.length > maxResults) {
              truncated = true
              stop = true
              break
            }
            if (match[0].length === 0) {
              lineMatcher.lastIndex += 1
            }
          }
        } else {
          const haystack = caseSensitive ? rawLine : rawLine.toLowerCase()
          let fromIndex = 0
          while (!stop) {
            const hit = haystack.indexOf(needle, fromIndex)
            if (hit < 0) {
              break
            }
            matches.push({
              path: relativePath,
              line: index + 1,
              column: hit + 1,
              preview: rawLine.trim().slice(0, SEARCH_PREVIEW_CHARS)
            })
            if (matches.length > maxResults) {
              truncated = true
              stop = true
              break
            }
            fromIndex = hit + Math.max(1, needle.length)
          }
        }
        if (stop) {
          return
        }
      }
    }

    const walk = async (
      directory: string,
      relativeDirectory: string,
      depth: number
    ): Promise<void> => {
      if (stop) {
        return
      }
      if (depth > MAX_TREE_DEPTH) {
        truncated = true
        stop = true
        return
      }

      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (depth === 0) {
          throw new Error(
            `Could not read project folder: ${errorMessage(error)}`
          )
        }
        return
      }

      entries.sort((left, right) => {
        const leftDirectory = left.isDirectory() ? 0 : 1
        const rightDirectory = right.isDirectory() ? 0 : 1
        if (leftDirectory !== rightDirectory) {
          return leftDirectory - rightDirectory
        }
        return left.name.localeCompare(right.name)
      })

      for (const entry of entries) {
        if (stop) {
          return
        }
        if (entry.isSymbolicLink()) {
          continue
        }
        const relativePath = relativeDirectory
          ? `${relativeDirectory}/${entry.name}`
          : entry.name
        if (entry.isDirectory()) {
          if (LIST_EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
            continue
          }
          await walk(path.join(directory, entry.name), relativePath, depth + 1)
        } else if (entry.isFile()) {
          visitedFiles += 1
          if (visitedFiles > MAX_SEARCH_FILES) {
            truncated = true
            stop = true
            return
          }
          await searchFile(path.join(directory, entry.name), relativePath)
        }
      }
    }

    await walk(root, '', 0)
    if (matches.length > maxResults) {
      matches.length = maxResults
    }
    return { query, matches, truncated }
  }

  async read(projectId: string, relativePath: string): Promise<TextFileContent> {
    const project = this.requireProject(projectId)
    const resolved = await this.resolveExistingFile(project, relativePath)

    let handle
    try {
      handle = await open(resolved.target, 'r')
    } catch (error) {
      throw new Error(
        `Could not read ${resolved.relativePath}: ${errorMessage(error)}`
      )
    }

    try {
      const fileStat = await handle.stat()
      if (!fileStat.isFile()) {
        throw new Error('Path is not a regular file.')
      }
      if (fileStat.size > MAX_EDITOR_BYTES) {
        throw new Error('File is too large for the editor (max 2 MB).')
      }

      const buffer = Buffer.alloc(MAX_EDITOR_BYTES + 1)
      let total = 0
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          total,
          buffer.length - total,
          total
        )
        if (bytesRead === 0) {
          break
        }
        total += bytesRead
      }
      if (total > MAX_EDITOR_BYTES) {
        throw new Error('File is too large for the editor (max 2 MB).')
      }

      const data = buffer.subarray(0, total)
      if (data.includes(0)) {
        throw new Error('File appears to be binary and cannot be opened in the text editor.')
      }

      let content: string
      try {
        content = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true
        }).decode(data)
      } catch {
        throw new Error('File is not valid UTF-8 text.')
      }

      return {
        path: resolved.relativePath,
        content,
        size: total,
        modifiedAt: fileStat.mtime.toISOString()
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
  }

  async write(
    projectId: string,
    relativePath: string,
    content: string,
    options: { expectedModifiedAt?: string } = {}
  ): Promise<SavedFile> {
    if (typeof content !== 'string') {
      throw new Error('File content must be a string.')
    }
    if (content.includes('\0')) {
      throw new Error('File content contains invalid characters.')
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_EDITOR_BYTES) {
      throw new Error('File is too large for the editor (max 2 MB).')
    }

    const project = this.requireProject(projectId)
    const resolved = await this.resolveExistingFile(project, relativePath)

    let currentStat
    try {
      currentStat = await lstat(resolved.target)
    } catch {
      throw new Error(`File not found: ${resolved.relativePath}`)
    }
    if (currentStat.isSymbolicLink()) {
      throw new Error('Symbolic links cannot be opened in the editor.')
    }
    if (!currentStat.isFile()) {
      throw new Error('Path is not a regular file.')
    }
    if (
      typeof options.expectedModifiedAt === 'string' &&
      currentStat.mtime.toISOString() !== options.expectedModifiedAt
    ) {
      throw new Error(
        'File changed on disk since it was opened. Reload before saving.'
      )
    }

    const parentDir = path.dirname(resolved.target)
    await this.assertDirectoryWithinRoot(resolved.root, parentDir)

    const tempPath = path.join(parentDir, `.roblue-save-${randomUUID()}.tmp`)
    const mode =
      process.platform === 'win32' ? undefined : currentStat.mode & 0o777

    try {
      await writeFile(tempPath, content, {
        encoding: 'utf8',
        flag: 'wx',
        ...(mode !== undefined ? { mode } : {})
      })
      if (mode !== undefined) {
        await chmod(tempPath, mode).catch(() => undefined)
      }
      // Re-check right before the rename in case an ancestor was swapped for a
      // junction/symlink while the temp file was being written.
      await this.assertDirectoryWithinRoot(resolved.root, parentDir)
      await rename(tempPath, resolved.target)
    } catch (error) {
      await unlink(tempPath).catch(() => undefined)
      throw new Error(
        `Could not save ${resolved.relativePath}: ${errorMessage(error)}`
      )
    }

    const savedStat = await stat(resolved.target)
    return {
      path: resolved.relativePath,
      size: savedStat.size,
      modifiedAt: savedStat.mtime.toISOString()
    }
  }

  async createFile(
    projectId: string,
    relativePath: string,
    content = ''
  ): Promise<SavedFile> {
    if (typeof content !== 'string') {
      throw new Error('File content must be a string.')
    }
    if (content.includes('\0')) {
      throw new Error('File content contains invalid characters.')
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_EDITOR_BYTES) {
      throw new Error('File is too large for the editor (max 2 MB).')
    }

    const project = this.requireProject(projectId)
    const resolved = await this.resolveProjectRelative(project, relativePath)
    const parentSegments = resolved.segments.slice(0, -1)
    if (parentSegments.length > 0) {
      await this.ensureDirectoryChain(resolved.root, parentSegments, true)
    }
    await this.assertDirectoryWithinRoot(
      resolved.root,
      path.dirname(resolved.target)
    )

    let exists = true
    try {
      await lstat(resolved.target)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        exists = false
      } else {
        throw new Error(
          `Could not inspect ${resolved.relativePath}: ${errorMessage(error)}`
        )
      }
    }
    if (exists) {
      throw new Error(`Path already exists: ${resolved.relativePath}`)
    }

    try {
      await writeFile(resolved.target, content, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (isErrno(error, 'EEXIST')) {
        throw new Error(`Path already exists: ${resolved.relativePath}`)
      }
      throw new Error(
        `Could not create ${resolved.relativePath}: ${errorMessage(error)}`
      )
    }

    const savedStat = await lstat(resolved.target)
    return {
      path: resolved.relativePath,
      size: savedStat.size,
      modifiedAt: savedStat.mtime.toISOString()
    }
  }

  async createDirectory(projectId: string, relativePath: string): Promise<FileNode> {
    const project = this.requireProject(projectId)
    const resolved = await this.resolveProjectRelative(project, relativePath)
    await this.ensureDirectoryChain(resolved.root, resolved.segments, false)
    return {
      name: path.basename(resolved.target),
      path: resolved.relativePath,
      kind: 'directory',
      children: []
    }
  }

  async renamePath(
    projectId: string,
    oldRelativePath: string,
    newRelativePath: string
  ): Promise<{ oldPath: string; newPath: string }> {
    const project = this.requireProject(projectId)
    const source = await this.resolveExistingEntry(project, oldRelativePath, true)
    const destination = await this.resolveProjectRelative(project, newRelativePath)

    await assertNoSymlinkAncestors(destination.root, destination.target)
    await this.assertDirectoryWithinRoot(
      source.root,
      path.dirname(source.target)
    )
    await this.assertDirectoryWithinRoot(
      destination.root,
      path.dirname(destination.target)
    )

    let destinationExists = true
    try {
      await lstat(destination.target)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        destinationExists = false
      } else {
        throw new Error(
          `Could not inspect ${destination.relativePath}: ${errorMessage(error)}`
        )
      }
    }
    if (destinationExists) {
      throw new Error(`Destination already exists: ${destination.relativePath}`)
    }

    if (
      source.isDirectory &&
      (normalizeForComparison(source.target) ===
        normalizeForComparison(destination.target) ||
        isWithin(source.target, destination.target))
    ) {
      throw new Error('Cannot move a folder inside itself.')
    }

    try {
      await rename(source.target, destination.target)
    } catch (error) {
      throw new Error(
        `Could not rename ${source.relativePath}: ${errorMessage(error)}`
      )
    }

    return {
      oldPath: source.relativePath,
      newPath: destination.relativePath
    }
  }

  async deletePath(projectId: string, relativePath: string): Promise<void> {
    const project = this.requireProject(projectId)
    const entry = await this.resolveExistingEntry(project, relativePath, true)
    await this.assertDirectoryWithinRoot(entry.root, path.dirname(entry.target))
    try {
      await rm(entry.target, { recursive: entry.isDirectory, force: false })
    } catch (error) {
      throw new Error(
        `Could not delete ${entry.relativePath}: ${errorMessage(error)}`
      )
    }
  }

  private requireProject(projectId: string): Project {
    const project = this.projectService.findById(projectId)
    if (!project) {
      throw new Error('Project not found.')
    }
    if (!project.exists) {
      throw new Error(`Project folder not found: ${project.path}`)
    }
    return project
  }

  private async resolveProjectRoot(project: Project): Promise<string> {
    try {
      return await realpathNative(project.path)
    } catch {
      throw new Error(`Project folder not found: ${project.path}`)
    }
  }

  private async assertDirectoryWithinRoot(
    root: string,
    directory: string
  ): Promise<void> {
    let real: string
    try {
      real = await realpathNative(directory)
    } catch {
      throw new Error('File path must stay inside the project folder.')
    }
    if (!isWithinOrEqual(root, real)) {
      throw new Error('File resolves outside the project folder.')
    }
    assertNotExcludedRelative(root, real)
  }

  private async resolveProjectRelative(
    project: Project,
    relativePath: string
  ): Promise<ResolvedTarget> {
    const segments = validateRelativePath(relativePath)
    const root = await this.resolveProjectRoot(project)
    const target = path.resolve(root, ...segments)
    if (!isWithin(root, target)) {
      throw new Error('File path must stay inside the project folder.')
    }
    assertNotExcludedRelative(root, target)
    return { root, target, relativePath: segments.join('/'), segments }
  }

  private async resolveExistingEntry(
    project: Project,
    relativePath: string,
    allowDirectory: boolean
  ): Promise<ResolvedEntry> {
    const segments = validateRelativePath(relativePath)
    const root = await this.resolveProjectRoot(project)
    const candidate = path.resolve(root, ...segments)
    if (!isWithin(root, candidate)) {
      throw new Error('File path must stay inside the project folder.')
    }
    assertNotExcludedRelative(root, candidate)
    await assertNoSymlinkAncestors(root, candidate)

    let targetStat
    try {
      targetStat = await lstat(candidate)
    } catch {
      throw new Error(`File not found: ${segments.join('/')}`)
    }
    if (targetStat.isSymbolicLink()) {
      throw new Error('Symbolic links cannot be opened in the editor.')
    }
    const isDirectory = targetStat.isDirectory()
    if (!targetStat.isFile() && !(allowDirectory && isDirectory)) {
      throw new Error(
        allowDirectory
          ? 'Path is not a regular file or folder.'
          : 'Path is not a regular file.'
      )
    }

    let target: string
    try {
      target = await realpathNative(candidate)
    } catch {
      throw new Error(`File not found: ${segments.join('/')}`)
    }
    if (!isWithin(root, target)) {
      throw new Error('File resolves outside the project folder.')
    }
    assertNotExcludedRelative(root, target)

    return {
      root,
      target,
      relativePath: segments.join('/'),
      segments,
      isDirectory
    }
  }

  private async resolveExistingFile(
    project: Project,
    relativePath: string
  ): Promise<ResolvedTarget> {
    const entry = await this.resolveExistingEntry(project, relativePath, false)
    return {
      root: entry.root,
      target: entry.target,
      relativePath: entry.relativePath,
      segments: entry.segments
    }
  }

  private async ensureDirectoryChain(
    root: string,
    segments: string[],
    allowExistingFinal: boolean
  ): Promise<string[]> {
    const created: string[] = []
    let current = root
    for (let index = 0; index < segments.length; index += 1) {
      current = path.join(current, segments[index])
      let info
      let exists = true
      try {
        info = await lstat(current)
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) {
          throw new Error(
            `Could not inspect project folder: ${errorMessage(error)}`
          )
        }
        exists = false
      }

      if (exists && info) {
        if (info.isSymbolicLink()) {
          throw new Error('Symbolic links and junctions cannot be opened in the editor.')
        }
        if (!info.isDirectory()) {
          throw new Error(
            `Path is not a directory: ${segments.slice(0, index + 1).join('/')}`
          )
        }
        if (index === segments.length - 1 && !allowExistingFinal) {
          throw new Error(`Folder already exists: ${segments.join('/')}`)
        }
        continue
      }

      try {
        await mkdir(current)
        created.push(current)
      } catch (mkdirError) {
        if (isErrno(mkdirError, 'EEXIST')) {
          const raced = await lstat(current).catch(() => null)
          if (!raced || raced.isSymbolicLink() || !raced.isDirectory()) {
            throw new Error(
              `Path is not a directory: ${segments.slice(0, index + 1).join('/')}`
            )
          }
          if (index === segments.length - 1 && !allowExistingFinal) {
            throw new Error(`Folder already exists: ${segments.join('/')}`)
          }
          continue
        }
        throw new Error(
          `Could not create folder ${segments.slice(0, index + 1).join('/')}: ${errorMessage(mkdirError)}`
        )
      }
    }
    return created
  }
}
