import { randomUUID } from 'node:crypto'
import {
  lstat,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import type {
  FileNode,
  Project,
  ProjectFileTree,
  SavedFile,
  TextFileContent
} from '@shared/contracts'
import type { ProjectService } from '../projects/projectService'

const MAX_EDITOR_BYTES = 2 * 1024 * 1024
const MAX_TREE_NODES = 8000
const MAX_TREE_DEPTH = 24
const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules'])

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export class FilesService {
  constructor(private readonly projectService: ProjectService) {}

  async list(projectId: string): Promise<ProjectFileTree> {
    const project = this.requireProject(projectId)
    let root: string
    try {
      root = await realpath(project.path)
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
          if (EXCLUDED_DIRECTORIES.has(entry.name)) {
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

  async read(projectId: string, relativePath: string): Promise<TextFileContent> {
    const project = this.requireProject(projectId)
    const resolved = await this.resolveExistingFile(project, relativePath)

    let fileStat
    try {
      fileStat = await lstat(resolved.target)
    } catch {
      throw new Error(`File not found: ${resolved.relativePath}`)
    }
    if (fileStat.size > MAX_EDITOR_BYTES) {
      throw new Error('File is too large for the editor (max 2 MB).')
    }

    let buffer: Buffer
    try {
      buffer = await readFile(resolved.target)
    } catch (error) {
      throw new Error(
        `Could not read ${resolved.relativePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    if (buffer.byteLength > MAX_EDITOR_BYTES) {
      throw new Error('File is too large for the editor (max 2 MB).')
    }
    if (buffer.includes(0)) {
      throw new Error('File appears to be binary and cannot be opened in the text editor.')
    }

    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } catch {
      throw new Error('File is not valid UTF-8 text.')
    }

    return {
      path: resolved.relativePath,
      content,
      size: buffer.byteLength,
      modifiedAt: fileStat.mtime.toISOString()
    }
  }

  async write(
    projectId: string,
    relativePath: string,
    content: string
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
    const tempPath = path.join(
      path.dirname(resolved.target),
      `.placewright-save-${randomUUID()}.tmp`
    )

    try {
      await writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx' })
      await rename(tempPath, resolved.target)
    } catch (error) {
      await unlink(tempPath).catch(() => undefined)
      throw new Error(
        `Could not save ${resolved.relativePath}: ${error instanceof Error ? error.message : String(error)}`
      )
    }

    const savedStat = await stat(resolved.target)
    return {
      path: resolved.relativePath,
      size: savedStat.size,
      modifiedAt: savedStat.mtime.toISOString()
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

  private async resolveExistingFile(
    project: Project,
    relativePath: string
  ): Promise<{ target: string; relativePath: string }> {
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
    if (segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment))) {
      throw new Error('Files inside .git or node_modules are not available in the editor.')
    }

    let root: string
    try {
      root = await realpath(project.path)
    } catch {
      throw new Error(`Project folder not found: ${project.path}`)
    }

    const candidate = path.resolve(root, ...segments)
    if (!isWithin(root, candidate)) {
      throw new Error('File path must stay inside the project folder.')
    }

    let targetStat
    try {
      targetStat = await lstat(candidate)
    } catch {
      throw new Error(`File not found: ${segments.join('/')}`)
    }
    if (targetStat.isSymbolicLink()) {
      throw new Error('Symbolic links cannot be opened in the editor.')
    }
    if (!targetStat.isFile()) {
      throw new Error('Path is not a regular file.')
    }

    let target: string
    try {
      target = await realpath(candidate)
    } catch {
      throw new Error(`File not found: ${segments.join('/')}`)
    }
    if (!isWithin(root, target)) {
      throw new Error('File resolves outside the project folder.')
    }

    return { target, relativePath: segments.join('/') }
  }
}
