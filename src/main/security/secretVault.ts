import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface VaultEncryptionProvider {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

interface StoredVaultEntry {
  mode: 'dpapi' | 'test-fallback'
  ciphertext: string
  hint: string
  updatedAt: string
}

interface StoredVaultFile {
  version: 1
  entries: Record<string, StoredVaultEntry>
}

function defaultHint(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.length <= 4) {
    return '••••'
  }
  return `••••${trimmed.slice(-4)}`
}

function loadElectronSafeStorage(): VaultEncryptionProvider | null {
  try {
    // Load lazily so unit tests running in plain Node work cleanly.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { safeStorage?: VaultEncryptionProvider }
    if (
      electron?.safeStorage &&
      typeof electron.safeStorage.isEncryptionAvailable === 'function' &&
      typeof electron.safeStorage.encryptString === 'function' &&
      typeof electron.safeStorage.decryptString === 'function'
    ) {
      return electron.safeStorage
    }
    return null
  } catch {
    return null
  }
}

export class SecretVault {
  private readonly filePath: string
  private readonly provider: VaultEncryptionProvider | null
  private readonly allowTestFallback: boolean

  constructor(
    filePath: string,
    options: {
      encryptionProvider?: VaultEncryptionProvider | null
      allowTestFallback?: boolean
    } = {}
  ) {
    this.filePath = path.resolve(filePath)
    this.provider =
      options.encryptionProvider !== undefined
        ? options.encryptionProvider
        : loadElectronSafeStorage()
    this.allowTestFallback =
      options.allowTestFallback ?? process.env.PLACEWRIGHT_ALLOW_TEST_VAULT_FALLBACK === '1'
  }

  isAvailable(): boolean {
    if (this.provider?.isEncryptionAvailable()) {
      return true
    }
    return this.allowTestFallback
  }

  has(key: string): boolean {
    const data = this.readFile()
    return Boolean(data.entries[key])
  }

  getMaskedHint(key: string): string | null {
    const entry = this.readFile().entries[key]
    return entry ? entry.hint : null
  }

  set(key: string, value: string): void {
    const trimmed = value.trim()
    if (!trimmed) {
      this.delete(key)
      return
    }
    const useDpapi = Boolean(this.provider?.isEncryptionAvailable())
    if (!useDpapi && !this.allowTestFallback) {
      throw new Error(
        'OS credential encryption (safeStorage) is unavailable. Refusing to save secret in plaintext.'
      )
    }

    const ciphertext = useDpapi
      ? this.provider!.encryptString(trimmed).toString('base64')
      : Buffer.from(trimmed, 'utf8').toString('base64')

    const data = this.readFile()
    data.entries[key] = {
      mode: useDpapi ? 'dpapi' : 'test-fallback',
      ciphertext,
      hint: defaultHint(trimmed),
      updatedAt: new Date().toISOString()
    }
    this.writeFileAtomic(data)
  }

  get(key: string): string | null {
    const entry = this.readFile().entries[key]
    if (!entry) {
      return null
    }
    const buffer = Buffer.from(entry.ciphertext, 'base64')
    if (entry.mode === 'dpapi') {
      if (!this.provider?.isEncryptionAvailable()) {
        throw new Error('OS credential encryption is unavailable to decrypt the stored secret.')
      }
      return this.provider.decryptString(buffer)
    }
    if (!this.allowTestFallback) {
      return null
    }
    return buffer.toString('utf8')
  }

  delete(key: string): void {
    const data = this.readFile()
    if (!(key in data.entries)) {
      return
    }
    delete data.entries[key]
    this.writeFileAtomic(data)
  }

  private readFile(): StoredVaultFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, entries: {} }
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredVaultFile>
      if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
        return { version: 1, entries: { ...parsed.entries } }
      }
    } catch {
      // Return empty structure if corrupted; callers will see unconfigured status.
    }
    return { version: 1, entries: {} }
  }

  private writeFileAtomic(data: StoredVaultFile): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true })
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    renameSync(tmpPath, this.filePath)
  }
}
