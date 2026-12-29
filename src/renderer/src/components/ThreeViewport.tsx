import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { RobloxCollisionFidelity } from '@shared/contracts'
import { ROBLUE_THEME_TOKENS, type ThemeMode } from '@shared/themeTokens'
import {
  buildRigJoints,
  sampleRigAnimation,
  type AssetAnimationClip,
  type AssetRigPreset,
  type RigJointDef
} from '@shared/rigPresets'
import { getDocumentThemeMode, useResolvedThemeMode } from '../lib/theme'

export type ViewportMode = 'shaded' | 'wireframe' | 'clay' | 'normals' | 'uv'
export type ViewportLighting = 'studio' | 'daylight' | 'sunset' | 'dark'
export type ViewportCameraPreset = 'iso' | 'front' | 'side' | 'top' | 'reset'

export interface ThreeViewportHandle {
  setCameraPreset: (preset: ViewportCameraPreset) => void
  captureThumbnail: () => string | null
  captureAngles: (
    presets?: ViewportCameraPreset[],
    options?: { includeDummy?: boolean }
  ) => Record<string, string>
}

interface ThreeViewportProps {
  glbBytes: Uint8Array | null
  mode: ViewportMode
  lighting: ViewportLighting
  showGrid: boolean
  showDummy: boolean
  showBounds: boolean
  showCollision: boolean
  collisionFidelity: RobloxCollisionFidelity
  turntable: boolean
  rigPreset?: AssetRigPreset
  animationClip?: AssetAnimationClip
  emptyLabel?: string
}

const STUD_METERS = 0.28

function createUvCheckerTexture(themeMode: ThemeMode): THREE.CanvasTexture {
  const viewportTokens = ROBLUE_THEME_TOKENS[themeMode].viewport
  const size = 256
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const cells = 8
    const step = size / cells
    for (let y = 0; y < cells; y += 1) {
      for (let x = 0; x < cells; x += 1) {
        const even = (x + y) % 2 === 0
        ctx.fillStyle = even ? viewportTokens.uvCheckerLight : viewportTokens.uvCheckerDark
        ctx.fillRect(x * step, y * step, step, step)
      }
    }
    ctx.strokeStyle = viewportTokens.uvCheckerBorder
    ctx.lineWidth = 4
    ctx.strokeRect(2, 2, size - 4, size - 4)
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function buildR15Dummy(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'RobloxR15Reference'
  const s = STUD_METERS
  const mat = new THREE.MeshStandardMaterial({
    color: 0x7d8799,
    roughness: 0.72,
    metalness: 0.05,
    transparent: true,
    opacity: 0.58
  })
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x5c6678,
    roughness: 0.72,
    metalness: 0.05,
    transparent: true,
    opacity: 0.58
  })

  const addBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    m: THREE.Material = mat
  ): void => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w * s, h * s, d * s), m)
    mesh.position.set(x * s, y * s, z * s)
    group.add(mesh)
  }

  // R15 approximate proportions totaling ~5.5 studs height
  addBox(0.95, 1.0, 0.95, -0.5, 0.5, 0, accentMat) // left lower leg
  addBox(0.95, 1.0, 0.95, 0.5, 0.5, 0, accentMat) // right lower leg
  addBox(0.98, 1.0, 0.98, -0.5, 1.5, 0, accentMat) // left upper leg
  addBox(0.98, 1.0, 0.98, 0.5, 1.5, 0, accentMat) // right upper leg
  addBox(2.0, 0.55, 1.0, 0, 2.275, 0) // lower torso
  addBox(2.0, 1.45, 1.0, 0, 3.275, 0) // upper torso
  addBox(0.9, 1.9, 0.9, -1.5, 3.05, 0, accentMat) // left arm
  addBox(0.9, 1.9, 0.9, 1.5, 3.05, 0, accentMat) // right arm
  addBox(1.2, 1.2, 1.2, 0, 4.65, 0) // head (~5.25-5.5 studs total with bevel feel)

  return group
}

