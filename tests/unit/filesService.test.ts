import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../../src/main/database/database'
import { ProjectRepository } from '../../src/main/database/projectRepository'
import { FilesService } from '../../src/main/files/filesService'
import { ProjectService } from '../../src/main/projects/projectService'

describe('FilesService', () => {
  let tempRoot: string
  let projectDir: string
  let database: AppDatabase
  let projectService: ProjectService
  let service: FilesService
  let projectId: string

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-files-test-'))
    projectDir = path.join(tempRoot, 'Neon Runners')
    mkdirSync(path.join(projectDir, 'src', 'shared'), { recursive: true })
    mkdirSync(path.join(projectDir, 'src', 'server'), { recursive: true })
    mkdirSync(path.join(projectDir, 'empty-dir'), { recursive: true })
    mkdirSync(path.join(projectDir, '.git'), { recursive: true })
    mkdirSync(path.join(projectDir, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(path.join(projectDir, '.git', 'config'), '[core]\n')
    writeFileSync(path.join(projectDir, 'node_modules', 'pkg', 'index.js'), '')
    writeFileSync(path.join(projectDir, 'default.project.json'), '{"name":"Neon Runners"}\n')
    writeFileSync(path.join(projectDir, 'src', 'init.luau'), 'local greeting = "สวัสดี"\nprint(greeting)\n')
    writeFileSync(path.join(projectDir, 'src', 'shared', 'util.luau'), 'return {}\n')
    writeFileSync(path.join(projectDir, 'src', 'server', 'main.server.luau'), 'print("server")\n')
    writeFileSync(path.join(projectDir, 'src', '.hidden'), 'hidden file\n')

    database = new AppDatabase(path.join(tempRoot, 'app.db'))
    projectService = new ProjectService(new ProjectRepository(database.connection))
    projectId = projectService.register(projectDir).id
    service = new FilesService(projectService)
  })

  afterEach(() => {
    try {
      database.close()
    } catch {
      // Already closed.
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('lists project files directories-first with exclusions and hidden files', async () => {
    const tree = await service.list(projectId)

    expect(tree.projectId).toBe(projectId)
    expect(tree.projectName).toBe('Neon Runners')
    expect(tree.truncated).toBe(false)
    expect(tree.nodes.map((node) => [node.name, node.kind])).toEqual([
      ['empty-dir', 'directory'],
      ['src', 'directory'],
      ['default.project.json', 'file']
    ])

    const src = tree.nodes.find((node) => node.name === 'src')
    expect(src?.children?.map((node) => [node.path, node.kind])).toEqual([
      ['src/server', 'directory'],
      ['src/shared', 'directory'],
      ['src/.hidden', 'file'],
      ['src/init.luau', 'file']
    ])
    expect(
      JSON.stringify(tree).includes('node_modules') ||
        JSON.stringify(tree).includes('.git/')
    ).toBe(false)
  })

  it('reads UTF-8 files including Unicode content and normalized paths', async () => {
    const file = await service.read(projectId, 'src\\init.luau')

    expect(file.path).toBe('src/init.luau')
    expect(file.content).toBe('local greeting = "สวัสดี"\nprint(greeting)\n')
    expect(file.size).toBe(Buffer.byteLength(file.content, 'utf8'))
    expect(Number.isNaN(Date.parse(file.modifiedAt))).toBe(false)
  })

  it('writes atomically, preserves empty files, and leaves no temp files', async () => {
    const content = 'local value = 42\nprint("บันทึกแล้ว", value)\n'
    const saved = await service.write(projectId, 'src/init.luau', content)

    expect(saved.path).toBe('src/init.luau')
    expect(saved.size).toBe(Buffer.byteLength(content, 'utf8'))
    expect((await service.read(projectId, 'src/init.luau')).content).toBe(content)
    expect(
      readdirSync(path.join(projectDir, 'src')).filter((name) =>
        name.startsWith('.placewright-save-')
      )
    ).toEqual([])

    const empty = await service.write(projectId, 'src/shared/util.luau', '')
    expect(empty.size).toBe(0)
    expect((await service.read(projectId, 'src/shared/util.luau')).content).toBe('')
  })

  it('refuses traversal, absolute paths, excluded directories, and unknown files', async () => {
    writeFileSync(path.join(tempRoot, 'outside.txt'), 'outside\n')

    for (const invalid of [
      '../outside.txt',
      'src/../../outside.txt',
      '/outside.txt',
      'src//init.luau',
      './src/init.luau',
      'src/../default.project.json',
      '.git/config',
      'node_modules/pkg/index.js',
      'src',
      'src/missing.luau'
    ]) {
      await expect(service.read(projectId, invalid)).rejects.toThrow()
    }

    await expect(
      service.write(projectId, '../outside.txt', 'overwritten')
    ).rejects.toThrow()
    await expect(
      service.write(projectId, 'src/new-file.luau', 'new')
    ).rejects.toThrow(/not found/i)
    await expect(
      service.write(projectId, 'src', 'directory')
    ).rejects.toThrow(/regular file/i)
  })

  it('rejects binary, invalid UTF-8, large, and non-text writes', async () => {
    writeFileSync(path.join(projectDir, 'src', 'binary.dat'), Buffer.from([1, 0, 2, 0]))
    writeFileSync(
      path.join(projectDir, 'src', 'invalid-utf8.txt'),
      Buffer.from([0xff, 0xfe, 0xfd])
    )
    writeFileSync(
      path.join(projectDir, 'src', 'large.txt'),
      'x'.repeat(2 * 1024 * 1024 + 1)
    )

    await expect(service.read(projectId, 'src/binary.dat')).rejects.toThrow(/binary/i)
    await expect(service.read(projectId, 'src/invalid-utf8.txt')).rejects.toThrow(
      /UTF-8/i
    )
    await expect(service.read(projectId, 'src/large.txt')).rejects.toThrow(/too large/i)

    await expect(
      service.write(projectId, 'src/init.luau', 'x'.repeat(2 * 1024 * 1024 + 1))
    ).rejects.toThrow(/too large/i)
    await expect(
      service.write(projectId, 'src/init.luau', 'bad\0content')
    ).rejects.toThrow(/invalid characters/i)
    expect((await service.read(projectId, 'src/init.luau')).content).toContain('สวัสดี')
  })

  it('rejects symlink targets', async () => {
    const outside = path.join(tempRoot, 'outside.txt')
    writeFileSync(outside, 'outside\n')
    const link = path.join(projectDir, 'src', 'link.txt')
    try {
      symlinkSync(outside, link, 'file')
    } catch {
      return
    }

    await expect(service.read(projectId, 'src/link.txt')).rejects.toThrow(/symbolic/i)
    await expect(service.write(projectId, 'src/link.txt', 'changed')).rejects.toThrow(
      /symbolic/i
    )
    expect(existsSync(outside)).toBe(true)
  })

  it('reports missing projects and folders clearly', async () => {
    await expect(service.list('missing-project')).rejects.toThrow(/project not found/i)
    await expect(service.read('missing-project', 'a.txt')).rejects.toThrow(/project not found/i)

    rmSync(projectDir, { recursive: true, force: true })
    await expect(service.list(projectId)).rejects.toThrow(/project folder not found/i)
  })
})
