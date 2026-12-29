import { NodeIO } from '@gltf-transform/core'
import type { RobloxAssetPreset } from '@shared/contracts'
import { buildRigJoints, type AssetRigPreset } from '@shared/rigPresets'
import { STUD_IN_METERS } from './mathBounds'

export interface RbxmxExportOptions {
  name: string
  preset: RobloxAssetPreset
  rigPreset?: AssetRigPreset
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function fmt(n: number): string {
  const safe = Number.isFinite(n) ? n : 0
  return safe.toFixed(4)
}

function resolveRobloxMaterialEnum(material: {
  getMetallicFactor(): number
  getRoughnessFactor(): number
  getEmissiveFactor(): [number, number, number]
} | null): number {
  if (!material) return 272 // SmoothPlastic
  const em = material.getEmissiveFactor()
  if (em[0] + em[1] + em[2] > 0.25) return 288 // Neon
  if (material.getMetallicFactor() >= 0.65) return 1088 // Metal
  if (material.getRoughnessFactor() >= 0.85) return 256 // Plastic
  return 272 // SmoothPlastic
}

interface ExtractedPart {
  ref: string
  name: string
  sizeStuds: [number, number, number]
  centerStuds: [number, number, number]
  colorRgb: [number, number, number]
  materialEnum: number
}

function extractPartsFromGlb(doc: Awaited<ReturnType<NodeIO['readBinary']>>): ExtractedPart[] {
  const parts: ExtractedPart[] = []
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0]
  if (!scene) return parts

  let index = 0
  const visitNode = (node: ReturnType<typeof scene.listChildren>[number]): void => {
    const mesh = node.getMesh()
    if (mesh) {
      let minX = Infinity
      let minY = Infinity
      let minZ = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let maxZ = -Infinity
      let foundVertex = false
      let colorRgb: [number, number, number] = [0.7, 0.72, 0.76]
      let materialEnum = 272

      const worldMat = node.getWorldMatrix()
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION')
        if (!pos) continue
        const mat = prim.getMaterial()
        if (mat) {
          const factor = mat.getBaseColorFactor()
          colorRgb = [factor[0], factor[1], factor[2]]
          materialEnum = resolveRobloxMaterialEnum(mat)
        }
        const count = pos.getCount()
        for (let i = 0; i < count; i += 1) {
          const vx = pos.getElement(i, [0, 0, 0])
          const wx = worldMat[0] * vx[0] + worldMat[4] * vx[1] + worldMat[8] * vx[2] + worldMat[12]
          const wy = worldMat[1] * vx[0] + worldMat[5] * vx[1] + worldMat[9] * vx[2] + worldMat[13]
          const wz = worldMat[2] * vx[0] + worldMat[6] * vx[1] + worldMat[10] * vx[2] + worldMat[14]
          if (wx < minX) minX = wx
          if (wy < minY) minY = wy
          if (wz < minZ) minZ = wz
          if (wx > maxX) maxX = wx
          if (wy > maxY) maxY = wy
          if (wz > maxZ) maxZ = wz
          foundVertex = true
        }
      }

      if (foundVertex) {
        index += 1
        const sx = Math.max(0.05, (maxX - minX) / STUD_IN_METERS)
        const sy = Math.max(0.05, (maxY - minY) / STUD_IN_METERS)
        const sz = Math.max(0.05, (maxZ - minZ) / STUD_IN_METERS)
        const cx = ((minX + maxX) * 0.5) / STUD_IN_METERS
        const cy = ((minY + maxY) * 0.5) / STUD_IN_METERS
        const cz = ((minZ + maxZ) * 0.5) / STUD_IN_METERS
        parts.push({
          ref: `RBX_PART_${index}`,
          name: (node.getName() || mesh.getName() || `Part${index}`).trim(),
          sizeStuds: [sx, sy, sz],
          centerStuds: [cx, cy, cz],
          colorRgb,
          materialEnum
        })
      }
    }
    for (const child of node.listChildren()) {
      visitNode(child)
    }
  }

  for (const child of scene.listChildren()) {
    visitNode(child)
  }
  return parts
}

