import { describe, expect, it } from 'vitest'
import { compileProceduralCode } from '../../src/main/assets/proceduralCompiler'
import { escapeXml, glbBufferToRbxmx } from '../../src/main/assets/rbxmxExporter'

describe('rbxmxExporter', () => {
  it('escapes XML special characters safely', () => {
    expect(escapeXml(`Sword <Fire> & "Ice" 'V2'`)).toBe(
      'Sword &lt;Fire&gt; &amp; &quot;Ice&quot; &apos;V2&apos;'
    )
  })

  it('exports compiled multi-part procedural GLB to valid Roblox XML v4 with optional Motor6D rig', async () => {
    const code = `
function build(ctx) {
  const mat = ctx.material({ color: '#c04040', roughness: 0.4, metalness: 0.8 });
  const glow = ctx.material({ color: '#40e0ff', emissive: '#40e0ff', roughness: 0.2, metalness: 0.0 });
  ctx.part('Torso', ctx.box(2, 2, 1), mat, { pos: [0, 2, 0] });
  ctx.part('Head', ctx.sphere(0.8, 8, 6), glow, { pos: [0, 3.6, 0] });
  ctx.part('LeftArm', ctx.box(0.8, 1.8, 0.8), mat, { pos: [-1.4, 2, 0] });
  ctx.part('RightArm', ctx.box(0.8, 1.8, 0.8), mat, { pos: [1.4, 2, 0] });
}
`
    const compiled = await compileProceduralCode(code, {})
    const xml = await glbBufferToRbxmx(compiled.glb, {
      name: 'Bot <Alpha> & Co',
      preset: {
        collisionFidelity: 'Box',
        renderFidelity: 'Automatic',
        anchored: true,
        canCollide: false,
        castShadow: true,
        doubleSided: false
      },
      rigPreset: 'biped-simple'
    })

    expect(xml).toContain('<roblox ')
    expect(xml).toContain('version="4"')
    expect(xml).toContain('<Item class="Model"')
    expect(xml).toContain('Bot &lt;Alpha&gt; &amp; Co')
    expect(xml).toContain('<Item class="Part"')
    expect(xml).toContain('<bool name="Anchored">true</bool>')
    expect(xml).toContain('<bool name="CanCollide">false</bool>')
    expect(xml).toContain('<token name="Material">1088</token>') // Metal
    expect(xml).toContain('<token name="Material">288</token>') // Neon
    expect(xml).toContain('<Item class="Motor6D"')
    expect(xml).toContain('</roblox>')
  })
})