function disposeObject3D(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      child.geometry?.dispose()
      const mat = child.material
      if (Array.isArray(mat)) {
        for (const item of mat) {
          item.dispose()
        }
      } else if (mat) {
        mat.dispose()
      }
    }
  })
}

export const ThreeViewport = forwardRef<ThreeViewportHandle, ThreeViewportProps>(
  function ThreeViewport(
    {
      glbBytes,
      mode,
      lighting,
      showGrid,
      showDummy,
      showBounds,
      showCollision,
      collisionFidelity,
      turntable,
      rigPreset = 'none',
      animationClip = 'none',
      emptyLabel = 'Select, import, or generate a 3D asset to preview it here.'
    },
    ref
  ): React.JSX.Element {
    const containerRef = useRef<HTMLDivElement>(null)
    const resolvedTheme = useResolvedThemeMode()
    const resolvedThemeRef = useRef<ThemeMode>(resolvedTheme)
    resolvedThemeRef.current = resolvedTheme
    const [contextLost, setContextLost] = useState(false)
    const [webglUnavailable, setWebglUnavailable] = useState(false)
    const [loadError, setLoadError] = useState<string | null>(null)

    const stateRef = useRef<{
      renderer: THREE.WebGLRenderer
      scene: THREE.Scene
      camera: THREE.PerspectiveCamera
      controls: OrbitControls
      pmrem: THREE.PMREMGenerator
      envTarget: THREE.WebGLRenderTarget
      hemiLight: THREE.HemisphereLight
      keyLight: THREE.DirectionalLight
      rimLight: THREE.DirectionalLight
      gridGroup: THREE.Group
      modelRoot: THREE.Group
      dummyGroup: THREE.Group
      boundsGroup: THREE.Group
      collisionGroup: THREE.Group
      wireframeGroup: THREE.Group
      uvChecker: THREE.CanvasTexture
      clayMat: THREE.MeshStandardMaterial
      normalMat: THREE.MeshNormalMaterial
      uvMat: THREE.MeshStandardMaterial
      originalMaterials: Map<THREE.Mesh, THREE.Material | THREE.Material[]>
      meshRestPoses: Map<THREE.Mesh, { pos: THREE.Vector3; rot: THREE.Euler; name: string }>
      rigPreset: AssetRigPreset
      animationClip: AssetAnimationClip
      rigJoints: RigJointDef[]
      animStartedAt: number
      modelBox: THREE.Box3
      turntable: boolean
      frameId: number | null
      resizeObserver: ResizeObserver
    } | null>(null)

    const applyCameraPreset = (preset: ViewportCameraPreset): void => {
      const s = stateRef.current
      if (!s) return
      const box = s.modelBox
      const size = new THREE.Vector3()
      const center = new THREE.Vector3()
      if (box.isEmpty()) {
        size.set(1.2, 1.2, 1.2)
        center.set(0, 0.5, 0)
      } else {
        box.getSize(size)
        box.getCenter(center)
      }
      const radius = Math.max(size.x, size.y, size.z, 0.5) * 0.65
      const fovRad = (s.camera.fov * Math.PI) / 180
      const dist = (radius / Math.sin(fovRad * 0.5)) * 1.45

      const dir = new THREE.Vector3(1, 0.72, 1).normalize()
      if (preset === 'front') dir.set(0, 0.16, 1).normalize()
      else if (preset === 'side') dir.set(1, 0.16, 0).normalize()
      else if (preset === 'top') dir.set(0.01, 1, 0.08).normalize()

      s.controls.target.copy(center)
      s.camera.position.copy(center).addScaledVector(dir, dist)
      s.camera.near = Math.max(0.01, dist * 0.005)
      s.camera.far = Math.max(80, dist * 30)
      s.camera.updateProjectionMatrix()
      s.controls.update()
      s.renderer.render(s.scene, s.camera)
    }

    useImperativeHandle(ref, () => ({
      setCameraPreset: (preset) => applyCameraPreset(preset),
      captureThumbnail: () => {
        const s = stateRef.current
        if (!s || contextLost) return null
        try {
          s.renderer.render(s.scene, s.camera)
          const src = s.renderer.domElement
          const w = 320
          const h = 240
          const off = document.createElement('canvas')
          off.width = w
          off.height = h
          const ctx = off.getContext('2d')
          if (!ctx) return null
          ctx.fillStyle = ROBLUE_THEME_TOKENS[resolvedThemeRef.current].viewport.thumbnailBg
          ctx.fillRect(0, 0, w, h)
          const scale = Math.max(w / src.width, h / src.height)
          const sw = w / scale
          const sh = h / scale
          const sx = (src.width - sw) * 0.5
          const sy = (src.height - sh) * 0.5
          ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h)
          return off.toDataURL('image/png')
        } catch {
          return null
        }
      },
      captureAngles: (presets = ['iso', 'front', 'side'], options) => {
        const s = stateRef.current
        const output: Record<string, string> = {}
        if (!s || contextLost) return output
        const prevPos = s.camera.position.clone()
        const prevTarget = s.controls.target.clone()
        const prevNear = s.camera.near
        const prevFar = s.camera.far
        const prevDummy = s.dummyGroup.visible
        try {
          if (options?.includeDummy !== undefined) {
            s.dummyGroup.visible = options.includeDummy
          }
          const src = s.renderer.domElement
          const w = 512
          const h = 384
          for (const preset of presets) {
            applyCameraPreset(preset)
            const off = document.createElement('canvas')
            off.width = w
            off.height = h
            const ctx2d = off.getContext('2d')
            if (!ctx2d) continue
            ctx2d.fillStyle = ROBLUE_THEME_TOKENS[resolvedThemeRef.current].viewport.thumbnailBg
            ctx2d.fillRect(0, 0, w, h)
            const scale = Math.max(w / src.width, h / src.height)
            const sw = w / scale
            const sh = h / scale
            const sx = (src.width - sw) * 0.5
            const sy = (src.height - sh) * 0.5
            ctx2d.drawImage(src, sx, sy, sw, sh, 0, 0, w, h)
            output[preset] = off.toDataURL('image/png')
          }
        } finally {
          s.dummyGroup.visible = prevDummy
          s.camera.position.copy(prevPos)
          s.controls.target.copy(prevTarget)
          s.camera.near = prevNear
          s.camera.far = prevFar
          s.camera.updateProjectionMatrix()
          s.controls.update()
          s.renderer.render(s.scene, s.camera)
        }
        return output
      }
    }))

    // Initialize Three.js scene once.
    useEffect(() => {
      const container = containerRef.current
      if (!container) return

      let renderer: THREE.WebGLRenderer
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: false,
          preserveDrawingBuffer: true
        })
      } catch {
        setWebglUnavailable(true)
        return
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.08
      renderer.domElement.className = 'assets-viewport__canvas'
      container.innerHTML = ''
      container.appendChild(renderer.domElement)

      const onLost = (event: Event): void => {
        event.preventDefault()
        setContextLost(true)
      }
      const onRestored = (): void => {
        setContextLost(false)
      }
      renderer.domElement.addEventListener('webglcontextlost', onLost)
      renderer.domElement.addEventListener('webglcontextrestored', onRestored)

      const initialTheme = getDocumentThemeMode()
      const initialTokens = ROBLUE_THEME_TOKENS[initialTheme].viewport
      const scene = new THREE.Scene()
      scene.background = new THREE.Color(initialTokens.studioBg)

      const pmrem = new THREE.PMREMGenerator(renderer)
      const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04)
      scene.environment = envTarget.texture

      const width = Math.max(1, container.clientWidth)
      const height = Math.max(1, container.clientHeight)
      renderer.setSize(width, height)

      const camera = new THREE.PerspectiveCamera(42, width / height, 0.02, 120)
      camera.position.set(2.4, 1.8, 2.6)

      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = true
      controls.dampingFactor = 0.08
      controls.target.set(0, 0.45, 0)
      controls.update()

      const hemiLight = new THREE.HemisphereLight(0xdce6f5, 0x262930, 0.9)
      scene.add(hemiLight)

      const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.1)
      keyLight.position.set(4, 7, 5)
      scene.add(keyLight)

      const rimLight = new THREE.DirectionalLight(0x88b4e8, 0.75)
      rimLight.position.set(-4, 3, -4)
      scene.add(rimLight)

      // Roblox Stud-calibrated floor grid (1 grid cell = 1 stud = 0.28m)
      const gridGroup = new THREE.Group()
      const fineGrid = new THREE.GridHelper(
        20 * STUD_METERS,
        20,
        0x4c5464,
        0x222630
      )
      gridGroup.add(fineGrid)
      const axes = new THREE.AxesHelper(2 * STUD_METERS)
      axes.position.y = 0.002
      gridGroup.add(axes)
      scene.add(gridGroup)

      const modelRoot = new THREE.Group()
      scene.add(modelRoot)

      const dummyGroup = buildR15Dummy()
      dummyGroup.visible = showDummy
      scene.add(dummyGroup)

      const boundsGroup = new THREE.Group()
      scene.add(boundsGroup)

      const collisionGroup = new THREE.Group()
      scene.add(collisionGroup)

      const wireframeGroup = new THREE.Group()
      scene.add(wireframeGroup)

      const uvChecker = createUvCheckerTexture(initialTheme)
      const clayMat = new THREE.MeshStandardMaterial({
        color: 0xc8ccd4,
        roughness: 0.78,
        metalness: 0.04
      })
      const normalMat = new THREE.MeshNormalMaterial({
        side: THREE.DoubleSide
      })
      const uvMat = new THREE.MeshStandardMaterial({
        map: uvChecker,
        roughness: 0.65,
        metalness: 0.02
      })

      const resizeObserver = new ResizeObserver(() => {
        const w = Math.max(1, container.clientWidth)
        const h = Math.max(1, container.clientHeight)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h)
      })
      resizeObserver.observe(container)

      const ctx = {
        renderer,
        scene,
        camera,
        controls,
        pmrem,
        envTarget,
        hemiLight,
        keyLight,
        rimLight,
        gridGroup,
        modelRoot,
        dummyGroup,
        boundsGroup,
        collisionGroup,
        wireframeGroup,
        uvChecker,
        clayMat,
        normalMat,
        uvMat,
        originalMaterials: new Map<THREE.Mesh, THREE.Material | THREE.Material[]>(),
        meshRestPoses: new Map<
          THREE.Mesh,
          { pos: THREE.Vector3; rot: THREE.Euler; name: string }
        >(),
        rigPreset,
        animationClip,
        rigJoints: [] as RigJointDef[],
        animStartedAt: performance.now(),
        modelBox: new THREE.Box3(),
        turntable,
        frameId: null as number | null,
        resizeObserver
      }
      stateRef.current = ctx

      const animate = (): void => {
        ctx.frameId = window.requestAnimationFrame(animate)
        if (ctx.turntable && ctx.modelRoot.children.length > 0) {
          ctx.modelRoot.rotation.y += 0.008
          ctx.wireframeGroup.rotation.y = ctx.modelRoot.rotation.y
        }
        if (ctx.rigPreset !== 'none' && ctx.animationClip !== 'none' && ctx.rigJoints.length > 0) {
          const elapsedSec = (performance.now() - ctx.animStartedAt) / 1000
          const deltas = sampleRigAnimation(ctx.rigJoints, ctx.animationClip, elapsedSec)
          for (const [mesh, rest] of ctx.meshRestPoses.entries()) {
            const delta = deltas[rest.name]
            if (!delta) continue
            mesh.position.set(
              rest.pos.x + delta.pos[0] * STUD_METERS,
              rest.pos.y + delta.pos[1] * STUD_METERS,
              rest.pos.z + delta.pos[2] * STUD_METERS
            )
            mesh.rotation.set(
              rest.rot.x + (delta.rotDeg[0] * Math.PI) / 180,
              rest.rot.y + (delta.rotDeg[1] * Math.PI) / 180,
              rest.rot.z + (delta.rotDeg[2] * Math.PI) / 180
            )
          }
        }
        ctx.controls.update()
        ctx.renderer.render(ctx.scene, ctx.camera)
      }
      animate()

      return () => {
        if (ctx.frameId !== null) window.cancelAnimationFrame(ctx.frameId)
        resizeObserver.disconnect()
        renderer.domElement.removeEventListener('webglcontextlost', onLost)
        renderer.domElement.removeEventListener('webglcontextrestored', onRestored)
        controls.dispose()
        disposeObject3D(modelRoot)
        disposeObject3D(dummyGroup)
        disposeObject3D(boundsGroup)
        disposeObject3D(collisionGroup)
        disposeObject3D(wireframeGroup)
        uvChecker.dispose()
        clayMat.dispose()
        normalMat.dispose()
        uvMat.dispose()
        envTarget.dispose()
        pmrem.dispose()
        renderer.dispose()
        stateRef.current = null
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Sync simple flags
    useEffect(() => {
      const s = stateRef.current
      if (!s) return
      s.turntable = turntable
      if (!turntable) {
        s.modelRoot.rotation.y = 0
        s.wireframeGroup.rotation.y = 0
      }
      s.gridGroup.visible = showGrid
      s.dummyGroup.visible = showDummy
      s.boundsGroup.visible = showBounds
      s.collisionGroup.visible = showCollision
    }, [showGrid, showDummy, showBounds, showCollision, turntable])

    // Sync rig preset & procedural animation clip
    useEffect(() => {
      const s = stateRef.current
      if (!s) return
      s.rigPreset = rigPreset
      s.animationClip = animationClip
      s.animStartedAt = performance.now()
      const partNames = [...s.meshRestPoses.values()].map((entry) => entry.name)
      s.rigJoints = buildRigJoints(partNames, rigPreset)
      if (rigPreset === 'none' || animationClip === 'none') {
        for (const [mesh, rest] of s.meshRestPoses.entries()) {
          mesh.position.copy(rest.pos)
          mesh.rotation.copy(rest.rot)
        }
      }
    }, [rigPreset, animationClip, glbBytes])

    // Sync lighting preset
    useEffect(() => {
      const s = stateRef.current
      if (!s) return
      const vt = ROBLUE_THEME_TOKENS[resolvedTheme].viewport
      if (lighting === 'daylight') {
        s.scene.background = new THREE.Color(vt.daylightBg)
        s.hemiLight.color.set(0xffffff)
        s.hemiLight.groundColor.set(0x525a66)
        s.hemiLight.intensity = 1.25
        s.keyLight.color.set(0xfffbe8)
        s.keyLight.intensity = 2.6
        s.keyLight.position.set(5, 9, 4)
        s.rimLight.color.set(0x9ac5ff)
        s.rimLight.intensity = 0.7
        s.renderer.toneMappingExposure = 1.15
      } else if (lighting === 'sunset') {
        s.scene.background = new THREE.Color(vt.sunsetBg)
        s.hemiLight.color.set(0xf5c39c)
        s.hemiLight.groundColor.set(0x282130)
        s.hemiLight.intensity = 0.85
        s.keyLight.color.set(0xffa963)
        s.keyLight.intensity = 2.7
        s.keyLight.position.set(-5, 3, 5)
        s.rimLight.color.set(0x7490d8)
        s.rimLight.intensity = 1.1
        s.renderer.toneMappingExposure = 1.1
      } else if (lighting === 'dark') {
        s.scene.background = new THREE.Color(vt.darkBg)
        s.hemiLight.color.set(0x9cb0cc)
        s.hemiLight.groundColor.set(0x111318)
        s.hemiLight.intensity = 0.45
        s.keyLight.color.set(0xf0f4ff)
        s.keyLight.intensity = 1.65
        s.keyLight.position.set(4, 5, 4)
        s.rimLight.color.set(vt.rimDarkHex)
        s.rimLight.intensity = 1.4
        s.renderer.toneMappingExposure = 1.0
      } else {
        s.scene.background = new THREE.Color(vt.studioBg)
        s.hemiLight.color.set(0xdce6f5)
        s.hemiLight.groundColor.set(0x262930)
        s.hemiLight.intensity = 0.9
        s.keyLight.color.set(0xfff4e0)
        s.keyLight.intensity = 2.1
        s.keyLight.position.set(4, 7, 5)
        s.rimLight.color.set(0x88b4e8)
        s.rimLight.intensity = 0.75
        s.renderer.toneMappingExposure = 1.08
      }
    }, [lighting, resolvedTheme])

    // Sync wireframe, bounds helper, and UV checker colors on theme switch
    useEffect(() => {
      const s = stateRef.current
      if (!s) return
      const vt = ROBLUE_THEME_TOKENS[resolvedTheme].viewport
      s.wireframeGroup.traverse((child) => {
        if (child instanceof THREE.LineSegments && child.material instanceof THREE.LineBasicMaterial) {
          child.material.color.setHex(vt.wireframeHex)
        }
      })
      s.boundsGroup.traverse((child) => {
        if (child instanceof THREE.Box3Helper && child.material instanceof THREE.LineBasicMaterial) {
          child.material.color.setHex(vt.boundsHex)
        }
      })
      const nextUv = createUvCheckerTexture(resolvedTheme)
      s.uvChecker.dispose()
      s.uvChecker = nextUv
      s.uvMat.map = nextUv
      s.uvMat.needsUpdate = true
    }, [resolvedTheme])

    // Helper to apply view mode materials & wireframe overlay
    const applyMode = (nextMode: ViewportMode): void => {
      const s = stateRef.current
      if (!s) return
      s.wireframeGroup.visible = nextMode === 'wireframe'
      s.modelRoot.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        const orig = s.originalMaterials.get(child)
        if (!orig) return
        if (nextMode === 'clay') child.material = s.clayMat
        else if (nextMode === 'normals') child.material = s.normalMat
        else if (nextMode === 'uv') child.material = s.uvMat
        else child.material = orig
      })
    }

    useEffect(() => {
      applyMode(mode)
    }, [mode])

    // Rebuild collision wireframe when fidelity changes
    useEffect(() => {
      const s = stateRef.current
      if (!s) return
      while (s.collisionGroup.children.length > 0) {
        const c = s.collisionGroup.children[0]
        s.collisionGroup.remove(c)
        disposeObject3D(c)
      }
      if (s.modelBox.isEmpty()) return
      const size = new THREE.Vector3()
      const center = new THREE.Vector3()
      s.modelBox.getSize(size)
      s.modelBox.getCenter(center)
      const vt = ROBLUE_THEME_TOKENS[resolvedTheme].viewport
      const color =
        collisionFidelity === 'Box'
          ? vt.collisionBoxHex
          : collisionFidelity === 'Hull'
            ? vt.collisionHullHex
            : vt.collisionDefaultHex
      const boxGeo = new THREE.BoxGeometry(
        Math.max(0.02, size.x),
        Math.max(0.02, size.y),
        Math.max(0.02, size.z)
      )
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeo),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.72 })
      )
      edges.position.copy(center)
      boxGeo.dispose()
      s.collisionGroup.add(edges)
      s.collisionGroup.visible = showCollision
    }, [collisionFidelity, showCollision, glbBytes, resolvedTheme])

    // Parse and display GLB binary payload
    useEffect(() => {
      const s = stateRef.current
      if (!s) return

      setLoadError(null)
      s.originalMaterials.clear()
      s.meshRestPoses.clear()
      s.rigJoints = []
      for (const group of [s.modelRoot, s.boundsGroup, s.wireframeGroup]) {
        while (group.children.length > 0) {
          const child = group.children[0]
          group.remove(child)
          disposeObject3D(child)
        }
      }
      s.modelBox.makeEmpty()
      s.modelRoot.rotation.y = 0
      s.wireframeGroup.rotation.y = 0

      if (!glbBytes || glbBytes.byteLength === 0) {
        return
      }

      let cancelled = false
      const loader = new GLTFLoader()
      const bufferCopy = glbBytes.slice().buffer

      loader.parse(
        bufferCopy,
        '',
        (gltf) => {
          if (cancelled || !stateRef.current) {
            disposeObject3D(gltf.scene)
            return
          }
          const st = stateRef.current
          st.modelRoot.add(gltf.scene)

          gltf.scene.updateMatrixWorld(true)
          const vt = ROBLUE_THEME_TOKENS[resolvedThemeRef.current].viewport
          const wireMat = new THREE.LineBasicMaterial({
            color: vt.wireframeHex,
            transparent: true,
            opacity: 0.48
          })

          gltf.scene.traverse((child) => {
            if (child instanceof THREE.Mesh) {
              st.originalMaterials.set(child, child.material)
              const partName = (child.name || child.parent?.name || `Part${st.meshRestPoses.size + 1}`).trim()
              st.meshRestPoses.set(child, {
                pos: child.position.clone(),
                rot: child.rotation.clone(),
                name: partName
              })
              const wire = new THREE.LineSegments(
                new THREE.WireframeGeometry(child.geometry),
                wireMat.clone()
              )
              wire.applyMatrix4(child.matrixWorld)
              st.wireframeGroup.add(wire)
            }
          })
          st.rigJoints = buildRigJoints(
            [...st.meshRestPoses.values()].map((entry) => entry.name),
            st.rigPreset
          )
          wireMat.dispose()

          st.modelBox.setFromObject(gltf.scene)
          if (!st.modelBox.isEmpty()) {
            const boxHelper = new THREE.Box3Helper(
              st.modelBox,
              new THREE.Color(vt.boundsHex)
            )
            st.boundsGroup.add(boxHelper)
            const size = new THREE.Vector3()
            st.modelBox.getSize(size)
            // Position R15 dummy neatly beside the asset
            st.dummyGroup.position.set(size.x * 0.5 + 2.4 * STUD_METERS, 0, 0)
          }

          applyMode(mode)
          st.boundsGroup.visible = showBounds
          st.dummyGroup.visible = showDummy
          st.collisionGroup.visible = showCollision
          applyCameraPreset('iso')
        },
        (err) => {
          if (!cancelled) {
            setLoadError(
              err instanceof Error ? err.message : 'Could not parse 3D model binary.'
            )
          }
        }
      )

      return () => {
        cancelled = true
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [glbBytes])

    if (webglUnavailable) {
      return (
        <div className="assets-viewport assets-viewport--fallback">
          <p>WebGL is unavailable in this environment. Validation and export remain available.</p>
        </div>
      )
    }

    return (
      <div className="assets-viewport" data-testid="assets-viewport">
        <div ref={containerRef} className="assets-viewport__host" />
        {!glbBytes && !loadError ? (
          <div className="assets-viewport__empty">{emptyLabel}</div>
        ) : null}
        {contextLost ? (
          <div className="assets-viewport__empty">
            WebGL context lost — waiting for GPU recovery…
          </div>
        ) : null}
        {loadError ? (
          <div className="assets-viewport__empty assets-viewport__empty--error">
            {loadError}
          </div>
        ) : null}
      </div>
    )
  }
)
