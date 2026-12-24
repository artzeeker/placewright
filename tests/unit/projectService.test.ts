import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { ProjectService } from '../../src/main/projects/projectService'

describe('ProjectService', () => {
  let tempRoot: string
  let database: AppDatabase
  let service: ProjectService

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-projects-test-'))
    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    service = new ProjectService(new ProjectRepository(database.connection))
  })

  afterEach(() => {
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('registers a local folder as a project and detects Git', () => {
    const projectDir = path.join(tempRoot, 'My Game')
    mkdirSync(path.join(projectDir, '.git'), { recursive: true })

    const project = service.register(projectDir)

    expect(project.name).toBe('My Game')
    expect(project.path).toBe(realpathSync.native(projectDir))
    expect(project.exists).toBe(true)
    expect(project.isGitRepo).toBe(true)
    expect(project.lastOpenedAt).toBeNull()
    expect(service.list()).toHaveLength(1)
  })

  it('reports a folder without .git as not a Git repository', () => {
    const projectDir = path.join(tempRoot, 'plain-folder')
    mkdirSync(projectDir)
    const project = service.register(projectDir)
    expect(project.isGitRepo).toBe(false)
  })

  it('treats registering the same folder as idempotent', () => {
    const projectDir = path.join(tempRoot, 'duplicate')
    mkdirSync(projectDir)

    const first = service.register(projectDir)
    const second = service.register(path.join(projectDir, '.'))

    expect(second.id).toBe(first.id)
    expect(service.list()).toHaveLength(1)
  })

  it('rejects missing paths, files, and empty input', () => {
    const filePath = path.join(tempRoot, 'not-a-folder.txt')
    writeFileSync(filePath, 'hello')

    expect(() => service.register('')).toThrow(/required/i)
    expect(() => service.register(path.join(tempRoot, 'missing'))).toThrow(/not found/i)
    expect(() => service.register(filePath)).toThrow(/not a folder/i)
  })

  it('updates last-opened time and orders projects by recent use', () => {
    const firstDir = path.join(tempRoot, 'first')
    const secondDir = path.join(tempRoot, 'second')
    mkdirSync(firstDir)
    mkdirSync(secondDir)

    const first = service.register(firstDir)
    const second = service.register(secondDir)

    const openedFirst = service.open(first.id)
    expect(openedFirst.lastOpenedAt).not.toBeNull()
    expect(service.list().map((project) => project.id)).toEqual([first.id, second.id])

    service.open(second.id)
    expect(service.list().map((project) => project.id)).toEqual([second.id, first.id])
    expect(() => service.open('missing-id')).toThrow(/not found/i)
  })

  it('persists projects across service instances using the same database', () => {
    const projectDir = path.join(tempRoot, 'persisted')
    mkdirSync(projectDir)
    const registered = service.register(projectDir)

    const secondService = new ProjectService(new ProjectRepository(database.connection))
    expect(secondService.list().map((project) => project.id)).toEqual([registered.id])
  })

  it('marks a missing project folder and refuses to open it', () => {
    const projectDir = path.join(tempRoot, 'will-move')
    mkdirSync(projectDir)
    const registered = service.register(projectDir)
    rmSync(projectDir, { recursive: true, force: true })

    const listed = service.list()
    expect(listed[0].exists).toBe(false)
    expect(listed[0].isGitRepo).toBe(false)
    expect(() => service.open(registered.id)).toThrow(/folder not found/i)
  })

  it('removes a project from the workspace without deleting files', () => {
    const projectDir = path.join(tempRoot, 'keep-files')
    mkdirSync(path.join(projectDir, '.git'), { recursive: true })
    writeFileSync(path.join(projectDir, 'keep.txt'), 'keep me')

    const project = service.register(projectDir)
    service.remove(project.id)

    expect(service.list()).toHaveLength(0)
    expect(() => service.remove(project.id)).toThrow(/not found/i)
    expect(realpathSync.native(path.join(projectDir, 'keep.txt'))).toContain('keep.txt')
  })
})
