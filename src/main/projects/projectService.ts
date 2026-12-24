import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Project } from '@shared/contracts'
import type { ProjectRepository, StoredProject } from '../database/projectRepository'

function isDirectory(folderPath: string): boolean {
  try {
    return statSync(folderPath).isDirectory()
  } catch {
    return false
  }
}

async function isDirectoryAsync(folderPath: string): Promise<boolean> {
  try {
    return (await stat(folderPath)).isDirectory()
  } catch {
    return false
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function canonicalPath(folderPath: string): string {
  try {
    return realpathSync.native(folderPath)
  } catch {
    return folderPath
  }
}

function isFilesystemRoot(folderPath: string): boolean {
  return path.parse(folderPath).root === folderPath
}

function validateFolderPathInput(folderPath: string): string {
  const raw = folderPath.trim()
  if (!raw) {
    throw new Error('Folder path is required.')
  }
  if (raw.length > 4096 || raw.includes('\0')) {
    throw new Error('Folder path is not valid.')
  }
  const absolute = path.resolve(raw)
  if (isFilesystemRoot(absolute)) {
    throw new Error(`Filesystem roots cannot be used as a project folder: ${absolute}`)
  }
  return absolute
}

function assertDirectoryExists(absolute: string): void {
  if (!isDirectory(absolute)) {
    if (existsSync(absolute)) {
      throw new Error(`Path is not a folder: ${absolute}`)
    }
    throw new Error(`Folder not found: ${absolute}`)
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const code = (error as { code?: unknown }).code
  if (typeof code === 'string' && /unique/i.test(code)) {
    return true
  }
  const errcode = (error as { errcode?: unknown }).errcode
  if (errcode === 2067) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return /unique/i.test(message) && /constraint/i.test(message)
}

function toProject(record: StoredProject): Project {
  const exists = isDirectory(record.path)
  return {
    id: record.id,
    name: record.name,
    path: record.path,
    createdAt: record.createdAt,
    lastOpenedAt: record.lastOpenedAt,
    exists,
    isGitRepo: exists && existsSync(path.join(record.path, '.git'))
  }
}

async function toProjectAsync(record: StoredProject): Promise<Project> {
  const [exists, hasGitEntry] = await Promise.all([
    isDirectoryAsync(record.path),
    pathExists(path.join(record.path, '.git'))
  ])
  return {
    id: record.id,
    name: record.name,
    path: record.path,
    createdAt: record.createdAt,
    lastOpenedAt: record.lastOpenedAt,
    exists,
    isGitRepo: exists && hasGitEntry
  }
}

export class ProjectService {
  constructor(
    private readonly repository: ProjectRepository,
    private readonly now: () => Date = () => new Date()
  ) {}

  list(): Project[] {
    return this.repository.list().map(toProject)
  }

  async listAsync(): Promise<Project[]> {
    const records = this.repository.list()
    return Promise.all(records.map((record) => toProjectAsync(record)))
  }

  register(folderPath: string): Project {
    const absolute = validateFolderPathInput(folderPath)
    assertDirectoryExists(absolute)

    const canonical = canonicalPath(absolute)
    if (isFilesystemRoot(canonical)) {
      throw new Error(`Filesystem roots cannot be used as a project folder: ${canonical}`)
    }
    const timestamp = this.now().toISOString()

    const existing = this.repository.findByPath(canonical)
    if (existing) {
      const opened = this.repository.updateLastOpened(existing.id, timestamp) ?? existing
      return toProject(opened)
    }

    const name = path.basename(canonical) || canonical
    let record: StoredProject
    try {
      record = this.repository.insert({
        id: randomUUID(),
        name,
        path: canonical,
        createdAt: timestamp
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const raced = this.repository.findByPath(canonical)
        if (raced) {
          const opened = this.repository.updateLastOpened(raced.id, timestamp) ?? raced
          return toProject(opened)
        }
      }
      throw error
    }

    return toProject(record)
  }

  open(projectId: string): Project {
    const existing = this.repository.findById(projectId)
    if (!existing) {
      throw new Error('Project not found.')
    }
    if (!isDirectory(existing.path)) {
      throw new Error(`Project folder not found: ${existing.path}`)
    }

    const updated = this.repository.updateLastOpened(projectId, this.now().toISOString())
    if (!updated) {
      throw new Error('Project not found.')
    }

    return toProject(updated)
  }

  relocate(projectId: string, newFolderPath: string): Project {
    const existing = this.repository.findById(projectId)
    if (!existing) {
      throw new Error('Project not found.')
    }

    const absolute = validateFolderPathInput(newFolderPath)
    assertDirectoryExists(absolute)

    const canonical = canonicalPath(absolute)
    if (isFilesystemRoot(canonical)) {
      throw new Error(`Filesystem roots cannot be used as a project folder: ${canonical}`)
    }

    const conflict = this.repository.findByPath(canonical)
    if (conflict && conflict.id !== projectId) {
      throw new Error(`Folder is already registered as another project: ${canonical}`)
    }

    let updated: StoredProject | null
    try {
      updated = this.repository.updatePath(projectId, canonical)
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new Error(`Folder is already registered as another project: ${canonical}`)
      }
      throw error
    }
    if (!updated) {
      throw new Error('Project not found.')
    }

    return toProject(updated)
  }

  remove(projectId: string): void {
    if (!this.repository.delete(projectId)) {
      throw new Error('Project not found.')
    }
  }

  findById(projectId: string): Project | null {
    const record = this.repository.findById(projectId)
    return record ? toProject(record) : null
  }
}
