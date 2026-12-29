import { describe, expect, it } from 'vitest'
import {
  extractScriptsFromRbxmxXml,
  scanScriptsForSafety
} from '../../src/main/studio/scriptSafetyScanner'

describe('scriptSafetyScanner', () => {
  it('classifies assets with no scripts as no-scripts', () => {
    const report = scanScriptsForSafety({
      scripts: [],
      hasScriptsFlag: false,
      isVerifiedCreator: false
    })
    expect(report.badge).toBe('no-scripts')
    expect(report.findings).toEqual([])
    expect(report.inspectedSource).toBe(false)
  })

  it('classifies clean scripts by verified vs unverified creator', () => {
    const verified = scanScriptsForSafety({
      scripts: [{ path: 'Model.Animate', source: 'local x = 1\nreturn x' }],
      isVerifiedCreator: true
    })
    expect(verified.badge).toBe('scripts-verified')
    expect(verified.findings).toEqual([])

    const unverified = scanScriptsForSafety({
      scripts: [{ path: 'Model.Animate', source: 'local x = 1\nreturn x' }],
      isVerifiedCreator: false
    })
    expect(unverified.badge).toBe('scripts-inspect')
  })

  it('flags risky patterns with rule IDs and exact line numbers', () => {
    const source = [
      'local safe = true',
      'require(12345678)',
      'getfenv().foo = setfenv(1, {})',
      'loadstring("print(1)")()',
      'game:GetService("InsertService"):LoadAsset(987654)',
      'local http = game:GetService("HttpService")',
      'local encoded = "' + '\\104\\101\\108\\108\\111\\119\\111\\114\\108\\100' + '"',
      'local a=1;local b=2;local c=3;local d=4;' + 'x=1;'.repeat(160)
    ].join('\n')

    const report = scanScriptsForSafety({
      scripts: [{ path: 'Door.Loader', source }],
      isVerifiedCreator: true
    })

    expect(report.badge).toBe('risky')
    const byRule = new Map(report.findings.map((finding) => [finding.ruleId, finding]))
    expect(byRule.get('external-require')?.line).toBe(2)
    expect(byRule.get('getfenv-setfenv')?.line).toBe(3)
    expect(byRule.get('loadstring')?.line).toBe(4)
    expect(byRule.get('insert-service-load')?.line).toBe(5)
    expect(byRule.get('http-service')?.severity).toBe('warning')
    expect(byRule.get('obfuscated-bytes')?.line).toBe(7)
    expect(byRule.get('minified-line')?.severity).toBe('warning')
  })

  it('extracts Script, LocalScript, and ModuleScript sources from RBXMX XML', () => {
    const xml = `
      <roblox version="4">
        <Item class="Model">
          <Properties><string name="Name">Chest</string></Properties>
          <Item class="Script">
            <Properties>
              <string name="Name">Init</string>
              <ProtectedString name="Source"><![CDATA[require(9999999)]]></ProtectedString>
            </Properties>
          </Item>
          <Item class="ModuleScript">
            <Properties>
              <string name="Name">Config</string>
              <ProtectedString name="Source">return { enabled = true &amp;&amp; false }</ProtectedString>
            </Properties>
          </Item>
        </Item>
      </roblox>
    `
    const scripts = extractScriptsFromRbxmxXml(xml)
    expect(scripts).toHaveLength(2)
    expect(scripts[0]).toEqual({ path: 'Chest.Init', source: 'require(9999999)' })
    expect(scripts[1]).toEqual({ path: 'Chest.Config', source: 'return { enabled = true && false }' })

    const report = scanScriptsForSafety({ scripts, isVerifiedCreator: false })
    expect(report.badge).toBe('risky')
    expect(report.findings[0]?.ruleId).toBe('external-require')
  })

  it('adds inspect-first warning when hasScripts is true without available source', () => {
    const report = scanScriptsForSafety({
      scripts: [],
      hasScriptsFlag: true,
      isVerifiedCreator: false
    })
    expect(report.badge).toBe('scripts-inspect')
    expect(report.note).toMatch(/Studio Explorer/i)
  })
})
