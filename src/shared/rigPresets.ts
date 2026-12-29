export const RIG_PRESETS = [
  'none',
  'biped-simple',
  'quadruped-simple',
  'floating-creature'
] as const

export type AssetRigPreset = (typeof RIG_PRESETS)[number]

export function isAssetRigPreset(value: unknown): value is AssetRigPreset {
  return (
    typeof value === 'string' &&
    (RIG_PRESETS as readonly string[]).includes(value)
  )
}

export const RIG_ANIMATION_CLIPS = ['none', 'idle', 'walk', 'attack'] as const

export type AssetAnimationClip = (typeof RIG_ANIMATION_CLIPS)[number]

export type RigJointRole =
  | 'root'
  | 'torso'
  | 'head'
  | 'leftArm'
  | 'rightArm'
  | 'leftLeg'
  | 'rightLeg'
  | 'tail'
  | 'wing'
  | 'limb'

export interface RigJointDef {
  partName: string
  parentPartName: string | null
  role: RigJointRole
  pivotOffset: [number, number, number]
}

export interface RigPoseDelta {
  pos: [number, number, number]
  rotDeg: [number, number, number]
}

function classifyRole(name: string, preset: AssetRigPreset, idx: number): RigJointRole {
  const lower = name.toLowerCase()
  if (/head|skull|helm|face|visor|crown|snout/.test(lower)) return 'head'
  if (/tail/.test(lower)) return 'tail'
  if (/wing|fin/.test(lower)) return 'wing'
  if (/(left|l[_\s-]).*(arm|hand|claw|blade|weapon)|(arm|hand|claw).*(left|_l)/.test(lower)) {
    return 'leftArm'
  }
  if (/(right|r[_\s-]).*(arm|hand|claw|blade|weapon)|(arm|hand|claw).*(right|_r)/.test(lower)) {
    return 'rightArm'
  }
  if (/(left|l[_\s-]).*(leg|foot|hoof|wheel)|(leg|foot).*(left|_l)/.test(lower)) {
    return 'leftLeg'
  }
  if (/(right|r[_\s-]).*(leg|foot|hoof|wheel)|(leg|foot).*(right|_r)/.test(lower)) {
    return 'rightLeg'
  }
  if (/torso|body|chest|core|hull|trunk|shell|base/.test(lower)) return 'torso'
  if (idx === 0) return 'root'
  if (preset === 'floating-creature') return idx % 2 === 0 ? 'wing' : 'tail'
  return 'limb'
}

export function buildRigJoints(
  partNames: string[],
  preset: AssetRigPreset
): RigJointDef[] {
  if (preset === 'none' || partNames.length === 0) {
    return []
  }

  const rootName = partNames[0]
  return partNames.map((partName, idx) => {
    const role: RigJointRole =
      idx === 0 ? 'root' : classifyRole(partName, preset, idx)
    let parentPartName: string | null = idx === 0 ? null : rootName
    if (role === 'root') {
      parentPartName = null
    }
    const pivotOffset: [number, number, number] =
      role === 'head'
        ? [0, 0.3, 0]
        : role === 'leftArm' || role === 'leftLeg'
          ? [-0.2, 0, 0]
          : role === 'rightArm' || role === 'rightLeg'
            ? [0.2, 0, 0]
            : [0, 0, 0]
    return {
      partName,
      parentPartName,
      role,
      pivotOffset
    }
  })
}

export function sampleRigAnimation(
  joints: RigJointDef[],
  clip: AssetAnimationClip,
  timeSec: number
): Record<string, RigPoseDelta> {
  const out: Record<string, RigPoseDelta> = {}
  if (clip === 'none' || joints.length === 0) {
    return out
  }

  const t = Number.isFinite(timeSec) ? timeSec : 0

  for (let i = 0; i < joints.length; i += 1) {
    const joint = joints[i]
    const phase = i * 0.6
    if (clip === 'idle') {
      const breath = Math.sin(t * 2.2)
      if (joint.role === 'root' || joint.role === 'torso') {
        out[joint.partName] = { pos: [0, breath * 0.015, 0], rotDeg: [breath * 1.5, 0, 0] }
      } else if (joint.role === 'head') {
        out[joint.partName] = {
          pos: [0, breath * 0.01, 0],
          rotDeg: [Math.sin(t * 1.4) * 3.5, Math.sin(t * 0.9) * 5, 0]
        }
      } else if (joint.role === 'wing') {
        out[joint.partName] = {
          pos: [0, Math.sin(t * 4.2 + phase) * 0.02, 0],
          rotDeg: [0, 0, Math.sin(t * 4.2 + phase) * 10]
        }
      } else if (joint.role === 'tail') {
        out[joint.partName] = {
          pos: [0, 0, 0],
          rotDeg: [0, Math.sin(t * 2.6 + phase) * 10, 0]
        }
      } else {
        out[joint.partName] = {
          pos: [0, 0, 0],
          rotDeg: [Math.sin(t * 2.2 + phase) * 2.5, 0, 0]
        }
      }
      continue
    }

    if (clip === 'walk') {
      const stride = Math.sin(t * 6.0)
      const bounce = Math.abs(Math.sin(t * 6.0))
      if (joint.role === 'root' || joint.role === 'torso') {
        out[joint.partName] = { pos: [0, bounce * 0.04, 0], rotDeg: [4, stride * 3, 0] }
      } else if (joint.role === 'leftArm' || joint.role === 'rightLeg') {
        out[joint.partName] = { pos: [0, 0, 0], rotDeg: [stride * 24, 0, 0] }
      } else if (joint.role === 'rightArm' || joint.role === 'leftLeg') {
        out[joint.partName] = { pos: [0, 0, 0], rotDeg: [-stride * 24, 0, 0] }
      } else if (joint.role === 'wing') {
        out[joint.partName] = { pos: [0, bounce * 0.02, 0], rotDeg: [0, 0, stride * 18] }
      } else if (joint.role === 'tail') {
        out[joint.partName] = { pos: [0, 0, 0], rotDeg: [0, stride * 16, 0] }
      } else {
        out[joint.partName] = { pos: [0, 0, 0], rotDeg: [stride * (i % 2 === 0 ? 18 : -18), 0, 0] }
      }
      continue
    }

    // attack clip: periodic wind-up -> lunge/strike -> recovery (1.2s loop)
    const cycle = (t % 1.2) / 1.2
    const strike =
      cycle < 0.35
        ? -Math.sin((cycle / 0.35) * (Math.PI / 2)) * 0.6 // wind up
        : cycle < 0.55
          ? -0.6 + ((cycle - 0.35) / 0.2) * 1.6 // fast strike forward
          : 1.0 * (1 - (cycle - 0.55) / 0.45) // recovery

    if (joint.role === 'root' || joint.role === 'torso') {
      out[joint.partName] = {
        pos: [0, Math.max(0, strike) * 0.02, strike * 0.08],
        rotDeg: [strike * 14, 0, 0]
      }
    } else if (joint.role === 'rightArm' || joint.role === 'leftArm') {
      out[joint.partName] = {
        pos: [0, 0, strike * 0.05],
        rotDeg: [-strike * 45, 0, 0]
      }
    } else if (joint.role === 'head') {
      out[joint.partName] = { pos: [0, 0, 0], rotDeg: [strike * 10, 0, 0] }
    } else if (joint.role === 'wing') {
      out[joint.partName] = { pos: [0, 0, 0], rotDeg: [0, 0, strike * 26] }
    } else {
      out[joint.partName] = { pos: [0, 0, 0], rotDeg: [strike * 12, 0, 0] }
    }
  }

  return out
}
