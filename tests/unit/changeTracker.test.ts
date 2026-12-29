import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ChangeTracker,
  assertSafeTargetPath,
  resolveInside
} from '../../src/main/changes/changeTracker'

function writeFile(root: string, relativePath: string, content: string): void {
  const fullPath = path.join(root, ...relativePath.split('/'))
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content)
}

function listFiles(root: string): string[] {
  const result: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(full)
      } else {
        result.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
  }
  visit(root)
  return result.sort()
}

function removeLink(linkPath: string): void {
  try {
    rmSync(linkPath, { force: true })
  } catch {
    try {
      rmdirSync(linkPath)
    } catch {
      // Best-effort cleanup for test links.
    }
  }
}

describe('ChangeTracker', () => {
  let tempRoot: string
  let projectDir: string
  let snapshotRoot: string
  let tracker: ChangeTracker
  const cleanupLinks: string[] = []

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-change-test-'))
    projectDir = path.join(tempRoot, 'project')
    snapshotRoot = path.join(tempRoot, 'change-snapshots')
    mkdirSync(projectDir, { recursive: true })
    tracker = new ChangeTracker(snapshotRoot)
  })

  afterEach(() => {
    for (const link of cleanupLinks.splice(0)) {
      removeLink(link)
    }
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('allows root filenames beginning with two dots while rejecting path traversal', async () => {
    expect(resolveInside(projectDir, '..notes.luau')).toBe(
      path.join(projectDir, '..notes.luau')
    )
    expect(() => resolveInside(projectDir, '../escape.luau')).toThrow(/outside/i)
    expect(() => resolveInside(projectDir, '..')).toThrow(/outside/i)
    expect(() => resolveInside(projectDir, 'src/../../escape.luau')).toThrow(/outside/i)

    writeFile(projectDir, '..notes.luau', 'local a = 1\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-dots')
    expect([...baseline.files.keys()]).toEqual(['..notes.luau'])

    writeFile(projectDir, '..notes.luau', 'local a = 2\n')
    const changes = await tracker.finalizeTurn(baseline)
    expect(changes?.files.map((file) => [file.path, file.status])).toEqual([
      ['..notes.luau', 'modified']
    ])

    await tracker.revertFiles(baseline.snapshotDir, projectDir, changes?.files ?? [])
    expect(readFileSync(path.join(projectDir, '..notes.luau'), 'utf8')).toBe('local a = 1\n')
  })

  it('excludes Roblox and dependency outputs case-insensitively', async () => {
    const excluded = [
      '.git/config',
      'node_modules/pkg/index.js',
      'Packages/Shared.luau',
      'ServerPackages/Server.luau',
      'DevPackages/Dev.luau',
      'Build/output.luau',
      '.rokit/tool.exe',
      'sourcemap.json',
      'game.rbxl',
      'place.RBXLX',
      'game.rbxl.lock',
      'place.rbxlx.lock'
    ]
    for (const relativePath of excluded) {
      writeFile(projectDir, relativePath, 'excluded\n')
    }
    writeFile(projectDir, 'src/main.luau', 'local main = true\n')
    writeFile(projectDir, 'src/build.luau', 'local build = true\n')
    writeFile(projectDir, 'README.md', '# Project\n')

    const baseline = await tracker.captureBaseline(projectDir, 'turn-excluded')
    expect([...baseline.files.keys()].sort()).toEqual([
      'README.md',
      'src/build.luau',
      'src/main.luau'
    ])

    writeFile(projectDir, 'sourcemap.json', '{"changed":true}')
    writeFile(projectDir, 'game.rbxl', 'changed binary')
    writeFile(projectDir, 'Packages/Shared.luau', 'changed excluded')
    const unchanged = await tracker.finalizeTurn(baseline)
    expect(unchanged).toBeNull()
    expect(existsSync(baseline.snapshotDir)).toBe(false)
  })

  it('prunes unchanged baseline snapshots and removes empty snapshot folders', async () => {
    writeFile(projectDir, 'unchanged.luau', 'unchanged\n')
    writeFile(projectDir, 'modified.luau', 'before\n')
    writeFile(projectDir, 'deleted.luau', 'deleted\n')
    writeFile(projectDir, 'untouched/only.luau', 'untouched\n')
    writeFile(projectDir, 'shared/unchanged.luau', 'unchanged\n')
    writeFile(projectDir, 'shared/modified.luau', 'before\n')

    const baseline = await tracker.captureBaseline(projectDir, 'turn-prune')
    writeFile(projectDir, 'modified.luau', 'after\n')
    writeFile(projectDir, 'shared/modified.luau', 'after\n')
    writeFile(projectDir, 'added.luau', 'added\n')
    unlinkSync(path.join(projectDir, 'deleted.luau'))

    const changes = await tracker.finalizeTurn(baseline)
    expect(changes?.files.map((file) => file.path).sort()).toEqual([
      'added.luau',
      'deleted.luau',
      'modified.luau',
      'shared/modified.luau'
    ])

    const beforeDir = path.join(baseline.snapshotDir, 'before')
    expect(listFiles(beforeDir)).toEqual([
      'deleted.luau',
      'modified.luau',
      'shared/modified.luau'
    ])
    expect(existsSync(path.join(beforeDir, 'untouched'))).toBe(false)
    expect(existsSync(path.join(beforeDir, 'shared'))).toBe(true)
  })

  it('removes the snapshot directory when a turn makes no file changes', async () => {
    writeFile(projectDir, 'main.luau', 'local x = 1\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-no-changes')
    expect(existsSync(baseline.snapshotDir)).toBe(true)
    expect(await tracker.finalizeTurn(baseline)).toBeNull()
    expect(existsSync(baseline.snapshotDir)).toBe(false)
  })

  it('removes added files and cleans up empty parent folders on revert', async () => {
    writeFile(projectDir, 'existing/keep.luau', 'keep\n')
    writeFile(projectDir, 'src/main.luau', 'local main = 1\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-cleanup')
    writeFile(projectDir, 'nested/deep/new.luau', 'new\n')
    writeFile(projectDir, 'existing/new.luau', 'new\n')

    const changes = await tracker.finalizeTurn(baseline)
    expect(changes?.files.map((file) => [file.path, file.status])).toEqual([
      ['existing/new.luau', 'added'],
      ['nested/deep/new.luau', 'added']
    ])

    await tracker.revertFiles(baseline.snapshotDir, projectDir, changes?.files ?? [])

    expect(existsSync(path.join(projectDir, 'nested'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'existing', 'new.luau'))).toBe(false)
    expect(existsSync(path.join(projectDir, 'existing', 'keep.luau'))).toBe(true)
  })

  it('reverts a case-only rename without deleting the restored file', async () => {
    writeFile(projectDir, 'Same.luau', 'same content\n')
    writeFile(projectDir, 'Edit.luau', 'before content\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-case')

    unlinkSync(path.join(projectDir, 'Same.luau'))
    writeFile(projectDir, 'same.luau', 'same content\n')
    unlinkSync(path.join(projectDir, 'Edit.luau'))
    writeFile(projectDir, 'edit.luau', 'after content\n')

    const changes = await tracker.finalizeTurn(baseline)
    const entries = changes?.files ?? []
    expect(entries.find((file) => file.path === 'Same.luau')?.status).toBe('deleted')
    expect(entries.find((file) => file.path === 'same.luau')?.status).toBe('added')
    expect(entries.find((file) => file.path === 'Edit.luau')?.status).toBe('deleted')
    expect(entries.find((file) => file.path === 'edit.luau')?.status).toBe('added')

    await tracker.revertFiles(baseline.snapshotDir, projectDir, entries)

    const names = readdirSync(projectDir)
    expect(names).toContain('Same.luau')
    expect(names).toContain('Edit.luau')
    expect(names).not.toContain('same.luau')
    expect(names).not.toContain('edit.luau')
    expect(readFileSync(path.join(projectDir, 'Same.luau'), 'utf8')).toBe('same content\n')
    expect(readFileSync(path.join(projectDir, 'Edit.luau'), 'utf8')).toBe('before content\n')
  })

  it('refuses to revert through a symlink or junction ancestor', async () => {
    const outsideDir = path.join(tempRoot, 'outside')
    writeFile(projectDir, 'src/init.luau', 'original\n')
    writeFile(outsideDir, 'init.luau', 'after\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-link')
    writeFile(projectDir, 'src/init.luau', 'after\n')
    const changes = await tracker.finalizeTurn(baseline)
    expect(changes?.files[0].path).toBe('src/init.luau')

    const srcPath = path.join(projectDir, 'src')
    rmSync(srcPath, { recursive: true, force: true })
    symlinkSync(outsideDir, srcPath, process.platform === 'win32' ? 'junction' : 'dir')
    cleanupLinks.push(srcPath)

    await expect(
      tracker.revertFiles(baseline.snapshotDir, projectDir, changes?.files ?? [])
    ).rejects.toThrow(/symbolic link|junction|outside/i)
    expect(readFileSync(path.join(outsideDir, 'init.luau'), 'utf8')).toBe('after\n')
  })

  it('rejects NTFS stream separators on Windows', async () => {
    if (process.platform !== 'win32') {
      return
    }
    await expect(assertSafeTargetPath(projectDir, 'file.luau:secret')).rejects.toThrow(
      /unsafe on Windows/i
    )
  })

  it('refuses to restore when the baseline snapshot hash was tampered with', async () => {
    writeFile(projectDir, 'file.luau', 'original\n')
    const baseline = await tracker.captureBaseline(projectDir, 'turn-tamper')
    writeFile(projectDir, 'file.luau', 'changed\n')
    const changes = await tracker.finalizeTurn(baseline)
    const entries = changes?.files ?? []
    expect(entries[0]?.path).toBe('file.luau')

    writeFile(path.join(baseline.snapshotDir, 'before'), 'file.luau', 'tampered\n')
    await expect(
      tracker.revertFiles(baseline.snapshotDir, projectDir, entries)
    ).rejects.toThrow(/baseline snapshot does not match/i)
    expect(readFileSync(path.join(projectDir, 'file.luau'), 'utf8')).toBe('changed\n')
  })

  it('truncates long diffs at a newline boundary so hunk headers stay intact', async () => {
    const before = Array.from(
      { length: 900 },
      (_, index) => `local value_${index} = "some longer text value 0"`
    ).join('\n')
    const after = Array.from(
      { length: 900 },
      (_, index) => `local value_${index} = "some longer text value 1"`
    ).join('\n')
    writeFile(projectDir, 'big.luau', `${before}\n`)
    const baseline = await tracker.captureBaseline(projectDir, 'turn-truncate')
    writeFile(projectDir, 'big.luau', `${after}\n`)

    const changes = await tracker.finalizeTurn(baseline)
    const diff = changes?.files[0]?.diff ?? ''
    const markerIndex = diff.indexOf('\n… diff truncated')
    expect(markerIndex).toBeGreaterThan(0)
    const body = diff.slice(0, markerIndex)
    expect(body.length).toBeLessThanOrEqual(60_000)
    const lines = body.split('\n')
    for (const line of lines) {
      if (line.startsWith('@@')) {
        expect(line).toMatch(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/)
      }
    }
    const lastLine = lines[lines.length - 1] ?? ''
    expect(lastLine.length).toBeGreaterThan(0)
  })

  it('cleans up orphaned snapshot directories while keeping active and stray entries', async () => {
    const activeDir = tracker.resolveSnapshotDir('active-turn')
    const orphanDir = tracker.resolveSnapshotDir('orphan-turn')
    writeFile(activeDir, 'before/file.luau', 'active\n')
    writeFile(orphanDir, 'before/file.luau', 'orphan\n')
    writeFile(snapshotRoot, 'notes.txt', 'keep\n')

    const removed = await tracker.cleanupOrphanSnapshots(new Set(['active-turn']))

    expect(removed).toBe(1)
    expect(existsSync(activeDir)).toBe(true)
    expect(existsSync(orphanDir)).toBe(false)
    expect(existsSync(path.join(snapshotRoot, 'notes.txt'))).toBe(true)
    expect(() => tracker.resolveSnapshotDir('../escape')).toThrow(/turn id/i)
  })

  it('saves and reads QA screenshots safely and preserves them when pruning before/', async () => {
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01
    ])
    const dataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`

    const turnDir = tracker.resolveSnapshotDir('qa-turn-1')
    writeFile(turnDir, 'before/file.luau', 'orig\n')
    const saved = await tracker.saveQaImage('qa-turn-1', 'qa-after', dataUrl)
    expect(existsSync(saved)).toBe(true)

    const loaded = await tracker.readQaImageDataUrl(saved)
    expect(loaded.startsWith('data:image/png;base64,')).toBe(true)

    await expect(
      tracker.readQaImageDataUrl(path.join(tempRoot, 'outside.png'))
    ).rejects.toThrow(/outside/i)
    await expect(
      tracker.readQaImageDataUrl(path.join(turnDir, 'not-qa.png'))
    ).rejects.toThrow(/not a QA screenshot/i)

    await tracker.removeBeforeBaseline(turnDir)
    expect(existsSync(path.join(turnDir, 'before'))).toBe(false)
    expect(existsSync(saved)).toBe(true)

    await tracker.removeSnapshotDir(turnDir)
    expect(existsSync(saved)).toBe(false)
  })
})
