import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import type { ChangeFileEntry, ChangeFileStatus } from '@shared/contracts'
import type { Logger } from '../logging/logger'

const EXCLUDED_NAMES = new Set(['.git', 'node_modules'])
const MAX_SNAPSHOT_FILES = 20_000
const MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024
const MAX_DIFF_TEXT_BYTES = 1024 * 1024
const MAX_DIFF_CHARS = 60_000

export interface BaselineSnapshot {
  turnId: string
  projectPath: string
  snapshotDir: string
  files: Map<string, string>
}

export interface FinalizedTurnChanges {
  files: ChangeFileEntry[]
}

type FileState =
  | { kind: 'missing' }
  | { kind: 'file'; hash: string }
  | { kind: 'other' }

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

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

function resolveInside(root: string, relativePath: string): string {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(resolvedRoot, ...relativePath.split('/'))
  const relative = path.relative(resolvedRoot, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Path is outside the expected folder: ${relativePath}`)
  }
  return resolved
}

async function walkProjectFiles(
  root: string,
  onFile: (relativePath: string, fullPath: string) => Promise<void>
): Promise<void> {
  const resolvedRoot = path.resolve(root)

  async function visit(directory: string): Promise<void> {
    let entries: Dirent[]
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      throw new Error(`Could not read folder "${directory}": ${errorMessage(error)}`)
    }

    entries.sort((left, right) => left.name.localeCompare(right.name))

    for (const entry of entries) {
      if (EXCLUDED_NAMES.has(entry.name)) {
        continue
      }
      if (entry.isSymbolicLink()) {
        continue
      }

      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(fullPath)
        continue
      }
      if (!entry.isFile()) {
        continue
      }

      const relativePath = path.relative(resolvedRoot, fullPath).split(path.sep).join('/')
      await onFile(relativePath, fullPath)
    }
  }

  await visit(resolvedRoot)
}

async function readFileState(filePath: string): Promise<FileState> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile() || info.isSymbolicLink()) {
      return { kind: 'other' }
    }
    const buffer = await readFile(filePath)
    return { kind: 'file', hash: sha256(buffer) }
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return { kind: 'missing' }
    }
    throw error
  }
}

function decodeText(buffer: Buffer | null): string | null {
  if (!buffer) {
    return ''
  }
  if (buffer.length > MAX_DIFF_TEXT_BYTES || buffer.includes(0)) {
    return null
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return null
  }
}

function countDiffLines(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) {
      continue
    }
    if (line.startsWith('+')) {
      additions += 1
    } else if (line.startsWith('-')) {
      deletions += 1
    }
  }
  return { additions, deletions }
}

export class ChangeTracker {
  constructor(
    private readonly snapshotRoot: string,
    private readonly logger?: Logger
  ) {}

  async captureBaseline(projectPath: string, turnId: string): Promise<BaselineSnapshot> {
    if (!/^[a-zA-Z0-9_-]+$/.test(turnId)) {
      throw new Error('Invalid change tracking turn id.')
    }

    const root = path.resolve(projectPath)
    const snapshotDir = path.join(path.resolve(this.snapshotRoot), turnId)
    const beforeDir = path.join(snapshotDir, 'before')
    await mkdir(beforeDir, { recursive: true })

    const files = new Map<string, string>()
    let fileCount = 0
    let totalBytes = 0

    try {
      await walkProjectFiles(root, async (relativePath, fullPath) => {
        fileCount += 1
        if (fileCount > MAX_SNAPSHOT_FILES) {
          throw new Error(
            `Project is too large for change tracking (more than ${MAX_SNAPSHOT_FILES} files).`
          )
        }

        let buffer: Buffer
        try {
          buffer = await readFile(fullPath)
        } catch (error) {
          throw new Error(`Could not snapshot "${relativePath}": ${errorMessage(error)}`)
        }

        totalBytes += buffer.length
        if (totalBytes > MAX_SNAPSHOT_BYTES) {
          throw new Error(
            `Project is too large for change tracking (over ${Math.round(MAX_SNAPSHOT_BYTES / (1024 * 1024))} MB).`
          )
        }

        files.set(relativePath, sha256(buffer))
        const destination = resolveInside(beforeDir, relativePath)
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, buffer)
      })
    } catch (error) {
      await rm(snapshotDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }

    return { turnId, projectPath: root, snapshotDir, files }
  }

  async finalizeTurn(baseline: BaselineSnapshot): Promise<FinalizedTurnChanges | null> {
    const root = baseline.projectPath
    const currentFiles = new Map<string, string>()
    let fileCount = 0
    let totalBytes = 0

    await walkProjectFiles(root, async (relativePath, fullPath) => {
      fileCount += 1
      if (fileCount > MAX_SNAPSHOT_FILES) {
        throw new Error(
          `Project is too large for change tracking (more than ${MAX_SNAPSHOT_FILES} files).`
        )
      }
      let buffer: Buffer
      try {
        buffer = await readFile(fullPath)
      } catch (error) {
        throw new Error(`Could not read "${relativePath}" after the turn: ${errorMessage(error)}`)
      }
      totalBytes += buffer.length
      if (totalBytes > MAX_SNAPSHOT_BYTES) {
        throw new Error(
          `Project is too large for change tracking (over ${Math.round(MAX_SNAPSHOT_BYTES / (1024 * 1024))} MB).`
        )
      }
      currentFiles.set(relativePath, sha256(buffer))
    })

    const changedPaths = new Set<string>()
    for (const [relativePath, beforeHash] of baseline.files) {
      if (currentFiles.get(relativePath) !== beforeHash) {
        changedPaths.add(relativePath)
      }
    }
    for (const relativePath of currentFiles.keys()) {
      if (!baseline.files.has(relativePath)) {
        changedPaths.add(relativePath)
      }
    }

    if (changedPaths.size === 0) {
      return null
    }

    const beforeDir = path.join(baseline.snapshotDir, 'before')
    const files: ChangeFileEntry[] = []

    for (const relativePath of [...changedPaths].sort((left, right) => left.localeCompare(right))) {
      const beforeHash = baseline.files.get(relativePath) ?? null
      const afterHash = currentFiles.get(relativePath) ?? null
      const status: ChangeFileStatus =
        beforeHash === null ? 'added' : afterHash === null ? 'deleted' : 'modified'

      let beforeBuffer: Buffer | null = null
      if (beforeHash !== null) {
        try {
          beforeBuffer = await readFile(resolveInside(beforeDir, relativePath))
        } catch (error) {
          throw new Error(
            `Baseline snapshot for "${relativePath}" is missing: ${errorMessage(error)}`
          )
        }
      }

      let afterBuffer: Buffer | null = null
      if (afterHash !== null) {
        try {
          afterBuffer = await readFile(resolveInside(root, relativePath))
        } catch (error) {
          throw new Error(`Could not read "${relativePath}" for diff: ${errorMessage(error)}`)
        }
      }

      const beforeText = decodeText(beforeBuffer)
      const afterText = decodeText(afterBuffer)
      const binary = beforeText === null || afterText === null
      let diff: string
      let additions = 0
      let deletions = 0

      if (binary) {
        diff =
          status === 'added'
            ? 'Binary or large file added — preview unavailable.'
            : status === 'deleted'
              ? 'Binary or large file deleted — preview unavailable.'
              : 'Binary or large file changed — preview unavailable.'
      } else {
        let patch = createTwoFilesPatch(
          status === 'added' ? '/dev/null' : `a/${relativePath}`,
          status === 'deleted' ? '/dev/null' : `b/${relativePath}`,
          beforeText ?? '',
          afterText ?? '',
          '',
          '',
          { context: 3 }
        )
        patch = patch.replace(/^=+\r?\n/, '')
        const counts = countDiffLines(patch)
        additions = counts.additions
        deletions = counts.deletions
        diff =
          patch.length > MAX_DIFF_CHARS
            ? `${patch.slice(0, MAX_DIFF_CHARS)}\n… diff truncated (${patch.length - MAX_DIFF_CHARS} characters omitted)`
            : patch
      }

      files.push({
        path: relativePath,
        status,
        decision: 'pending',
        diff,
        additions,
        deletions,
        binary,
        beforeHash,
        afterHash
      })
    }

    return { files }
  }

  async revertFiles(
    snapshotDir: string,
    projectPath: string,
    files: ChangeFileEntry[]
  ): Promise<void> {
    const safeSnapshotDir = this.assertSnapshotDir(snapshotDir)
    const beforeDir = path.join(safeSnapshotDir, 'before')
    const root = path.resolve(projectPath)

    interface RevertPlan {
      entry: ChangeFileEntry
      action: 'remove' | 'restore' | 'none'
      targetPath: string
      baselinePath: string | null
    }

    const plans: RevertPlan[] = []

    for (const entry of files) {
      const targetPath = resolveInside(root, entry.path)
      const current = await readFileState(targetPath)
      let action: RevertPlan['action']
      let baselinePath: string | null = null

      if (entry.status === 'added') {
        if (current.kind === 'missing') {
          action = 'none'
        } else if (current.kind === 'file' && current.hash === entry.afterHash) {
          action = 'remove'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
      } else if (entry.status === 'modified') {
        if (entry.beforeHash === null || entry.afterHash === null) {
          throw new Error(`Cannot revert "${entry.path}": the change record is incomplete.`)
        }
        baselinePath = resolveInside(beforeDir, entry.path)
        if (current.kind === 'file' && current.hash === entry.afterHash) {
          action = 'restore'
        } else if (current.kind === 'file' && current.hash === entry.beforeHash) {
          action = 'none'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
      } else {
        if (entry.beforeHash === null) {
          throw new Error(`Cannot revert "${entry.path}": the change record is incomplete.`)
        }
        baselinePath = resolveInside(beforeDir, entry.path)
        if (current.kind === 'missing') {
          action = 'restore'
        } else if (current.kind === 'file' && current.hash === entry.beforeHash) {
          action = 'none'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
      }

      if (action === 'restore' && baselinePath) {
        const baselineState = await readFileState(baselinePath)
        if (baselineState.kind !== 'file') {
          throw new Error(`Cannot revert "${entry.path}": the baseline snapshot is missing.`)
        }
      }

      plans.push({ entry, action, targetPath, baselinePath })
    }

    // All validation has passed. Apply the filesystem changes.
    for (const plan of plans) {
      if (plan.action === 'none') {
        continue
      }
      if (plan.action === 'remove') {
        try {
          await unlink(plan.targetPath)
        } catch (error) {
          if (!isErrno(error, 'ENOENT')) {
            throw new Error(`Could not remove "${plan.entry.path}": ${errorMessage(error)}`)
          }
        }
        continue
      }

      const baselineBuffer = await readFile(plan.baselinePath as string)
      await mkdir(path.dirname(plan.targetPath), { recursive: true })
      const tempPath = `${plan.targetPath}.placewright-${randomUUID()}.tmp`
      try {
        await writeFile(tempPath, baselineBuffer)
        await rename(tempPath, plan.targetPath)
      } catch (error) {
        await unlink(tempPath).catch(() => undefined)
        throw new Error(`Could not restore "${plan.entry.path}": ${errorMessage(error)}`)
      }
    }
  }

  async discardBaseline(baseline: BaselineSnapshot): Promise<void> {
    await this.removeSnapshotDir(baseline.snapshotDir)
  }

  async removeSnapshotDir(snapshotDir: string | null): Promise<void> {
    if (!snapshotDir) {
      return
    }
    try {
      const safeDir = this.assertSnapshotDir(snapshotDir)
      await rm(safeDir, { recursive: true, force: true })
    } catch (error) {
      this.logger?.warn('Failed to remove change snapshot directory', {
        snapshotDir,
        error: errorMessage(error)
      })
    }
  }

  private assertSnapshotDir(snapshotDir: string): string {
    const root = path.resolve(this.snapshotRoot)
    const resolved = path.resolve(snapshotDir)
    const relative = path.relative(root, resolved)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Refusing to use a change snapshot outside Placewright data.')
    }
    return resolved
  }
}
