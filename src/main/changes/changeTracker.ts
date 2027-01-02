import { createHash, randomUUID } from 'node:crypto'
import { realpath as realpathCallback } from 'node:fs'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import type { ChangeFileEntry, ChangeFileStatus } from '@shared/contracts'
import type { Logger } from '../logging/logger'

const EXCLUDED_NAMES = new Set([
  '.git',
  'node_modules',
  'packages',
  'serverpackages',
  'devpackages',
  'build',
  '.rokit',
  'sourcemap.json'
])
const EXCLUDED_SUFFIXES = ['.rbxl', '.rbxlx', '.rbxl.lock', '.rbxlx.lock']
const TURN_ID_PATTERN = /^[a-zA-Z0-9_-]+$/
const MAX_SNAPSHOT_FILES = 20_000
const MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024
const MAX_DIFF_TEXT_BYTES = 1024 * 1024
const MAX_DIFF_CHARS = 60_000
const WINDOWS_UNSAFE_PATH_PATTERN = /[\u0000-\u001f\u007f:]/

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

function realpathNative(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    realpathCallback.native(target, (error, resolved) => {
      if (error) {
        reject(error)
      } else {
        resolve(resolved)
      }
    })
  })
}

function normalizeForComparison(target: string): string {
  const resolved = path.resolve(target)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInsideOrSame(root: string, candidate: string): boolean {
  const relative = path.relative(
    normalizeForComparison(root),
    normalizeForComparison(candidate)
  )
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

export function resolveInside(root: string, relativePath: string): string {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(resolvedRoot, ...relativePath.split('/'))
  const relative = path.relative(resolvedRoot, resolved)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Path is outside the expected folder: ${relativePath}`)
  }
  return resolved
}

function isExcludedEntryName(name: string): boolean {
  const lower = name.toLowerCase()
  if (EXCLUDED_NAMES.has(lower)) {
    return true
  }
  return EXCLUDED_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

export async function assertSafeTargetPath(root: string, relativePath: string): Promise<string> {
  if (
    process.platform === 'win32' &&
    WINDOWS_UNSAFE_PATH_PATTERN.test(relativePath)
  ) {
    throw new Error(
      `Refusing to access "${relativePath}": the path contains characters that are unsafe on Windows.`
    )
  }

  const resolvedRoot = path.resolve(root)
  const target = resolveInside(resolvedRoot, relativePath)

  let canonicalRoot: string
  try {
    canonicalRoot = await realpathNative(resolvedRoot)
  } catch (error) {
    throw new Error(
      `Could not resolve the project folder for "${relativePath}": ${errorMessage(error)}`
    )
  }

  const relative = path.relative(resolvedRoot, target)
  const segments = relative.split(path.sep).filter(Boolean)
  const ancestorSegments = segments.slice(0, -1)
  let current = canonicalRoot

  for (const segment of ancestorSegments) {
    const next = path.join(current, segment)
    let info
    try {
      info = await lstat(next)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        break
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      throw new Error(
        `Refusing to access "${relativePath}": a parent folder is a symbolic link or junction.`
      )
    }
    if (!info.isDirectory()) {
      throw new Error(
        `Refusing to access "${relativePath}": a parent path is not a folder.`
      )
    }
    current = next
  }

  // The deepest existing ancestor must still canonicalize inside the project
  // root. This catches symlink/junction aliases and any canonical path escape.
  const canonicalAncestor = await realpathNative(current)
  if (!isInsideOrSame(canonicalRoot, canonicalAncestor)) {
    throw new Error(
      `Refusing to access "${relativePath}": the path resolves outside the project folder.`
    )
  }

  // Never read, overwrite, or remove through a symlink at the target itself.
  let targetInfo: Awaited<ReturnType<typeof lstat>> | null = null
  try {
    targetInfo = await lstat(target)
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) {
      throw error
    }
  }
  if (targetInfo?.isSymbolicLink()) {
    throw new Error(
      `Refusing to access "${relativePath}": the target is a symbolic link or junction.`
    )
  }

  return target
}

async function pathExistsAtExactCase(root: string, relativePath: string): Promise<boolean> {
  const resolvedRoot = path.resolve(root)
  if (process.platform !== 'win32') {
    try {
      await lstat(resolveInside(resolvedRoot, relativePath))
      return true
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return false
      }
      throw error
    }
  }

  const segments = relativePath.split('/').filter(Boolean)
  let current = resolvedRoot
  for (const segment of segments) {
    let entries: string[]
    try {
      entries = await readdir(current)
    } catch (error) {
      if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) {
        return false
      }
      throw error
    }
    if (!entries.includes(segment)) {
      return false
    }
    current = path.join(current, segment)
  }
  return true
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
      if (isExcludedEntryName(entry.name)) {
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

async function removeEmptySubdirectories(directory: string): Promise<void> {
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return
    }
    throw error
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      continue
    }
    const child = path.join(directory, entry.name)
    await removeEmptySubdirectories(child)
    try {
      await rmdir(child)
    } catch (error) {
      if (
        !isErrno(error, 'ENOENT') &&
        !isErrno(error, 'ENOTEMPTY') &&
        !isErrno(error, 'EEXIST') &&
        !isErrno(error, 'EPERM')
      ) {
        throw error
      }
    }
  }
}

async function removeEmptyParentDirectories(startDirectory: string, root: string): Promise<void> {
  const resolvedRoot = path.resolve(root)
  let current = path.resolve(startDirectory)

  while (current !== resolvedRoot) {
    const relative = path.relative(resolvedRoot, current)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      break
    }

    try {
      const entries = await readdir(current)
      if (entries.length > 0) {
        break
      }
      await rmdir(current)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        // The directory is already gone; keep checking ancestors.
      } else if (
        isErrno(error, 'ENOTEMPTY') ||
        isErrno(error, 'EEXIST') ||
        isErrno(error, 'EPERM')
      ) {
        break
      } else {
        throw error
      }
    }

    const parent = path.dirname(current)
    if (parent === current) {
      break
    }
    current = parent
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

function truncateDiff(patch: string): string {
  if (patch.length <= MAX_DIFF_CHARS) {
    return patch
  }
  const newlineBoundary = patch.lastIndexOf('\n', MAX_DIFF_CHARS - 1)
  const cutAt = newlineBoundary > 0 ? newlineBoundary : MAX_DIFF_CHARS
  const omitted = patch.length - cutAt
  return `${patch.slice(0, cutAt)}\n… diff truncated (${omitted} characters omitted)`
}

export class ChangeTracker {
  constructor(
    private readonly snapshotRoot: string,
    private readonly logger?: Logger
  ) {}

  resolveSnapshotDir(turnId: string): string {
    if (!TURN_ID_PATTERN.test(turnId)) {
      throw new Error('Invalid change tracking turn id.')
    }
    return path.join(path.resolve(this.snapshotRoot), turnId)
  }

  async captureBaseline(projectPath: string, turnId: string): Promise<BaselineSnapshot> {
    const root = path.resolve(projectPath)
    const resolvedSnapshotRoot = path.resolve(this.snapshotRoot)
    const snapshotDir = this.resolveSnapshotDir(turnId)
    const beforeDir = path.join(snapshotDir, 'before')
    await mkdir(resolvedSnapshotRoot, { recursive: true })
    await assertSafeTargetPath(resolvedSnapshotRoot, `${turnId}/before`)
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
        const destination = await assertSafeTargetPath(beforeDir, relativePath)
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
    const root = path.resolve(baseline.projectPath)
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
      await this.discardBaseline(baseline)
      return null
    }

    const beforeDir = path.join(baseline.snapshotDir, 'before')
    const files: ChangeFileEntry[] = []
    const retainedSnapshots = new Set<string>()

    for (const relativePath of [...changedPaths].sort((left, right) => left.localeCompare(right))) {
      const beforeHash = baseline.files.get(relativePath) ?? null
      const afterHash = currentFiles.get(relativePath) ?? null
      const status: ChangeFileStatus =
        beforeHash === null ? 'added' : afterHash === null ? 'deleted' : 'modified'

      let beforeBuffer: Buffer | null = null
      if (beforeHash !== null) {
        retainedSnapshots.add(relativePath)
        try {
          const safeBeforePath = await assertSafeTargetPath(beforeDir, relativePath)
          beforeBuffer = await readFile(safeBeforePath)
        } catch (error) {
          throw new Error(
            `Baseline snapshot for "${relativePath}" is missing: ${errorMessage(error)}`
          )
        }
      }

      let afterBuffer: Buffer | null = null
      if (afterHash !== null) {
        try {
          const safeAfterPath = await assertSafeTargetPath(root, relativePath)
          afterBuffer = await readFile(safeAfterPath)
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
        diff = truncateDiff(patch)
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

    // Only modified/deleted files need a baseline copy for revert. Prune every
    // unchanged snapshot (and directories that became empty) to keep disk use
    // proportional to the turn's actual changes.
    await this.pruneSnapshotFiles(beforeDir, baseline.files, retainedSnapshots)

    return { files }
  }

  async revertFiles(
    snapshotDir: string,
    projectPath: string,
    files: ChangeFileEntry[],
    options?: { force?: boolean }
  ): Promise<void> {
    const force = options?.force === true
    const safeSnapshotDir = this.assertSnapshotDir(snapshotDir)
    const beforeDir = path.join(safeSnapshotDir, 'before')
    const root = path.resolve(projectPath)

    interface RevertPlan {
      entry: ChangeFileEntry
      action: 'remove' | 'restore' | 'none'
      targetPath: string
      baselinePath: string | null
      baselineBuffer: Buffer | null
    }

    const plans: RevertPlan[] = []

    for (const entry of files) {
      const targetPath = await assertSafeTargetPath(root, entry.path)
      const existsAtExactCase = await pathExistsAtExactCase(root, entry.path)
      const current: FileState = existsAtExactCase
        ? await readFileState(targetPath)
        : { kind: 'missing' }
      let action: RevertPlan['action']
      let baselinePath: string | null = null
      let baselineHash: string | null = null

      if (entry.status === 'added') {
        if (current.kind === 'missing') {
          action = 'none'
        } else if (current.kind === 'file' && (force || current.hash === entry.afterHash)) {
          action = 'remove'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
      } else if (entry.status === 'modified') {
        if (entry.beforeHash === null || (!force && entry.afterHash === null)) {
          throw new Error(`Cannot revert "${entry.path}": the change record is incomplete.`)
        }
        baselineHash = entry.beforeHash
        if (current.kind === 'file' && current.hash === entry.beforeHash) {
          action = 'none'
        } else if (force || (current.kind === 'file' && current.hash === entry.afterHash)) {
          action = 'restore'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
        if (action === 'restore') {
          baselinePath = await assertSafeTargetPath(beforeDir, entry.path)
        }
      } else {
        if (entry.beforeHash === null) {
          throw new Error(`Cannot revert "${entry.path}": the change record is incomplete.`)
        }
        baselineHash = entry.beforeHash
        if (current.kind === 'file' && current.hash === entry.beforeHash) {
          action = 'none'
        } else if (force || current.kind === 'missing') {
          action = 'restore'
        } else {
          throw new Error(
            `Cannot revert "${entry.path}": the file changed after the turn ended or is no longer a regular file.`
          )
        }
        if (action === 'restore') {
          baselinePath = await assertSafeTargetPath(beforeDir, entry.path)
        }
      }

      let baselineBuffer: Buffer | null = null
      if (action === 'restore' && baselinePath) {
        const baselineState = await readFileState(baselinePath)
        if (baselineState.kind !== 'file') {
          throw new Error(`Cannot revert "${entry.path}": the baseline snapshot is missing.`)
        }
        try {
          baselineBuffer = await readFile(baselinePath)
        } catch (error) {
          throw new Error(
            `Cannot revert "${entry.path}": the baseline snapshot is missing: ${errorMessage(error)}`
          )
        }
        if (baselineHash !== null && sha256(baselineBuffer) !== baselineHash) {
          throw new Error(
            `Cannot revert "${entry.path}": the baseline snapshot does not match the recorded hash.`
          )
        }
      }

      plans.push({ entry, action, targetPath, baselinePath, baselineBuffer })
    }

    // All validation has passed. Remove added files first so a case-only
    // rename on Windows (Foo.luau deleted + foo.luau added) cannot have the
    // removal delete a freshly restored file at the same case-insensitive path.
    for (const plan of plans) {
      if (plan.action !== 'remove') {
        continue
      }
      const targetPath = await assertSafeTargetPath(root, plan.entry.path)
      try {
        await unlink(targetPath)
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) {
          throw new Error(`Could not remove "${plan.entry.path}": ${errorMessage(error)}`)
        }
      }
      await removeEmptyParentDirectories(path.dirname(targetPath), root)
    }

    for (const plan of plans) {
      if (plan.action !== 'restore' || !plan.baselineBuffer) {
        continue
      }
      const targetPath = await assertSafeTargetPath(root, plan.entry.path)
      await mkdir(path.dirname(targetPath), { recursive: true })
      const tempPath = `${targetPath}.roblue-${randomUUID()}.tmp`
      try {
        await writeFile(tempPath, plan.baselineBuffer, { flag: 'wx' })
        await assertSafeTargetPath(root, plan.entry.path)
        await rename(tempPath, targetPath)
      } catch (error) {
        await unlink(tempPath).catch(() => undefined)
        throw new Error(`Could not restore "${plan.entry.path}": ${errorMessage(error)}`)
      }
    }
  }

  async discardBaseline(baseline: BaselineSnapshot): Promise<void> {
    await this.removeSnapshotDir(baseline.snapshotDir)
  }

  async saveQaImage(
    turnId: string,
    slot: 'qa-before' | 'qa-after',
    dataUrl: string
  ): Promise<string> {
    const snapshotDir = this.resolveSnapshotDir(turnId)
    const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      dataUrl
    )
    if (!match) {
      throw new Error('QA screenshot must be a valid PNG, JPEG, or WebP base64 data URL.')
    }
    const declaredMime =
      match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()
    const compact = match[2].replace(/\s+/g, '')
    const buffer = Buffer.from(compact, 'base64')
    if (buffer.length < 16 || buffer.length > 15 * 1024 * 1024) {
      throw new Error('QA screenshot size is out of range.')
    }

    const detectedMime =
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
        ? 'image/png'
        : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
          ? 'image/jpeg'
          : buffer.toString('ascii', 0, 4) === 'RIFF' &&
              buffer.toString('ascii', 8, 12) === 'WEBP'
            ? 'image/webp'
            : null
    if (!detectedMime || detectedMime !== declaredMime) {
      throw new Error('QA screenshot payload did not match its declared image format.')
    }

    const ext =
      detectedMime === 'image/jpeg'
        ? 'jpg'
        : detectedMime === 'image/webp'
          ? 'webp'
          : 'png'
    await mkdir(snapshotDir, { recursive: true })
    const destination = path.join(snapshotDir, `${slot}.${ext}`)
    await writeFile(destination, buffer)
    return destination
  }

  async readQaImageDataUrl(imagePath: string): Promise<string> {
    const resolved = path.resolve(imagePath)
    const parentDir = path.dirname(resolved)
    this.assertSnapshotDir(parentDir)
    const baseName = path.basename(resolved)
    if (!/^qa-(?:before|after)\.(?:png|jpg|webp)$/i.test(baseName)) {
      throw new Error('Refusing to read a file that is not a QA screenshot.')
    }
    const buffer = await readFile(resolved)
    if (buffer.length < 16 || buffer.length > 15 * 1024 * 1024) {
      throw new Error('QA screenshot is empty or too large.')
    }
    const mime =
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
        ? 'image/png'
        : buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
          ? 'image/jpeg'
          : buffer.toString('ascii', 0, 4) === 'RIFF' &&
              buffer.toString('ascii', 8, 12) === 'WEBP'
            ? 'image/webp'
            : null
    if (!mime) {
      throw new Error('QA screenshot file is not a valid image.')
    }
    return `data:${mime};base64,${buffer.toString('base64')}`
  }

  async removeBeforeBaseline(snapshotDir: string | null): Promise<void> {
    if (!snapshotDir) {
      return
    }
    try {
      const safeDir = this.assertSnapshotDir(snapshotDir)
      await rm(path.join(safeDir, 'before'), { recursive: true, force: true })
    } catch (error) {
      this.logger?.warn('Failed to remove change baseline directory', {
        snapshotDir,
        error: errorMessage(error)
      })
    }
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

  async saveChatImageAttachment(
    sessionId: string,
    attachmentId: string,
    dataUrl: string,
    mimeType: string
  ): Promise<string> {
    if (!TURN_ID_PATTERN.test(sessionId) || !TURN_ID_PATTERN.test(attachmentId)) {
      throw new Error('Invalid chat attachment identifier.')
    }
    const commaIndex = dataUrl.indexOf(',')
    const base64 = (commaIndex === -1 ? dataUrl : dataUrl.slice(commaIndex + 1)).replace(/\s+/g, '')
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
      throw new Error('Chat image attachment size is out of range.')
    }
    const ext =
      mimeType === 'image/jpeg'
        ? 'jpg'
        : mimeType === 'image/webp'
          ? 'webp'
          : mimeType === 'image/gif'
            ? 'gif'
            : 'png'
    const dir = path.join(path.resolve(this.snapshotRoot), 'attachments', sessionId)
    await mkdir(dir, { recursive: true })
    const destination = path.join(dir, `${attachmentId}.${ext}`)
    await writeFile(destination, buffer)
    return destination
  }

  async removeSessionAttachments(sessionId: string): Promise<void> {
    if (!TURN_ID_PATTERN.test(sessionId)) {
      return
    }
    const dir = path.join(path.resolve(this.snapshotRoot), 'attachments', sessionId)
    try {
      await rm(dir, { recursive: true, force: true })
    } catch (error) {
      this.logger?.warn('Failed to remove chat image attachments directory', {
        sessionId,
        error: errorMessage(error)
      })
    }
  }

  async cleanupOrphanSnapshots(activeTurnIds: Set<string>): Promise<number> {
    const root = path.resolve(this.snapshotRoot)
    let entries: Dirent[]
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return 0
      }
      throw error
    }

    let removed = 0
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue
      }
      if (entry.name === 'attachments' || activeTurnIds.has(entry.name)) {
        continue
      }
      try {
        await rm(path.join(root, entry.name), { recursive: true, force: true })
        removed += 1
      } catch (error) {
        this.logger?.warn('Failed to remove orphaned change snapshot directory', {
          turnId: entry.name,
          error: errorMessage(error)
        })
      }
    }
    return removed
  }

  private async pruneSnapshotFiles(
    beforeDir: string,
    baselineFiles: Map<string, string>,
    retained: Set<string>
  ): Promise<void> {
    for (const relativePath of baselineFiles.keys()) {
      if (retained.has(relativePath)) {
        continue
      }
      const target = await assertSafeTargetPath(beforeDir, relativePath)
      try {
        await unlink(target)
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) {
          throw new Error(
            `Could not prune snapshot for "${relativePath}": ${errorMessage(error)}`
          )
        }
      }
    }
    await removeEmptySubdirectories(beforeDir)
  }

  private assertSnapshotDir(snapshotDir: string): string {
    const root = path.resolve(this.snapshotRoot)
    const resolved = path.resolve(snapshotDir)
    const relative = path.relative(root, resolved)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('Refusing to use a change snapshot outside Roblue data.')
    }
    return resolved
  }
}
