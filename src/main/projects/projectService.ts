import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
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

function canonicalPath(folderPath: string): string {
  try {
    return realpathSync.native(folderPath)
  } catch {
    return folderPath
  }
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

export class ProjectService {
  constructor(
    private readonly repository: ProjectRepository,
    private readonly now: () => Date = () => new Date()
  ) {}

  list(): Project[] {
    return this.repository.list().map(toProject)
  }

  register(folderPath: string): Project {
    const raw = folderPath.trim()
    if (!raw) {
      throw new Error('Folder path is required.')
    }
    if (raw.length > 4096 || raw.includes('\0')) {
      throw new Error('Folder path is not valid.')
    }

    const absolute = path.resolve(raw)

    if (!isDirectory(absolute)) {
      if (existsSync(absolute)) {
        throw new Error(`Path is not a folder: ${absolute}`)
      }
      throw new Error(`Folder not found: ${absolute}`)
    }

    const canonical = canonicalPath(absolute)
    const timestamp = this.now().toISOString()

    const existing = this.repository.findByPath(canonical)
    if (existing) {
      const opened = this.repository.updateLastOpened(existing.id, timestamp) ?? existing
      return toProject(opened)
    }

    const name = path.basename(canonical) || canonical
    const record = this.repository.insert({
      id: randomUUID(),
      name,
      path: canonical,
      createdAt: timestamp
    })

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