export async function glbBufferToRbxmx(
  glbBytes: Uint8Array,
  options: RbxmxExportOptions
): Promise<string> {
  const io = new NodeIO()
  const doc = await io.readBinary(glbBytes)
  const parts = extractPartsFromGlb(doc)
  const rigPreset = options.rigPreset ?? 'none'
  const partMap = new Map(parts.map((p) => [p.name, p]))
  const joints =
    rigPreset !== 'none' && parts.length > 1
      ? buildRigJoints(
          parts.map((p) => p.name),
          rigPreset
        )
      : []

  const partXml = parts.map((part, idx) => {
    const childJoints = joints.filter((j) => j.parentPartName === part.name)
    const jointsXml = childJoints
      .map((joint, jIdx) => {
        const target = partMap.get(joint.partName)
        if (!target) return ''
        const dx = target.centerStuds[0] - part.centerStuds[0]
        const dy = target.centerStuds[1] - part.centerStuds[1]
        const dz = target.centerStuds[2] - part.centerStuds[2]
        return [
          `      <Item class="Motor6D" referent="RBX_JOINT_${idx + 1}_${jIdx + 1}">`,
          '        <Properties>',
          `          <string name="Name">${escapeXml(`${part.name}_to_${target.name}`)}</string>`,
          `          <Ref name="Part0">${part.ref}</Ref>`,
          `          <Ref name="Part1">${target.ref}</Ref>`,
          '          <CoordinateFrame name="C0">',
          `            <X>${fmt(dx)}</X><Y>${fmt(dy)}</Y><Z>${fmt(dz)}</Z>`,
          '            <R00>1</R00><R01>0</R01><R02>0</R02>',
          '            <R10>0</R10><R11>1</R11><R12>0</R12>',
          '            <R20>0</R20><R21>0</R21><R22>1</R22>',
          '          </CoordinateFrame>',
          '          <CoordinateFrame name="C1">',
          '            <X>0</X><Y>0</Y><Z>0</Z>',
          '            <R00>1</R00><R01>0</R01><R02>0</R02>',
          '            <R10>0</R10><R11>1</R11><R12>0</R12>',
          '            <R20>0</R20><R21>0</R21><R22>1</R22>',
          '          </CoordinateFrame>',
          '        </Properties>',
          '      </Item>'
        ].join('\n')
      })
      .filter(Boolean)
      .join('\n')

    return [
      `    <Item class="Part" referent="${part.ref}">`,
      '      <Properties>',
      `        <string name="Name">${escapeXml(part.name)}</string>`,
      `        <bool name="Anchored">${options.preset.anchored ? 'true' : 'false'}</bool>`,
      `        <bool name="CanCollide">${options.preset.canCollide ? 'true' : 'false'}</bool>`,
      `        <bool name="CastShadow">${options.preset.castShadow ? 'true' : 'false'}</bool>`,
      `        <token name="Material">${part.materialEnum}</token>`,
      '        <Color3 name="Color">',
      `          <R>${fmt(part.colorRgb[0])}</R><G>${fmt(part.colorRgb[1])}</G><B>${fmt(part.colorRgb[2])}</B>`,
      '        </Color3>',
      '        <CoordinateFrame name="CFrame">',
      `          <X>${fmt(part.centerStuds[0])}</X><Y>${fmt(part.centerStuds[1])}</Y><Z>${fmt(part.centerStuds[2])}</Z>`,
      '          <R00>1</R00><R01>0</R01><R02>0</R02>',
      '          <R10>0</R10><R11>1</R11><R12>0</R12>',
      '          <R20>0</R20><R21>0</R21><R22>1</R22>',
      '        </CoordinateFrame>',
      '        <Vector3 name="size">',
      `          <X>${fmt(part.sizeStuds[0])}</X><Y>${fmt(part.sizeStuds[1])}</Y><Z>${fmt(part.sizeStuds[2])}</Z>`,
      '        </Vector3>',
      '      </Properties>',
      ...(jointsXml ? [jointsXml] : []),
      '    </Item>'
    ].join('\n')
  })

  const primaryRef = parts[0]?.ref ?? 'null'
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="4">',
    '  <Item class="Model" referent="RBX_MODEL_ROOT">',
    '    <Properties>',
    `      <string name="Name">${escapeXml(options.name)}</string>`,
    `      <Ref name="PrimaryPart">${primaryRef}</Ref>`,
    '    </Properties>',
    ...partXml,
    '  </Item>',
    '</roblox>',
    ''
  ].join('\n')
}
