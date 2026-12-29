import { describe, expect, it } from 'vitest'
import {
  RIG_ANIMATION_CLIPS,
  RIG_PRESETS,
  buildRigJoints,
  sampleRigAnimation
} from '../../src/shared/rigPresets'

describe('rigPresets', () => {
  it('builds role-mapped joints for all non-none presets and empty for none', () => {
    const parts = ['Torso', 'Head', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg', 'Tail', 'WingL']
    expect(buildRigJoints(parts, 'none')).toEqual([])

    for (const preset of RIG_PRESETS) {
      if (preset === 'none') continue
      const joints = buildRigJoints(parts, preset)
      expect(joints).toHaveLength(parts.length)
      expect(joints[0].parentPartName).toBeNull()
      expect(joints.find((j) => j.partName === 'Head')?.role).toBe('head')
      expect(joints.find((j) => j.partName === 'LeftArm')?.role).toBe('leftArm')
      expect(joints.find((j) => j.partName === 'Tail')?.role).toBe('tail')
    }
  })

  it('samples deterministic animation deltas across idle, walk, attack, and none', () => {
    const joints = buildRigJoints(['Torso', 'Head', 'LeftArm', 'RightArm'], 'biped-simple')
    expect(sampleRigAnimation(joints, 'none', 0.5)).toEqual({})

    for (const clip of RIG_ANIMATION_CLIPS) {
      if (clip === 'none') continue
      const sampleA = sampleRigAnimation(joints, clip, 0.35)
      const sampleA2 = sampleRigAnimation(joints, clip, 0.35)
      expect(sampleA).toEqual(sampleA2)
      expect(Object.keys(sampleA)).toHaveLength(joints.length)
    }

    const attackMid = sampleRigAnimation(joints, 'attack', 0.58)
    expect(Math.abs(attackMid.RightArm.rotDeg[0])).toBeGreaterThan(1)
  })
})
