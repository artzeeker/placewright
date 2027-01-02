import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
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
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-files-test-'))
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
        name.startsWith('.roblue-save-')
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

  it('excludes Roblox vendor and build directories case-insensitively from the tree', async () => {
    for (const directory of [
      'Packages',
      'serverpackages',
      'DEVpackages',
      'Build',
      'DIST',
      'out',
      '.Rokit',
      '.GIT'
    ]) {
      mkdirSync(path.join(projectDir, directory), { recursive: true })
      writeFileSync(path.join(projectDir, directory, 'artifact.txt'), 'x')
    }

    const tree = await service.list(projectId)
    const names = tree.nodes.map((node) => node.name)
    for (const hidden of [
      'Packages',
      'serverpackages',
      'DEVpackages',
      'Build',
      'DIST',
      'out',
      '.Rokit',
      '.GIT'
    ]) {
      expect(names).not.toContain(hidden)
    }
  })

  it.skipIf(process.platform !== 'win32')(
    'rejects .GIT casing and NTFS alternate-data-stream paths on Windows',
    async () => {
      for (const invalid of [
        '.GIT/config',
        'src/.GiT/config',
        '.git::$INDEX_ALLOCATION/config',
        'src/init.luau::$INDEX_ALLOCATION',
        'src/init.luau:stream'
      ]) {
        await expect(service.read(projectId, invalid)).rejects.toThrow(
          /not available|not allowed|invalid/i
        )
        await expect(service.write(projectId, invalid, 'x')).rejects.toThrow(
          /not available|not allowed|invalid/i
        )
      }
    }
  )

  it('rejects intermediate symlink or junction directories', async () => {
    const outsideDir = path.join(tempRoot, 'outside-dir')
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret')
    const link = path.join(projectDir, 'src', 'linked')
    try {
      symlinkSync(outsideDir, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return
    }

    await expect(service.read(projectId, 'src/linked/secret.txt')).rejects.toThrow(
      /symbolic|junction/i
    )
    await expect(
      service.write(projectId, 'src/linked/secret.txt', 'changed')
    ).rejects.toThrow(/symbolic|junction/i)
    await expect(
      service.createFile(projectId, 'src/linked/new.txt', 'x')
    ).rejects.toThrow(/symbolic|junction/i)
    await expect(
      service.createDirectory(projectId, 'src/linked/newdir')
    ).rejects.toThrow(/symbolic|junction/i)
    await expect(
      service.deletePath(projectId, 'src/linked/secret.txt')
    ).rejects.toThrow(/symbolic|junction/i)

    expect(readFileSync(path.join(outsideDir, 'secret.txt'), 'utf8')).toBe('secret')
    expect(existsSync(path.join(outsideDir, 'new.txt'))).toBe(false)
  })

  it('preserves a UTF-8 BOM across read and write round-trips', async () => {
    const bomPath = path.join(projectDir, 'src', 'bom.luau')
    const bom = Buffer.from([0xef, 0xbb, 0xbf])
    const text = 'print("bom")\n'
    writeFileSync(bomPath, Buffer.concat([bom, Buffer.from(text, 'utf8')]))

    const file = await service.read(projectId, 'src/bom.luau')
    expect(file.content).toBe(`\uFEFF${text}`)
    expect(file.size).toBe(bom.length + Buffer.byteLength(text, 'utf8'))

    const saved = await service.write(projectId, 'src/bom.luau', file.content)
    expect(saved.size).toBe(file.size)
    expect(readFileSync(bomPath)).toEqual(
      Buffer.concat([bom, Buffer.from(text, 'utf8')])
    )
  })

  it('rejects stale saves when the file changed on disk after it was opened', async () => {
    const original = await service.read(projectId, 'src/init.luau')
    const saved = await service.write(projectId, 'src/init.luau', 'local version = 2\n', {
      expectedModifiedAt: original.modifiedAt
    })
    expect(saved.modifiedAt).toBeTypeOf('string')

    const filePath = path.join(projectDir, 'src', 'init.luau')
    writeFileSync(filePath, '-- external edit\n')
    const bumped = new Date(Date.now() + 5000)
    utimesSync(filePath, bumped, bumped)

    await expect(
      service.write(projectId, 'src/init.luau', 'local version = 3\n', {
        expectedModifiedAt: saved.modifiedAt
      })
    ).rejects.toThrow(/file changed on disk/i)
    expect(readFileSync(filePath, 'utf8')).toBe('-- external edit\n')
  })

  it.skipIf(process.platform === 'win32')(
    'preserves the original file mode when saving',
    async () => {
      const target = path.join(projectDir, 'src', 'mode.luau')
      writeFileSync(target, 'old\n')
      chmodSync(target, 0o600)

      await service.write(projectId, 'src/mode.luau', 'new\n')

      expect(statSync(target).mode & 0o777).toBe(0o600)
    }
  )

  it('creates, renames, and deletes files and folders inside the project safely', async () => {
    const created = await service.createFile(projectId, 'src/created.luau', 'print("new")\n')
    expect(created.path).toBe('src/created.luau')
    expect((await service.read(projectId, 'src/created.luau')).content).toBe('print("new")\n')

    await expect(service.createFile(projectId, 'src/created.luau', 'again')).rejects.toThrow(
      /already exists/i
    )
    await expect(service.createFile(projectId, '.git/new.txt', 'x')).rejects.toThrow(
      /not available/i
    )
    await expect(service.createFile(projectId, '../escape.txt', 'x')).rejects.toThrow()

    const nested = await service.createFile(projectId, 'src/nested/deep/file.luau', 'nested\n')
    expect(nested.path).toBe('src/nested/deep/file.luau')
    expect((await service.read(projectId, 'src/nested/deep/file.luau')).content).toBe('nested\n')

    const directory = await service.createDirectory(projectId, 'src/features')
    expect(directory).toMatchObject({
      name: 'features',
      path: 'src/features',
      kind: 'directory'
    })
    await expect(service.createDirectory(projectId, 'src/features')).rejects.toThrow(
      /already exists/i
    )
    await expect(service.createDirectory(projectId, 'node_modules/newdir')).rejects.toThrow(
      /not available/i
    )

    const renamed = await service.renamePath(
      projectId,
      'src/created.luau',
      'src/features/renamed.luau'
    )
    expect(renamed).toEqual({
      oldPath: 'src/created.luau',
      newPath: 'src/features/renamed.luau'
    })
    expect(existsSync(path.join(projectDir, 'src', 'created.luau'))).toBe(false)
    expect((await service.read(projectId, 'src/features/renamed.luau')).content).toBe(
      'print("new")\n'
    )
    await expect(
      service.renamePath(projectId, 'src/features/renamed.luau', '.git/evil.luau')
    ).rejects.toThrow(/not available/i)
    await expect(
      service.renamePath(projectId, 'src/features/renamed.luau', 'src/init.luau')
    ).rejects.toThrow(/already exists/i)
    await expect(
      service.renamePath(projectId, 'src/missing.luau', 'src/x.luau')
    ).rejects.toThrow(/not found/i)

    await service.deletePath(projectId, 'src/features/renamed.luau')
    expect(existsSync(path.join(projectDir, 'src', 'features', 'renamed.luau'))).toBe(false)
    await service.deletePath(projectId, 'src/nested')
    expect(existsSync(path.join(projectDir, 'src', 'nested'))).toBe(false)
    await expect(service.deletePath(projectId, 'src/missing.luau')).rejects.toThrow(/not found/i)
    await expect(service.deletePath(projectId, '.git/config')).rejects.toThrow(/not available/i)
  })

  it('searches project text files case-insensitively with line, column, and preview data', async () => {
    writeFileSync(
      path.join(projectDir, 'src', 'find-me.luau'),
      'local Needle = 1\nprint("needle", needle)\n'
    )
    mkdirSync(path.join(projectDir, 'build'), { recursive: true })
    writeFileSync(path.join(projectDir, 'build', 'needle.txt'), 'needle\n')
    writeFileSync(path.join(projectDir, 'src', 'binary.luau'), Buffer.from([0x00, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65]))
    writeFileSync(
      path.join(projectDir, 'src', 'tiny-big.luau'),
      `needle\n${'a'.repeat(2 * 1024 * 1024)}`
    )

    const outsideFile = path.join(tempRoot, 'outside-search.txt')
    writeFileSync(outsideFile, 'needle\n')
    try {
      symlinkSync(outsideFile, path.join(projectDir, 'src', 'linked-search.luau'))
    } catch {
      // Symlinks may be unavailable on this host; the search still must not follow them.
    }

    const insensitive = await service.search(projectId, 'NEEDLE')
    expect(insensitive.query).toBe('NEEDLE')
    expect(insensitive.truncated).toBe(false)
    expect(insensitive.matches).toEqual([
      {
        path: 'src/find-me.luau',
        line: 1,
        column: 7,
        preview: 'local Needle = 1'
      },
      {
        path: 'src/find-me.luau',
        line: 2,
        column: 8,
        preview: 'print("needle", needle)'
      },
      {
        path: 'src/find-me.luau',
        line: 2,
        column: 17,
        preview: 'print("needle", needle)'
      }
    ])

    const sensitive = await service.search(projectId, 'Needle', {
      caseSensitive: true
    })
    expect(sensitive.matches).toEqual([
      {
        path: 'src/find-me.luau',
        line: 1,
        column: 7,
        preview: 'local Needle = 1'
      }
    ])
  })

  it('respects search limits, truncates previews, and finds Unicode text', async () => {
    writeFileSync(
      path.join(projectDir, 'src', 'many.luau'),
      'alpha alpha alpha\nalpha\n'
    )
    const limited = await service.search(projectId, 'alpha', { maxResults: 2 })
    expect(limited.matches).toHaveLength(2)
    expect(limited.matches.map((match) => [match.line, match.column])).toEqual([
      [1, 1],
      [1, 7]
    ])
    expect(limited.truncated).toBe(true)

    const exact = await service.search(projectId, 'alpha', { maxResults: 4 })
    expect(exact.matches).toHaveLength(4)
    expect(exact.truncated).toBe(false)

    writeFileSync(
      path.join(projectDir, 'src', 'long-preview.luau'),
      `   ${'z'.repeat(240)}needle\n`
    )
    const longPreview = await service.search(projectId, 'needle')
    expect(longPreview.matches).toHaveLength(1)
    expect(longPreview.matches[0].path).toBe('src/long-preview.luau')
    expect(longPreview.matches[0].preview.length).toBe(200)
    expect(longPreview.matches[0].preview.startsWith('z')).toBe(true)

    const unicode = await service.search(projectId, 'สวัสดี')
    expect(unicode.matches).toEqual([
      {
        path: 'src/init.luau',
        line: 1,
        column: 19,
        preview: 'local greeting = "สวัสดี"'
      }
    ])
  })

  it('supports wholeWord, regex, zero-length safety, and include/exclude globs', async () => {
    writeFileSync(
      path.join(projectDir, 'src', 'words.luau'),
      'local cat = 1\nlocal category = 2\nlocal num = 42\n'
    )
    writeFileSync(path.join(projectDir, 'src', 'bundle.min.js'), 'cat 42\n')

    const whole = await service.search(projectId, 'cat', { wholeWord: true })
    expect(whole.matches.map((m) => `${m.path}:${m.line}`)).toEqual([
      'src/bundle.min.js:1',
      'src/words.luau:1'
    ])

    const filtered = await service.search(projectId, 'cat', {
      wholeWord: true,
      include: '*.luau, src/**',
      exclude: '*.min.js'
    })
    expect(filtered.matches.map((m) => m.path)).toEqual(['src/words.luau'])

    const regexHits = await service.search(projectId, '\\b\\d{2}\\b', {
      regex: true,
      exclude: '*.min.js'
    })
    expect(regexHits.matches.map((m) => `${m.path}:${m.line}`)).toEqual(['src/words.luau:3'])

    const zeroLen = await service.search(projectId, '^', { regex: true, include: 'words.luau' })
    expect(zeroLen.matches.length).toBeGreaterThanOrEqual(3)

    await expect(service.search(projectId, '[unclosed', { regex: true })).rejects.toThrow(
      /invalid regular expression/i
    )
  })

  it('rejects empty search queries and unknown projects', async () => {
    await expect(service.search(projectId, '')).rejects.toThrow(/empty/i)
    await expect(service.search(projectId, '   ')).rejects.toThrow(/empty/i)
    await expect(service.search('missing-project', 'print')).rejects.toThrow(
      /project not found/i
    )
  })
})
