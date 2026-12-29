import { describe, expect, it } from 'vitest'
import { auditLuauSource } from '../../src/main/audit/robloxStaticAuditor'

describe('robloxStaticAuditor', () => {
  it('detects all 6 Roblox audit rules on positive fixtures', () => {
    const source = [
      'remote.OnServerEvent:Connect(function(player, amount)',
      '  player.Coins.Value += amount',
      'end)',
      'local data = store:GetAsync("p1")',
      'for i = 1, 10 do',
      '  part.Touched:Connect(function() end)',
      'end',
      'local gui = Instance.new("ScreenGui")',
      'gui.Size = UDim2.fromOffset(300, 200)',
      'local ui = game.Players.LocalPlayer.PlayerGui:WaitForChild("HUD")',
      'loadstring("return 1")()'
    ].join('\n')

    const findings = auditLuauSource('src/client/Risky.client.luau', source)
    const ruleIds = new Set(findings.map((finding) => finding.ruleId))
    expect(ruleIds.has('remote-no-validation')).toBe(true)
    expect(ruleIds.has('datastore-unsafe')).toBe(true)
    expect(ruleIds.has('connection-leak-risk')).toBe(true)
    expect(ruleIds.has('ui-offset-root')).toBe(true)
    expect(ruleIds.has('waitforchild-no-timeout')).toBe(true)
    expect(ruleIds.has('unsafe-dynamic-exec')).toBe(true)
  })

  it('avoids false positives on guarded and commented code', () => {
    const cleanSource = [
      '-- loadstring("ignored")',
      '-- store:GetAsync("ignored")',
      'remote.OnServerEvent:Connect(function(player, amount)',
      '  if typeof(amount) ~= "number" then return end',
      '  print(player, amount)',
      'end)',
      'local ok, data = pcall(function()',
      '  return store:GetAsync("p1")',
      'end)',
      'local trove = Trove.new()',
      'for _, p in ipairs(parts) do',
      '  trove:Add(p.Touched:Connect(function() end))',
      'end',
      'local ui = playerGui:WaitForChild("HUD", 5)',
      'local frame = Instance.new("Frame")',
      'frame.Size = UDim2.fromScale(0.5, 0.5)'
    ].join('\n')

    expect(auditLuauSource('src/client/Clean.client.luau', cleanSource)).toEqual([])
  })

  it('supports inline -- roblue-audit-ignore suppressions', () => {
    const source = [
      '-- roblue-audit-ignore: datastore-unsafe',
      'local data = store:GetAsync("p1")',
      'local other = store:SetAsync("p1", 1) -- roblue-audit-ignore: datastore-unsafe'
    ].join('\n')

    expect(auditLuauSource('src/server/Data.luau', source)).toEqual([])
  })
})
