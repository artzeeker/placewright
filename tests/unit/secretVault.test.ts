import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SecretVault, type VaultEncryptionProvider } from '../../src/main/security/secretVault'
import { redactText } from '../../src/main/logging/logger'

let tempRoot: string | null = null

afterEach(() => {
  if (tempRoot) {
    rmSync(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

function makeMockProvider(available = true): VaultEncryptionProvider {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`ENC:${plain.split('').reverse().join('')}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8')
      if (!s.startsWith('ENC:')) throw new Error('Invalid ciphertext')
      return s.slice(4).split('').reverse().join('')
    }
  }
}

describe('SecretVault', () => {
  it('encrypts secrets via safeStorage provider and never writes plaintext to disk', () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-vault-test-'))
    const vaultPath = path.join(tempRoot, 'secrets.vault.json')
    const vault = new SecretVault(vaultPath, {
      encryptionProvider: makeMockProvider(true),
      allowTestFallback: false
    })

    expect(vault.isAvailable()).toBe(true)
    expect(vault.has('roblox.openCloud.apiKey')).toBe(false)

    const rawSecret = 'rblx-super-secret-token-9876'
    vault.set('roblox.openCloud.apiKey', rawSecret)

    const diskContent = readFileSync(vaultPath, 'utf8')
    expect(diskContent).not.toContain(rawSecret)
    expect(vault.has('roblox.openCloud.apiKey')).toBe(true)
    expect(vault.getMaskedHint('roblox.openCloud.apiKey')).toBe('••••9876')
    expect(vault.get('roblox.openCloud.apiKey')).toBe(rawSecret)

    vault.delete('roblox.openCloud.apiKey')
    expect(vault.has('roblox.openCloud.apiKey')).toBe(false)
    expect(vault.get('roblox.openCloud.apiKey')).toBeNull()
  })

  it('refuses to store plaintext when encryption is unavailable and test fallback is off', () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'placewright-vault-test-'))
    const vaultPath = path.join(tempRoot, 'secrets.vault.json')
    const vault = new SecretVault(vaultPath, {
      encryptionProvider: makeMockProvider(false),
      allowTestFallback: false
    })

    expect(vault.isAvailable()).toBe(false)
    expect(() => vault.set('roblox.openCloud.apiKey', 'secret-1234')).toThrow(/unavailable/i)
  })

  it('redacts x-api-key headers in logger output', () => {
    expect(redactText('header x-api-key: rblx_live_secret_12345')).toBe(
      'header x-api-key: [redacted]'
    )
    expect(redactText('{"x-api-key":"my-secret-value"}')).toBe(
      '{"x-api-key":"[redacted]"}'
    )
  })
})
