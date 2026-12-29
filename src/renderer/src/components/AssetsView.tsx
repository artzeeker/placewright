import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ROBLOX_ASSET_PROFILES,
  ROBLOX_COLLISION_FIDELITIES,
  ROBLOX_RENDER_FIDELITIES,
  type AgentDetection,
  type AgentId,
  type AssetAnimationClip,
  type AssetEditParams,
  type AssetGenerationEvent,
  type AssetLodReport,
  type AssetMaxTextureSize,
  type AssetPivotMode,
  type AssetRigPreset,
  type AssetShadingMode,
  type AssetStylePreset,
  type AssetTemplateSummary,
  type AssetUploadEvent,
  type AssetUploadRouteStatus,
  type FeatureAgentConfig,
  type ProceduralParamValues,
  type Project,
  type ProjectAssetBudgetSummary,
  type ProjectAssetDetail,
  type ProjectAssetSummary,
  type RobloxAssetProfile,
  type RobloxCollisionFidelity,
  type RobloxRenderFidelity,
  type StudioAssetInsertCapabilities
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import { useConfirmDialog } from './ConfirmDialog'
import { AgentModelPicker } from './AgentModelPicker'
import {
  ThreeViewport,
  type ThreeViewportHandle,
  type ViewportCameraPreset,
  type ViewportLighting,
  type ViewportMode
} from './ThreeViewport'
import { convertFbxBufferToGlb } from '../lib/fbxConverter'
import { CreatorStoreTab } from './CreatorStoreTab'
import { ThumbnailTesterModal } from './ThumbnailTesterModal'
import '../styles/assets-workspace.css'

interface AssetsViewProps {
  project: Project | null
  activeAgent: AgentDetection | null
  agents?: AgentDetection[]
  activeAgentId?: AgentId
  featureAgentConfig?: FeatureAgentConfig
  defaultModelByAgent?: Record<string, string>
  defaultEffortByAgent?: Record<string, string>
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
  onGoProjects: () => void
  onGoSettings: () => void
  onSendToChat?: (draftText: string) => void
}

type InspectorTab = 'session' | 'check' | 'params' | 'adjust' | 'export'

const QUICK_REFINE_CHIPS = [
  'Add more detail',
  'Lower triangles',
  'Richer PBR colors',
  'Adjust proportions'
] as const

const PROFILE_LABELS: Record<RobloxAssetProfile, string> = {
  prop: 'Prop / Environment',
  hero: 'Hero / Multi-Part',
  tool: 'Tool / Weapon',
  ugc: 'UGC Accessory',
  avatar: 'Rigged Avatar'
}

const STYLE_LABELS: Record<AssetStylePreset, string> = {
  'low-poly': 'Low-Poly',
  'pbr-stylized': 'PBR Stylized',
  voxel: 'Voxel / Blocky',
  realistic: 'Realistic PBR'
}

const DEFAULT_EDITS: AssetEditParams = {
  targetHeightStuds: null,
  scaleMultiplier: 1,
  rotationDeg: { x: 0, y: 0, z: 0 },
  pivotMode: 'bottom-center',
  decimateRatio: 1,
  shading: 'preserve',
  albedoTint: '#ffffff',
  brightness: 1,
  saturation: 1,
  roughnessScale: 1,
  metalnessScale: 1,
  maxTextureSize: 0,
  doubleSided: false,
  hiddenNodeNames: []
}

function statusTone(status: 'ready' | 'warning' | 'blocked'): Tone {
  if (status === 'ready') return 'success'
  if (status === 'blocked') return 'danger'
  return 'warning'
}

function statusLabel(status: 'ready' | 'warning' | 'blocked'): string {
  if (status === 'ready') return 'Game-Ready'
  if (status === 'blocked') return 'Blocked'
  return 'Needs Tuning'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function toMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

export function AssetsView({
  project,
  activeAgent,
  agents = [],
  activeAgentId,
  featureAgentConfig,
  defaultModelByAgent,
  defaultEffortByAgent,
  onSetFeatureAgent,
  onGoProjects,
  onGoSettings,
  onSendToChat
}: AssetsViewProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const viewportRef = useRef<ThreeViewportHandle>(null)
  const sessionEndRef = useRef<HTMLDivElement>(null)
  const { confirm, dialog: confirmDialog } = useConfirmDialog()

  const effectiveAgents = useMemo(
    () => (agents.length > 0 ? agents : activeAgent ? [activeAgent] : []),
    [agents, activeAgent]
  )
  const assetAgentId: AgentId =
    featureAgentConfig?.agentId ?? activeAgentId ?? activeAgent?.id ?? ''
  const assetModelId: string | null =
    featureAgentConfig?.modelId ??
    (assetAgentId ? (defaultModelByAgent?.[assetAgentId] ?? null) : null)
  const assetEffort: string | null =
    featureAgentConfig?.effort ??
    (assetAgentId ? (defaultEffortByAgent?.[assetAgentId] ?? null) : null)
  const assetAgent =
    effectiveAgents.find((a) => a.id === assetAgentId) ?? activeAgent
  const assetAgentReady = assetAgent?.status === 'ready'

  const handleSetAssetAgent = (
    nextAgentId: AgentId | null,
    nextModelId: string | null,
    nextEffort?: string | null
  ): void => {
    onSetFeatureAgent?.({
      agentId: nextAgentId,
      modelId: nextModelId,
      effort: nextEffort ?? null
    })
  }

  const [assets, setAssets] = useState<ProjectAssetSummary[]>([])
  const [workspaceMode, setWorkspaceMode] = useState<'forge' | 'store'>('forge')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ProjectAssetDetail | null>(null)
  const [modelBytes, setModelBytes] = useState<Uint8Array | null>(null)
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null)
  const [compareSource, setCompareSource] = useState(false)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Generator state
  const [prompt, setPrompt] = useState('')
  const [genStyle, setGenStyle] = useState<AssetStylePreset>('pbr-stylized')
  const [genProfile, setGenProfile] = useState<RobloxAssetProfile>('prop')
  const [genHeight, setGenHeight] = useState('4')
  const [genEvent, setGenEvent] = useState<AssetGenerationEvent | null>(null)
  const [refineInput, setRefineInput] = useState('')

  // Templates & Code modal
  const [templates, setTemplates] = useState<AssetTemplateSummary[]>([])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [thumbTesterOpen, setThumbTesterOpen] = useState(false)
  const [thumbTesterImage, setThumbTesterImage] = useState<string | null>(null)
  const [codeModalOpen, setCodeModalOpen] = useState(false)
  const [codeDraft, setCodeDraft] = useState('')

  // Drag & drop import
  const [dragOver, setDragOver] = useState(false)

  // Viewport options
  const [viewMode, setViewMode] = useState<ViewportMode>('shaded')
  const [lighting, setLighting] = useState<ViewportLighting>('studio')
  const [showGrid, setShowGrid] = useState(true)
  const [showDummy, setShowDummy] = useState(true)
  const [showBounds, setShowBounds] = useState(false)
  const [showCollision, setShowCollision] = useState(false)
  const [turntable, setTurntable] = useState(false)
  const [animClip, setAnimClip] = useState<AssetAnimationClip>('none')
  const [critiquing, setCritiquing] = useState(false)

  // Inspector state
  const [tab, setTab] = useState<InspectorTab>('check')
  const [paramDraft, setParamDraft] = useState<ProceduralParamValues>({})
  const [editDraft, setEditDraft] = useState<AssetEditParams>(DEFAULT_EDITS)
  const [editHistory, setEditHistory] = useState<AssetEditParams[]>([])
  const [editFuture, setEditFuture] = useState<AssetEditParams[]>([])
  const [robloxIdDraft, setRobloxIdDraft] = useState('')

  // Phase A4: MCP-First Upload, Live Insert, Auto-LOD, Budget
  const [uploadRoute, setUploadRoute] = useState<AssetUploadRouteStatus | null>(null)
  const [uploadEvent, setUploadEvent] = useState<AssetUploadEvent | null>(null)
  const [copiedFolderPath, setCopiedFolderPath] = useState(false)
  const [studioCaps, setStudioCaps] = useState<StudioAssetInsertCapabilities | null>(null)
  const [selectedStudioId, setSelectedStudioId] = useState('')
  const [insertParentPath, setInsertParentPath] = useState('game.Workspace')
  const [insertApplyPreset, setInsertApplyPreset] = useState(true)
  const [lodReport, setLodReport] = useState<AssetLodReport | null>(null)
  const [activeLod, setActiveLod] = useState<0 | 1 | 2>(0)
  const [lodBytesMap, setLodBytesMap] = useState<Partial<Record<1 | 2, Uint8Array>>>({})
  const [budgetOpen, setBudgetOpen] = useState(false)
  const [budget, setBudget] = useState<ProjectAssetBudgetSummary | null>(null)

  const paramTimerRef = useRef<number | null>(null)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId

  // Subscribe to AI generation & Open Cloud upload events
  useEffect(() => {
    const unsubGen = window.roblue.assets.onGenerationEvent((event) => {
      if (event.projectId === projectIdRef.current) {
        setGenEvent(event)
      }
    })
    const unsubUp = window.roblue.assets.onUploadEvent((event) => {
      if (event.projectId === projectIdRef.current) {
        setUploadEvent(event)
      }
    })
    return () => {
      unsubGen()
      unsubUp()
    }
  }, [])

  const refreshUploadRoute = useCallback(async (pid: string, assetId?: string): Promise<void> => {
    if (!pid) return
    try {
      const res = await window.roblue.assets.uploadRouteStatus(pid, assetId)
      if (res.ok && projectIdRef.current === pid) setUploadRoute(res.value)
    } catch {
      // Ignore transient status fetch failure.
    }
  }, [])

  const refreshStudioCaps = useCallback(async (pid: string): Promise<void> => {
    if (!pid) return
    try {
      const res = await window.roblue.assets.studioInsertCapabilities(pid)
      if (res.ok && projectIdRef.current === pid) {
        setStudioCaps(res.value)
        setSelectedStudioId((prev) =>
          prev && res.value.studios.some((s) => s.id === prev)
            ? prev
            : (res.value.studios[0]?.id ?? '')
        )
      }
    } catch {
      // Ignore transient failure.
    }
  }, [])

  useEffect(() => {
    if (projectId && projectExists) {
      void refreshUploadRoute(projectId, detail?.id)
    }
  }, [projectId, projectExists, detail?.id, refreshUploadRoute])

  useEffect(() => {
    if (tab === 'export' && projectId && projectExists) {
      void refreshUploadRoute(projectId, detail?.id)
      void refreshStudioCaps(projectId)
    }
  }, [tab, projectId, projectExists, detail?.id, refreshUploadRoute, refreshStudioCaps])

  useEffect(() => {
    if (tab === 'session') {
      sessionEndRef.current?.scrollIntoView({ block: 'end' })
    }
  }, [tab, detail?.id, detail?.sessionMessages.length])

  // Load templates once
  useEffect(() => {
    let cancelled = false
    void window.roblue.assets.templates().then((res) => {
      if (!cancelled && res.ok) setTemplates(res.value)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const loadAssets = useCallback(async (pid: string): Promise<ProjectAssetSummary[]> => {
    if (!pid) {
      setAssets([])
      return []
    }
    const res = await window.roblue.assets.list(pid)
    if (!res.ok) throw new Error(res.error)
    if (projectIdRef.current === pid) {
      setAssets(res.value)
    }
    return res.value
  }, [])

  const loadAssetDetail = useCallback(
    async (pid: string, assetId: string, captureMissingThumb = false): Promise<void> => {
      const [detailRes, modelRes] = await Promise.all([
        window.roblue.assets.get(pid, assetId),
        window.roblue.assets.readBinary(pid, assetId, 'model')
      ])
      if (projectIdRef.current !== pid) return
      if (!detailRes.ok) throw new Error(detailRes.error)
      if (!modelRes.ok) throw new Error(modelRes.error)

      const nextDetail = detailRes.value
      setDetail(nextDetail)
      setModelBytes(modelRes.value.bytes)
      setParamDraft(nextDetail.paramValues)
      setEditDraft(nextDetail.editParams)
      setRobloxIdDraft(nextDetail.robloxAssetId ?? '')
      setCodeDraft(nextDetail.generatorCode ?? '')
      setCompareSource(false)
      setSourceBytes(null)
      setLodReport(null)
      setActiveLod(0)
      setLodBytesMap({})

      if (nextDetail.hasSourceBackup) {
        void window.roblue.assets.readBinary(pid, assetId, 'source').then((sr) => {
          if (sr.ok && projectIdRef.current === pid) {
            setSourceBytes(sr.value.bytes)
          }
        })
      }

      if (captureMissingThumb && !nextDetail.thumbnailDataUrl) {
        window.setTimeout(() => {
          const snap = viewportRef.current?.captureThumbnail()
          if (snap) {
            void window.roblue.assets.saveThumbnail(pid, assetId, snap).then((saved) => {
              if (saved.ok && projectIdRef.current === pid) {
                setDetail(saved.value)
                void loadAssets(pid)
              }
            })
          }
        }, 420)
      }
    },
    [loadAssets]
  )

  // Initial load on project switch
  useEffect(() => {
    setSelectedId(null)
    setDetail(null)
    setModelBytes(null)
    setSourceBytes(null)
    setError(null)
    setNotice(null)
    setGenEvent(null)
    setEditHistory([])
    setEditFuture([])
    if (!projectId || !projectExists) {
      setAssets([])
      return
    }
    let cancelled = false
    setLoading(true)
    void loadAssets(projectId)
      .then((list) => {
        if (!cancelled && list.length > 0) {
          setSelectedId(list[0].id)
          return loadAssetDetail(projectId, list[0].id)
        }
        return undefined
      })
      .catch((err) => {
        if (!cancelled) setError(toMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, projectExists, loadAssets, loadAssetDetail])

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return assets
    return assets.filter(
      (a) => a.name.toLowerCase().includes(q) || a.slug.toLowerCase().includes(q)
    )
  }, [assets, search])

  const handleSelectAsset = async (assetId: string): Promise<void> => {
    if (!projectId || assetId === selectedId) return
    setSelectedId(assetId)
    setError(null)
    setNotice(null)
    setEditHistory([])
    setEditFuture([])
    try {
      await loadAssetDetail(projectId, assetId)
    } catch (err) {
      setError(toMessage(err))
    }
  }

  const finishNewAsset = async (created: ProjectAssetDetail, msg: string): Promise<void> => {
    setSelectedId(created.id)
    setEditHistory([])
    setEditFuture([])
    await loadAssets(projectId)
    await loadAssetDetail(projectId, created.id, true)
    setNotice(msg)
  }

  const handleCreateTemplate = async (templateId: string): Promise<void> => {
    if (!projectId || busy) return
    setTemplatesOpen(false)
    setError(null)
    setNotice(null)
    setBusy('template')
    try {
      const res = await window.roblue.assets.createFromTemplate(projectId, templateId)
      if (!res.ok) throw new Error(res.error)
      await finishNewAsset(
        res.value,
        `Created "${res.value.name}" (${res.value.totalTriangles.toLocaleString()} tris) and synced AssetCatalog.luau.`
      )
      setTab('params')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleImportPicked = async (): Promise<void> => {
    if (!projectId || busy) return
    setError(null)
    setNotice(null)
    try {
      const pickRes = await window.roblue.assets.pickImportFile()
      if (!pickRes.ok) throw new Error(pickRes.error)
      const filePath = pickRes.value
      if (!filePath) return
      setBusy('import')
      if (filePath.toLowerCase().endsWith('.fbx')) {
        throw new Error('For .fbx files, drag and drop the file directly onto the Assets viewport.')
      }
      const res = await window.roblue.assets.importFile(projectId, filePath, genProfile)
      if (!res.ok) throw new Error(res.error)
      await finishNewAsset(
        res.value,
        `Imported "${res.value.name}" — status: ${statusLabel(res.value.status)} (score ${res.value.score}).`
      )
      setTab('check')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleDroppedFile = async (file: File): Promise<void> => {
    if (!projectId || busy) return
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
    if (!['.glb', '.gltf', '.obj', '.fbx'].includes(ext)) {
      setError(`Unsupported file "${file.name}". Drop .glb, .gltf, .obj, or .fbx.`)
      return
    }
    setError(null)
    setNotice(null)
    setBusy('import')
    try {
      const buffer = await file.arrayBuffer()
      let bytes = new Uint8Array(buffer)
      const sourceFormat: 'glb' | 'gltf' | 'obj' | 'fbx' =
        ext === '.obj' ? 'obj' : ext === '.gltf' ? 'gltf' : ext === '.fbx' ? 'fbx' : 'glb'
      let fileName = file.name
      if (ext === '.fbx') {
        bytes = await convertFbxBufferToGlb(buffer)
        fileName = file.name.replace(/\.fbx$/i, '.glb')
      }
      const res = await window.roblue.assets.importBuffer({
        projectId,
        fileName,
        bytes,
        sourceFormat,
        profile: genProfile
      })
      if (!res.ok) throw new Error(res.error)
      await finishNewAsset(
        res.value,
        `Imported "${res.value.name}" — status: ${statusLabel(res.value.status)} (score ${res.value.score}).`
      )
      setTab('check')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleGenerate = async (): Promise<void> => {
    if (!projectId || busy || !prompt.trim()) return
    setError(null)
    setNotice(null)
    setBusy('generate')
    try {
      const hNum = Number(genHeight)
      const res = await window.roblue.assets.generate({
        projectId,
        prompt: prompt.trim(),
        style: genStyle,
        profile: genProfile,
        targetHeightStuds: Number.isFinite(hNum) && hNum > 0 ? hNum : undefined,
        agentId: assetAgentId || undefined,
        modelId: assetModelId,
        effort: assetEffort
      })
      if (!res.ok) throw new Error(res.error)
      const usedAgent =
        res.value.sessionMessages.at(-1)?.agentName ?? assetAgent?.name ?? 'AI agent'
      await finishNewAsset(
        res.value,
        `Generated "${res.value.name}" (${res.value.totalTriangles.toLocaleString()} tris) via ${usedAgent}.`
      )
      setTab('session')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleCancelGenerate = async (): Promise<void> => {
    await window.roblue.assets.cancelGenerate(genEvent?.jobId).catch(() => undefined)
  }

  const handleRefine = async (instructionOverride?: string): Promise<void> => {
    const instruction = (instructionOverride ?? refineInput).trim()
    if (!projectId || !detail || busy || !instruction) return
    setError(null)
    setNotice(null)
    setBusy('refine')
    setTab('session')
    try {
      const res = await window.roblue.assets.refine({
        projectId,
        assetId: detail.id,
        instruction,
        agentId: assetAgentId || undefined,
        modelId: assetModelId,
        effort: assetEffort
      })
      if (!res.ok) throw new Error(res.error)
      if (!instructionOverride) setRefineInput('')
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice(`Refined "${res.value.name}" — status: ${statusLabel(res.value.status)}.`)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleRestoreRevision = async (revisionId: string): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setNotice(null)
    setBusy('restore')
    try {
      const res = await window.roblue.assets.restoreRevision(
        projectId,
        detail.id,
        revisionId
      )
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice(
        `Restored "${res.value.name}" (${res.value.totalTriangles.toLocaleString()} tris).`
      )
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const commitParams = useCallback(
    async (assetId: string, nextValues: ProceduralParamValues): Promise<void> => {
      if (!projectIdRef.current) return
      const pid = projectIdRef.current
      try {
        const res = await window.roblue.assets.updateParams(pid, assetId, nextValues)
        if (!res.ok) throw new Error(res.error)
        if (projectIdRef.current === pid) {
          setDetail(res.value)
          const bin = await window.roblue.assets.readBinary(pid, assetId, 'model')
          if (bin.ok && projectIdRef.current === pid) {
            setModelBytes(bin.value.bytes)
          }
          void loadAssets(pid)
        }
      } catch (err) {
        setError(toMessage(err))
      }
    },
    [loadAssets]
  )

  const handleParamChange = (key: string, value: number | string | boolean): void => {
    if (!detail) return
    const next = { ...paramDraft, [key]: value }
    setParamDraft(next)
    if (paramTimerRef.current !== null) window.clearTimeout(paramTimerRef.current)
    const assetId = detail.id
    paramTimerRef.current = window.setTimeout(() => {
      void commitParams(assetId, next)
    }, 180)
  }

  const handleResetParams = async (): Promise<void> => {
    if (!detail) return
    const defaults: ProceduralParamValues = {}
    for (const f of detail.paramsSchema) defaults[f.key] = f.default
    setParamDraft(defaults)
    await commitParams(detail.id, defaults)
  }

  const handleSaveCode = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('code')
    try {
      const res = await window.roblue.assets.updateCode(projectId, detail.id, codeDraft)
      if (!res.ok) throw new Error(res.error)
      setCodeModalOpen(false)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice('Compiled generator.js and refreshed Roblox checks.')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const applyEditsWithHistory = async (nextParams: AssetEditParams, label: string): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setNotice(null)
    setBusy('edit')
    try {
      setEditHistory((h) => [...h.slice(-19), detail.editParams])
      setEditFuture([])
      const res = await window.roblue.assets.applyEdits(projectId, detail.id, nextParams)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice(label)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleAutoFix = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setNotice(null)
    setBusy('autofix')
    try {
      setEditHistory((h) => [...h.slice(-19), detail.editParams])
      setEditFuture([])
      const res = await window.roblue.assets.autoFix(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice(`Auto-Fix complete — ${statusLabel(res.value.status)} (score ${res.value.score}).`)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleUndo = async (): Promise<void> => {
    if (!projectId || !detail || editHistory.length === 0 || busy) return
    const prev = editHistory[editHistory.length - 1]
    setEditHistory((h) => h.slice(0, -1))
    setEditFuture((f) => [detail.editParams, ...f])
    setBusy('edit')
    try {
      const res = await window.roblue.assets.applyEdits(projectId, detail.id, prev)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleRedo = async (): Promise<void> => {
    if (!projectId || !detail || editFuture.length === 0 || busy) return
    const next = editFuture[0]
    setEditFuture((f) => f.slice(1))
    setEditHistory((h) => [...h, detail.editParams])
    setBusy('edit')
    try {
      const res = await window.roblue.assets.applyEdits(projectId, detail.id, next)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleResetEdits = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setBusy('edit')
    try {
      const res = await window.roblue.assets.resetEdits(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      setEditHistory([])
      setEditFuture([])
      await loadAssets(projectId)
      await loadAssetDetail(projectId, detail.id)
      setNotice('Reset edits back to original source.')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleTogglePartHidden = (partName: string): void => {
    const hidden = new Set(editDraft.hiddenNodeNames)
    if (hidden.has(partName)) hidden.delete(partName)
    else hidden.add(partName)
    const next = { ...editDraft, hiddenNodeNames: [...hidden] }
    setEditDraft(next)
    void applyEditsWithHistory(next, `Updated visibility for ${partName}.`)
  }

  const handleMetaUpdate = async (patch: Parameters<typeof window.roblue.assets.updateMeta>[2]): Promise<void> => {
    if (!projectId || !detail) return
    setError(null)
    try {
      const res = await window.roblue.assets.updateMeta(projectId, detail.id, patch)
      if (!res.ok) throw new Error(res.error)
      setDetail(res.value)
      setRobloxIdDraft(res.value.robloxAssetId ?? '')
      await loadAssets(projectId)
    } catch (err) {
      setError(toMessage(err))
    }
  }

  const handleCaptureThumbnail = async (): Promise<void> => {
    if (!projectId || !detail) return
    const dataUrl = viewportRef.current?.captureThumbnail()
    if (!dataUrl) {
      setError('Could not capture viewport thumbnail.')
      return
    }
    const res = await window.roblue.assets.saveThumbnail(projectId, detail.id, dataUrl)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setDetail(res.value)
    await loadAssets(projectId)
    setNotice('Saved asset thumbnail.')
  }

  const handleDeleteAsset = async (asset: ProjectAssetSummary): Promise<void> => {
    const ok = await confirm({
      title: `Delete "${asset.name}"?`,
      message: `This removes ${asset.relativeDir} from disk and updates AssetCatalog.luau.`,
      confirmLabel: 'Delete asset',
      tone: 'danger'
    })
    if (!ok || !projectId) return
    try {
      const res = await window.roblue.assets.delete(projectId, asset.id)
      if (!res.ok) throw new Error(res.error)
      const list = await loadAssets(projectId)
      if (selectedId === asset.id) {
        if (list.length > 0) {
          setSelectedId(list[0].id)
          await loadAssetDetail(projectId, list[0].id)
        } else {
          setSelectedId(null)
          setDetail(null)
          setModelBytes(null)
        }
      }
      setNotice(`Deleted "${asset.name}".`)
    } catch (err) {
      setError(toMessage(err))
    }
  }

  const handleExport = async (kind: 'glb' | 'obj' | 'pbr' | 'rbxmx'): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy(`export-${kind}`)
    try {
      const res =
        kind === 'glb'
          ? await window.roblue.assets.exportGlb(projectId, detail.id)
          : kind === 'obj'
            ? await window.roblue.assets.exportObj(projectId, detail.id)
            : kind === 'rbxmx'
              ? await window.roblue.assets.exportRbxmx(projectId, detail.id)
              : await window.roblue.assets.exportPbrPack(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      if (res.value.message) setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSetRigPreset = async (rigPreset: AssetRigPreset): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('rig-preset')
    try {
      const res = await window.roblue.assets.updateMeta(projectId, detail.id, { rigPreset })
      if (!res.ok) throw new Error(res.error)
      setDetail(res.value)
      if (rigPreset === 'none') setAnimClip('none')
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleVisualCritique = async (): Promise<void> => {
    if (!projectId || !detail || critiquing || busy) return
    const shots = viewportRef.current?.captureAngles(['iso', 'front', 'side'], {
      includeDummy: true
    })
    const images = shots
      ? Object.entries(shots).map(([angle, dataUrl]) => ({ angle, dataUrl }))
      : []
    if (images.length === 0) {
      setError('Could not capture viewport renders for visual critique.')
      return
    }
    setError(null)
    setNotice(null)
    setCritiquing(true)
    try {
      const res = await window.roblue.assets.visualCritique({
        projectId,
        assetId: detail.id,
        images,
        agentId: assetAgentId || undefined,
        modelId: assetModelId,
        effort: assetEffort
      })
      if (!res.ok) throw new Error(res.error)
      if (res.value.asset) {
        setDetail(res.value.asset)
        const bin = await window.roblue.assets.readBinary(projectId, res.value.asset.id, 'model')
        if (bin.ok) setModelBytes(bin.value.bytes)
      }
      setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setCritiquing(false)
    }
  }

  const handleSyncCatalog = async (): Promise<void> => {
    if (!projectId || busy) return
    setBusy('sync')
    try {
      const res = await window.roblue.assets.syncCatalog(projectId)
      if (!res.ok) throw new Error(res.error)
      setNotice(`Synced src/shared/AssetCatalog.luau (${res.value.assetCount} asset(s)).`)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSendToChat = (): void => {
    if (!detail || !onSendToChat) return
    const d = detail.dimensionsStuds
    const text = [
      `Use the 3D asset @asset:${detail.slug} ("${detail.name}") from src/shared/AssetCatalog.luau.`,
      `- Profile: ${PROFILE_LABELS[detail.profile]} | Status: ${statusLabel(detail.status)} (${detail.score}/100)`,
      `- Size: ${d.x} x ${d.y} x ${d.z} studs | Triangles: ${detail.totalTriangles}`,
      `- Preset: CollisionFidelity=${detail.robloxPreset.collisionFidelity}, Anchored=${detail.robloxPreset.anchored}, CanCollide=${detail.robloxPreset.canCollide}`,
      `- Roblox Asset ID: ${detail.robloxAssetId ?? 'not uploaded yet (import assets/models/' + detail.slug + '/model.glb via Studio 3D Importer)'}`
    ].join('\n')
    onSendToChat(text)
  }

  const handleOpenBudget = async (): Promise<void> => {
    if (!projectId) return
    setBudgetOpen(true)
    setError(null)
    try {
      const res = await window.roblue.assets.projectBudget(projectId)
      if (!res.ok) throw new Error(res.error)
      setBudget(res.value)
    } catch (err) {
      setError(toMessage(err))
    }
  }

  const handleGenerateLods = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setNotice(null)
    setBusy('lods')
    try {
      const res = await window.roblue.assets.generateLods(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      setLodReport(res.value)
      const [lod1Res, lod2Res] = await Promise.all([
        window.roblue.assets.readBinary(projectId, detail.id, 'lod1'),
        window.roblue.assets.readBinary(projectId, detail.id, 'lod2')
      ])
      setLodBytesMap({
        ...(lod1Res.ok ? { 1: lod1Res.value.bytes } : {}),
        ...(lod2Res.ok ? { 2: lod2Res.value.bytes } : {})
      })
      setActiveLod(0)
      setNotice(
        `Generated LOD1 (${res.value.levels[1]?.triangles.toLocaleString()} tris) and LOD2 (${res.value.levels[2]?.triangles.toLocaleString()} tris).`
      )
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSelectLod = async (level: 0 | 1 | 2): Promise<void> => {
    if (!detail || !projectId) return
    if (level === 0) {
      setActiveLod(0)
      return
    }
    if (!lodBytesMap[level]) {
      const bin = await window.roblue.assets.readBinary(
        projectId,
        detail.id,
        level === 1 ? 'lod1' : 'lod2'
      )
      if (!bin.ok) {
        setError(bin.error)
        return
      }
      setLodBytesMap((prev) => ({ ...prev, [level]: bin.value.bytes }))
    }
    setCompareSource(false)
    setActiveLod(level)
  }

  const handleExportLodPack = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('export-lod')
    try {
      const res = await window.roblue.assets.exportLodPack(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      if (res.value.message) setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSplitPart = async (partName: string): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('split')
    try {
      const res = await window.roblue.assets.splitPart(projectId, detail.id, partName)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleSplitAllParts = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('split')
    try {
      const res = await window.roblue.assets.splitAllParts(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleExportSplitParts = async (): Promise<void> => {
    if (!projectId || !detail || busy) return
    setError(null)
    setBusy('split')
    try {
      const res = await window.roblue.assets.exportSplitParts(projectId, detail.id)
      if (!res.ok) throw new Error(res.error)
      if (res.value.message) setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleUploadToRoblox = async (targetAssetId?: string): Promise<void> => {
    const aid = targetAssetId ?? detail?.id
    if (!projectId || !aid || busy) return
    setError(null)
    setNotice(null)
    setUploadEvent(null)
    setBusy('upload')
    try {
      const res = await window.roblue.assets.uploadRoblox(projectId, aid)
      if (!res.ok) throw new Error(res.error)
      await loadAssets(projectId)
      if (detail?.id === aid) {
        setDetail(res.value.asset)
        setRobloxIdDraft(res.value.robloxAssetId)
      }
      setNotice(
        `Uploaded via ${res.value.transport === 'studio-mcp' ? 'Studio MCP' : 'Open Cloud API'}: ${res.value.robloxAssetId} (synced AssetCatalog.luau).`
      )
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleGrantStudioUploadPerms = async (): Promise<void> => {
    const sid = uploadRoute?.mcp.studioId
    if (!projectId || !sid || busy) return
    setBusy('grant-perms')
    setError(null)
    try {
      const res = await window.roblue.assets.requestStudioUploadPerms(projectId, sid)
      if (!res.ok) throw new Error(res.error)
      setNotice(res.value.message)
      await refreshUploadRoute(projectId, detail?.id)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const handleInsertIntoStudio = async (): Promise<void> => {
    if (!projectId || !detail || busy || !detail.robloxAssetId) return
    const targetStudio = studioCaps?.studios.find((s) => s.id === selectedStudioId)
    if (!targetStudio) {
      setError('Select an open Roblox Studio instance first.')
      return
    }
    const confirmed = await confirm({
      title: `Insert "${detail.name}" into Studio?`,
      message: `Inserts ${detail.robloxAssetId} into ${insertParentPath} inside "${targetStudio.name}"${insertApplyPreset ? ' and applies the Roblox MeshPart preset' : ''}.`,
      confirmLabel: 'Insert into Studio',
      tone: 'primary'
    })
    if (!confirmed) return

    setError(null)
    setNotice(null)
    setBusy('insert')
    try {
      const res = await window.roblue.assets.insertIntoStudio({
        projectId,
        assetId: detail.id,
        studioId: targetStudio.id,
        parentPath: insertParentPath,
        applyPreset: insertApplyPreset
      })
      if (!res.ok) throw new Error(res.error)
      setNotice(res.value.message)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(null)
    }
  }

  if (!project) {
    return (
      <div className="empty-state">
        <Icon name="cube" size={30} />
        <h2>No active project</h2>
        <p>Select or create a Roblox project first to manage and generate 3D assets.</p>
        <button type="button" className="btn btn--primary" onClick={onGoProjects}>
          Open Projects
        </button>
      </div>
    )
  }

  if (!project.exists) {
    return (
      <div className="empty-state">
        <Icon name="alert" size={30} />
        <h2>Project folder missing</h2>
        <p>{project.path}</p>
        <button type="button" className="btn btn--primary" onClick={onGoProjects}>
          Manage Projects
        </button>
      </div>
    )
  }

  const displayedBytes =
    compareSource && sourceBytes
      ? sourceBytes
      : activeLod !== 0 && lodBytesMap[activeLod]
        ? lodBytesMap[activeLod]!
        : modelBytes
  const isGenerating = busy === 'generate' || busy === 'refine'

  return (
    <div className="assets-shell" data-testid="assets-view">
      <div className="assets-mode-bar" role="tablist" aria-label="Assets workspace mode">
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'forge'}
          data-testid="assets-mode-forge"
          className={`assets-chip ${workspaceMode === 'forge' ? 'is-active' : ''}`}
          onClick={() => setWorkspaceMode('forge')}
        >
          <Icon name="cube" size={13} />
          Project 3D Forge
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'store'}
          data-testid="assets-mode-store"
          className={`assets-chip ${workspaceMode === 'store' ? 'is-active' : ''}`}
          onClick={() => setWorkspaceMode('store')}
        >
          <Icon name="shield" size={13} />
          Creator Store
        </button>
      </div>

      {workspaceMode === 'store' ? <CreatorStoreTab projectId={projectId} /> : null}

      <div
        className={`assets-workspace ${dragOver ? 'is-drag-over' : ''}`}
        hidden={workspaceMode !== 'forge'}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          const file = e.dataTransfer.files?.[0]
          if (file) void handleDroppedFile(file)
        }}
      >
      {/* ---------- Left Column: Generator & Library ---------- */}
      <aside className="assets-sidebar">
        <section className="assets-panel-section">
          <div className="assets-panel-title">
            <span>AI Procedural 3D</span>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onGoSettings}
              title="Configure ACP AI agents"
            >
              Configure
            </button>
          </div>
          {effectiveAgents.length > 0 ? (
            <AgentModelPicker
              agents={effectiveAgents}
              agentId={assetAgentId}
              modelId={assetModelId}
              effort={assetEffort}
              showEffort
              projectId={projectId}
              allowInherit={Boolean(onSetFeatureAgent)}
              inheritLabel={
                activeAgent ? `Default (${activeAgent.name})` : 'Use default'
              }
              inheritedAgentId={featureAgentConfig?.agentId ?? null}
              disabled={isGenerating}
              agentAriaLabel="Agent for 3D assets"
              modelAriaLabel="Model for 3D assets"
              effortAriaLabel="Effort for 3D assets"
              agentTestId="assets-agent-select"
              modelTestId="assets-model-select"
              effortTestId="assets-effort-select"
              onChange={handleSetAssetAgent}
            />
          ) : null}
          <textarea
            className="assets-textarea"
            aria-label="3D asset prompt"
            placeholder="Describe a Roblox prop in code (e.g. 'Wooden treasure chest with iron bands, 3 studs tall')…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={isGenerating}
          />
          <div className="assets-row-2">
            <div className="assets-field">
              <label htmlFor="asset-gen-style">Style</label>
              <select
                id="asset-gen-style"
                className="assets-select"
                value={genStyle}
                onChange={(e) => setGenStyle(e.target.value as AssetStylePreset)}
              >
                {(Object.keys(STYLE_LABELS) as AssetStylePreset[]).map((k) => (
                  <option key={k} value={k}>
                    {STYLE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="assets-field">
              <label htmlFor="asset-gen-profile">Roblox Profile</label>
              <select
                id="asset-gen-profile"
                className="assets-select"
                value={genProfile}
                onChange={(e) => setGenProfile(e.target.value as RobloxAssetProfile)}
              >
                {ROBLOX_ASSET_PROFILES.map((p) => (
                  <option key={p} value={p}>
                    {PROFILE_LABELS[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="assets-row-2">
            <div className="assets-field">
              <label htmlFor="asset-gen-height">Height (studs)</label>
              <input
                id="asset-gen-height"
                className="assets-input"
                type="number"
                min={0.5}
                max={64}
                step={0.5}
                value={genHeight}
                onChange={(e) => setGenHeight(e.target.value)}
              />
            </div>
            <div className="assets-field u-justify-end">
              {isGenerating ? (
                <button
                  type="button"
                  className="btn btn--danger btn--sm"
                  onClick={() => void handleCancelGenerate()}
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={!prompt.trim() || !assetAgentReady || busy !== null}
                  onClick={() => void handleGenerate()}
                  data-testid="assets-generate-btn"
                  title={!assetAgentReady ? 'Select a ready AI agent above or configure one in Settings' : undefined}
                >
                  <Icon name="wand" size={14} />
                  Generate
                </button>
              )}
            </div>
          </div>
          {!assetAgentReady ? (
            <div className="assets-notice">Agent not ready — use Templates, Import, or Settings.</div>
          ) : null}
          {genEvent && genEvent.phase !== 'done' ? (
            <div className="assets-gen-status" data-testid="assets-gen-status">
              <Icon name="sparkles" size={13} />
              <span>{genEvent.message}</span>
            </div>
          ) : null}
        </section>

        <section className="assets-panel-section">
          <div className="assets-quick-actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setTemplatesOpen(true)}
              disabled={busy !== null}
              data-testid="assets-templates-btn"
            >
              <Icon name="cube" size={14} />
              Templates
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void handleImportPicked()}
              disabled={busy !== null}
              data-testid="assets-import-btn"
            >
              <Icon name="folderPlus" size={14} />
              Import 3D
            </button>
          </div>
        </section>

        <section className="assets-panel-section u-flex-1 u-border-b-0">
          <div className="assets-panel-title">
            <span>Library ({assets.length})</span>
            <div className="assets-btn-row">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void handleOpenBudget()}
                title="Project 3D Asset Budget Dashboard"
                data-testid="assets-budget-btn"
              >
                Budget
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void loadAssets(projectId)}
                title="Refresh asset library"
              >
                <Icon name="refresh" size={12} />
              </button>
            </div>
          </div>
          <input
            type="search"
            className="assets-input"
            placeholder="Filter assets…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {loading ? (
            <p className="assets-check__msg">Loading project assets…</p>
          ) : filteredAssets.length === 0 ? (
            <p className="assets-check__msg">
              No 3D assets yet. Generate with your AI agent, pick a starter template, or drop a .glb/.obj/.fbx here.
            </p>
          ) : (
            <div className="assets-library-list">
              {filteredAssets.map((item) => (
                <div
                  key={item.id}
                  className={`assets-item ${item.id === selectedId ? 'is-selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  data-testid={`asset-item-${item.slug}`}
                  onClick={() => void handleSelectAsset(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      void handleSelectAsset(item.id)
                    }
                  }}
                >
                  <div className="assets-item__thumb">
                    {item.thumbnailDataUrl ? (
                      <img src={item.thumbnailDataUrl} alt={item.name} />
                    ) : (
                      <Icon name="cube" size={18} />
                    )}
                  </div>
                  <div className="assets-item__body">
                    <span className="assets-item__name">{item.name}</span>
                    <span className="assets-item__meta">
                      {item.totalTriangles.toLocaleString()} tris · {item.kind === 'procedural' ? 'AI Code' : item.sourceFormat.toUpperCase()}
                    </span>
                  </div>
                  <div className="assets-item__badge">
                    <span
                      className={`assets-badge-dot assets-badge-dot--${item.status}`}
                      title={`${statusLabel(item.status)} (${item.score}/100)`}
                    />
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      aria-label={`Delete ${item.name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDeleteAsset(item)
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>

      {/* ---------- Center Column: 3D Viewport ---------- */}
      <main className="assets-stage">
        <div className="assets-stage__header">
          <div className="assets-stage__title">
            <strong>{detail?.name ?? '3D Asset Forge'}</strong>
            {detail ? (
              <StatusPill tone={statusTone(detail.status)} dot>
                {statusLabel(detail.status)} · {detail.score}
              </StatusPill>
            ) : null}
            {detail?.hasSourceBackup && sourceBytes ? (
              <button
                type="button"
                className={`assets-chip ${compareSource ? 'is-active' : ''}`}
                onClick={() => setCompareSource((v) => !v)}
              >
                {compareSource ? 'Viewing Original' : 'Compare Original'}
              </button>
            ) : null}
          </div>
          <div className="assets-btn-row">
            {detail && lodReport ? (
              <div className="assets-chip-group assets-lod-pills" role="group" aria-label="LOD preview">
                {lodReport.levels.map((lv) => (
                  <button
                    key={lv.level}
                    type="button"
                    data-testid={`assets-lod-${lv.level}`}
                    className={`assets-chip ${activeLod === lv.level ? 'is-active' : ''}`}
                    title={`${lv.triangles.toLocaleString()} tris · ${lv.recommendedDistanceStuds} studs`}
                    onClick={() => void handleSelectLod(lv.level)}
                  >
                    LOD{lv.level} ({lv.triangles})
                  </button>
                ))}
              </div>
            ) : null}
            {detail ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleGenerateLods()}
                data-testid="assets-generate-lods-btn"
              >
                {busy === 'lods' ? 'Building LODs…' : 'LODs'}
              </button>
            ) : null}
            {detail?.kind === 'procedural' ? (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => {
                  setCodeDraft(detail.generatorCode ?? '')
                  setCodeModalOpen(true)
                }}
              >
                <Icon name="code" size={13} />
                Code
              </button>
            ) : null}
            {detail ? (
              <>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => {
                    setThumbTesterImage(viewportRef.current?.captureThumbnail() ?? null)
                    setThumbTesterOpen(true)
                  }}
                  title="Preview in Desktop/Mobile Discover grid and export 512x512 or 1920x1080 PNG"
                  data-testid="assets-thumb-tester-btn"
                >
                  <Icon name="sparkles" size={13} />
                  Thumb Tester
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => void handleCaptureThumbnail()}
                  title="Capture thumbnail from viewport"
                >
                  <Icon name="camera" size={13} />
                  Thumb
                </button>
              </>
            ) : null}
          </div>
        </div>

        <div className="assets-toolbar">
          <div className="assets-chip-group" role="group" aria-label="View mode">
            {(['shaded', 'wireframe', 'clay', 'normals', 'uv'] as ViewportMode[]).map((m) => (
              <button
                key={m}
                type="button"
                className={`assets-chip ${viewMode === m ? 'is-active' : ''}`}
                onClick={() => setViewMode(m)}
              >
                {m[0].toUpperCase() + m.slice(1)}
              </button>
            ))}
          </div>

          <select
            className="assets-select assets-id-input"
            aria-label="Lighting preset"
            value={lighting}
            onChange={(e) => setLighting(e.target.value as ViewportLighting)}
          >
            <option value="studio">Studio</option>
            <option value="daylight">Daylight</option>
            <option value="sunset">Sunset</option>
            <option value="dark">Dark</option>
          </select>

          <div className="assets-chip-group" role="group" aria-label="Overlays">
            <button type="button" className={`assets-chip ${showGrid ? 'is-active' : ''}`} onClick={() => setShowGrid((v) => !v)}>
              Grid
            </button>
            <button type="button" className={`assets-chip ${showDummy ? 'is-active' : ''}`} onClick={() => setShowDummy((v) => !v)}>
              R15
            </button>
            <button type="button" className={`assets-chip ${showBounds ? 'is-active' : ''}`} onClick={() => setShowBounds((v) => !v)}>
              Bounds
            </button>
            <button type="button" className={`assets-chip ${showCollision ? 'is-active' : ''}`} onClick={() => setShowCollision((v) => !v)}>
              Collision
            </button>
            <button type="button" className={`assets-chip ${turntable ? 'is-active' : ''}`} onClick={() => setTurntable((v) => !v)}>
              Spin
            </button>
          </div>

          <div className="assets-chip-group" role="group" aria-label="Camera presets">
            {(['iso', 'front', 'side', 'top'] as ViewportCameraPreset[]).map((c) => (
              <button
                key={c}
                type="button"
                className="assets-chip"
                onClick={() => viewportRef.current?.setCameraPreset(c)}
              >
                {c.toUpperCase()}
              </button>
            ))}
          </div>

          {detail ? (
            <>
              <select
                className="assets-select assets-id-input"
                aria-label="Rig preset"
                data-testid="assets-rig-select"
                value={detail.rigPreset ?? 'none'}
                disabled={busy !== null}
                onChange={(e) => void handleSetRigPreset(e.target.value as AssetRigPreset)}
              >
                <option value="none">No Rig</option>
                <option value="biped-simple">Biped Rig</option>
                <option value="quadruped-simple">Quadruped Rig</option>
                <option value="floating-creature">Floating Rig</option>
              </select>
              {(detail.rigPreset ?? 'none') !== 'none' ? (
                <select
                  className="assets-select assets-id-input"
                  aria-label="Animation clip"
                  data-testid="assets-anim-select"
                  value={animClip}
                  onChange={(e) => setAnimClip(e.target.value as AssetAnimationClip)}
                >
                  <option value="none">Pose</option>
                  <option value="idle">Idle</option>
                  <option value="walk">Walk</option>
                  <option value="attack">Attack</option>
                </select>
              ) : null}
            </>
          ) : null}
        </div>

        {error ? (
          <div className="assets-notice assets-notice--error assets-notice--spaced" role="alert">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="assets-notice assets-notice--success assets-notice--spaced" role="status">
            {notice}
          </div>
        ) : null}

        <ThreeViewport
          ref={viewportRef}
          glbBytes={displayedBytes}
          mode={viewMode}
          lighting={lighting}
          showGrid={showGrid}
          showDummy={showDummy}
          showBounds={showBounds}
          showCollision={showCollision}
          collisionFidelity={detail?.robloxPreset.collisionFidelity ?? 'Box'}
          turntable={turntable}
          rigPreset={detail?.rigPreset ?? 'none'}
          animationClip={animClip}
        />

        {detail ? (
          <div className="assets-hud">
            <div className="assets-hud__stats">
              <span>{detail.totalTriangles.toLocaleString()} tris</span>
              <span>{detail.validation.meshCount} mesh(es)</span>
              <span>
                {detail.dimensionsStuds.x} × {detail.dimensionsStuds.y} × {detail.dimensionsStuds.z} studs
              </span>
              <span>{formatBytes(detail.fileSizeBytes)}</span>
              <span>Collision: {detail.validation.recommendedCollision}</span>
            </div>
            {detail.kind === 'procedural' ? (
              <form
                className="assets-refine-bar"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleRefine()
                }}
              >
                <input
                  type="text"
                  className="assets-input"
                  placeholder="Refine with AI (e.g. 'Make the lid taller and add iron corner brackets')…"
                  value={refineInput}
                  onChange={(e) => setRefineInput(e.target.value)}
                  disabled={!assetAgentReady || busy !== null}
                />
                <button
                  type="submit"
                  className="btn btn--secondary btn--sm"
                  disabled={!assetAgentReady || !refineInput.trim() || busy !== null}
                >
                  <Icon name="wand" size={13} />
                  Refine
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid="assets-visual-critique-btn"
                  title="Capture Iso/Front/Side renders and ask a vision agent to critique proportions and silhouette"
                  disabled={!assetAgentReady || critiquing || busy !== null}
                  onClick={() => void handleVisualCritique()}
                >
                  <Icon name="camera" size={13} />
                  {critiquing ? 'Checking…' : 'Visual QA'}
                </button>
              </form>
            ) : null}
          </div>
        ) : null}
      </main>

      {/* ---------- Right Column: Inspector ---------- */}
      <aside className="assets-inspector">
        <div className="assets-tabs" role="tablist">
          {([
            ['session', 'AI Session'],
            ['check', 'Roblox'],
            ['params', 'Params'],
            ['adjust', 'Adjust'],
            ['export', 'Export']
          ] as Array<[InspectorTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`assets-tab-${id}`}
              className={`assets-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="assets-inspector__body">
          {!detail ? (
            <p className="assets-check__msg">Select an asset to inspect AI Session history, Roblox Game-Ready rules, parameters, and export options.</p>
          ) : tab === 'session' ? (
            <div className="assets-session-wrap">
              <div className="assets-section-card">
                <div className="assets-panel-title">
                  <span>Asset Session</span>
                  <StatusPill tone={detail.revisions.length > 0 ? 'accent' : 'neutral'}>
                    {detail.revisions.length > 0
                      ? `${detail.revisions.length} rev${detail.revisions.length === 1 ? '' : 's'}`
                      : 'No revs'}
                  </StatusPill>
                </div>
                {effectiveAgents.length > 0 ? (
                  <AgentModelPicker
                    agents={effectiveAgents}
                    agentId={assetAgentId}
                    modelId={assetModelId}
                    effort={assetEffort}
                    showEffort
                    projectId={projectId}
                    allowInherit={Boolean(onSetFeatureAgent)}
                    inheritLabel={
                      activeAgent ? `Default (${activeAgent.name})` : 'Use default'
                    }
                    inheritedAgentId={featureAgentConfig?.agentId ?? null}
                    disabled={isGenerating}
                    agentAriaLabel="Session agent for 3D asset"
                    modelAriaLabel="Session model for 3D asset"
                    effortAriaLabel="Session effort for 3D asset"
                    agentTestId="assets-session-agent-select"
                    modelTestId="assets-session-model-select"
                    effortTestId="assets-session-effort-select"
                    onChange={handleSetAssetAgent}
                  />
                ) : null}
              </div>

              <div className="assets-session-messages" data-testid="assets-session-messages">
                {detail.sessionMessages.length === 0 ? (
                  <div className="assets-notice">
                    {detail.kind === 'procedural'
                      ? 'This asset started from a template or generator code. Send a refinement instruction below to start an AI session—your current version will be saved as v1 first.'
                      : 'AI Session refinement is available for procedural code assets. Use the Roblox and Adjust tabs to optimize this imported mesh.'}
                  </div>
                ) : (
                  detail.sessionMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`assets-session-msg assets-session-msg--${msg.role}`}
                    >
                      <div className="assets-session-meta">
                        <strong>
                          {msg.role === 'user' ? 'You' : (msg.agentName ?? 'AI Agent')}
                        </strong>
                        {msg.modelId ? (
                          <span className="assets-session-model-badge" title={msg.modelId}>
                            {msg.modelId}
                          </span>
                        ) : null}
                      </div>
                      <div className="assets-session-text">{msg.text}</div>
                      {msg.role === 'assistant' &&
                      (msg.status ||
                        (msg.triangles !== null && msg.triangles !== undefined) ||
                        msg.revisionId) ? (
                        <div className="assets-session-footer">
                          {msg.status ? (
                            <StatusPill tone={statusTone(msg.status)} dot>
                              {statusLabel(msg.status)}
                              {msg.score !== null && msg.score !== undefined
                                ? ` · ${msg.score}`
                                : ''}
                            </StatusPill>
                          ) : null}
                          {msg.triangles !== null && msg.triangles !== undefined ? (
                            <span className="mono assets-check__actual">
                              {msg.triangles.toLocaleString()} tris
                            </span>
                          ) : null}
                          {msg.revisionId ? (
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={busy !== null}
                              data-testid={`assets-restore-rev-${msg.revisionNumber ?? msg.revisionId}`}
                              onClick={() => void handleRestoreRevision(msg.revisionId!)}
                            >
                              Restore v{msg.revisionNumber ?? '?'}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
                {detail.sessionMessages.length === 0 && detail.revisions.length > 0 ? (
                  <div className="assets-section-card">
                    <span className="assets-check__label">Saved revisions</span>
                    <div className="assets-btn-row">
                      {detail.revisions.map((rev) => (
                        <button
                          key={rev.id}
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled={busy !== null}
                          data-testid={`assets-restore-rev-${rev.number}`}
                          onClick={() => void handleRestoreRevision(rev.id)}
                        >
                          Restore v{rev.number}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div ref={sessionEndRef} />
              </div>

              {detail.kind === 'procedural' ? (
                <div className="assets-session-composer">
                  <div className="assets-session-chips">
                    {QUICK_REFINE_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        className="assets-chip assets-session-chip"
                        disabled={!assetAgentReady || busy !== null}
                        onClick={() => void handleRefine(chip)}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                  <textarea
                    className="assets-textarea"
                    aria-label="Refine asset instruction"
                    data-testid="assets-session-input"
                    placeholder="Ask the AI to adjust shape, details, proportions, or materials… (Enter to send, Shift+Enter for newline)"
                    value={refineInput}
                    onChange={(e) => setRefineInput(e.target.value)}
                    disabled={!assetAgentReady || isGenerating}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void handleRefine()
                      }
                    }}
                  />
                  {genEvent && genEvent.phase !== 'done' && isGenerating ? (
                    <div className="assets-gen-status" data-testid="assets-session-status">
                      <Icon name="sparkles" size={13} />
                      <span>{genEvent.message}</span>
                    </div>
                  ) : null}
                  <div className="assets-btn-row u-row-between">
                    {!assetAgentReady ? (
                      <span className="assets-check__msg">
                        Select a ready agent above to continue this session.
                      </span>
                    ) : (
                      <span className="assets-check__msg">
                        Multi-turn context + revision snapshots
                      </span>
                    )}
                    {isGenerating ? (
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        onClick={() => void handleCancelGenerate()}
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={!assetAgentReady || !refineInput.trim() || busy !== null}
                        data-testid="assets-session-send-btn"
                        onClick={() => void handleRefine()}
                      >
                        <Icon name="wand" size={13} />
                        Refine
                      </button>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          ) : tab === 'check' ? (
            <>
              <div className={`assets-score-card assets-score-card--${detail.status}`} data-testid="roblox-readiness-card">
                <div className="assets-score-card__top">
                  <div>
                    <div className="assets-check__label">Roblox Game-Ready</div>
                    <StatusPill tone={statusTone(detail.status)} dot>
                      {statusLabel(detail.status)}
                    </StatusPill>
                  </div>
                  <div className="assets-score-num">{detail.score}</div>
                </div>
                <div className="assets-field">
                  <label htmlFor="inspect-profile">Target Profile</label>
                  <select
                    id="inspect-profile"
                    className="assets-select"
                    value={detail.profile}
                    onChange={(e) =>
                      void handleMetaUpdate({ profile: e.target.value as RobloxAssetProfile })
                    }
                  >
                    {ROBLOX_ASSET_PROFILES.map((p) => (
                      <option key={p} value={p}>
                        {PROFILE_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </div>
                {detail.validation.canAutoFix || detail.status !== 'ready' ? (
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={busy !== null}
                    onClick={() => void handleAutoFix()}
                    data-testid="assets-autofix-btn"
                  >
                    <Icon name="sparkles" size={14} />
                    Auto-Fix for Roblox
                  </button>
                ) : null}
              </div>

              <div className="assets-check-list">
                {detail.validation.checks.map((c) => (
                  <div key={c.id} className="assets-check">
                    <div className="assets-check__head">
                      <span className="assets-check__label">{c.label}</span>
                      <StatusPill
                        tone={c.status === 'pass' ? 'success' : c.status === 'fail' ? 'danger' : 'warning'}
                      >
                        {c.status.toUpperCase()}
                      </StatusPill>
                    </div>
                    <span className="assets-check__actual">
                      {c.actual} (target: {c.target})
                    </span>
                    <span className="assets-check__msg">{c.message}</span>
                  </div>
                ))}
              </div>

              <div className="assets-panel-title">
                <span>Sub-meshes ({detail.validation.parts.length})</span>
                {detail.validation.parts.length > 1 ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busy !== null}
                    onClick={() => void handleSplitAllParts()}
                    data-testid="assets-split-all-btn"
                  >
                    Split All
                  </button>
                ) : null}
              </div>
              {detail.validation.parts.map((part) => {
                const isHidden = editDraft.hiddenNodeNames.includes(part.name)
                return (
                  <div key={part.name} className="assets-part-row">
                    <span>
                      <strong>{part.name}</strong> · {part.triangles.toLocaleString()} tris
                    </span>
                    <div className="assets-btn-row">
                      {detail.validation.parts.length > 1 ? (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={busy !== null}
                          onClick={() => void handleSplitPart(part.name)}
                          data-testid={`assets-split-part-${part.name}`}
                        >
                          Split
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => handleTogglePartHidden(part.name)}
                      >
                        {isHidden ? 'Show' : 'Hide'}
                      </button>
                    </div>
                  </div>
                )
              })}
              {detail.validation.parts.length > 1 ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={busy !== null}
                  onClick={() => void handleExportSplitParts()}
                >
                  Export Split MeshPart GLBs
                </button>
              ) : null}
            </>
          ) : tab === 'params' ? (
            detail.paramsSchema.length === 0 ? (
              <p className="assets-check__msg">
                No live parameters exposed. Procedural assets define editable sliders in <code>const params = [...]</code>.
              </p>
            ) : (
              <>
                {detail.paramsSchema.map((f) => {
                  const val = paramDraft[f.key] ?? f.default
                  if (f.type === 'number') {
                    return (
                      <div key={f.key} className="assets-slider-row">
                        <div className="assets-slider-row__head">
                          <span>{f.label}</span>
                          <span className="mono">{Number(val).toFixed(f.step < 1 ? 2 : 0)}</span>
                        </div>
                        <input
                          type="range"
                          min={f.min}
                          max={f.max}
                          step={f.step}
                          value={Number(val)}
                          aria-label={f.label}
                          onChange={(e) => handleParamChange(f.key, Number(e.target.value))}
                        />
                      </div>
                    )
                  }
                  if (f.type === 'color') {
                    return (
                      <div key={f.key} className="assets-field">
                        <label>{f.label}</label>
                        <input
                          type="color"
                          className="assets-color-input"
                          value={String(val)}
                          aria-label={f.label}
                          onChange={(e) => handleParamChange(f.key, e.target.value)}
                        />
                      </div>
                    )
                  }
                  if (f.type === 'boolean') {
                    return (
                      <label key={f.key} className="assets-part-row u-pointer">
                        <span>{f.label}</span>
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => handleParamChange(f.key, e.target.checked)}
                        />
                      </label>
                    )
                  }
                  return (
                    <div key={f.key} className="assets-field">
                      <label>{f.label}</label>
                      <select
                        className="assets-select"
                        value={String(val)}
                        onChange={(e) => handleParamChange(f.key, e.target.value)}
                      >
                        {f.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => void handleResetParams()}>
                  Reset Parameters
                </button>
              </>
            )
          ) : tab === 'adjust' ? (
            <>
              <div className="assets-btn-row">
                <button type="button" className="btn btn--secondary btn--sm" disabled={editHistory.length === 0 || busy !== null} onClick={() => void handleUndo()}>
                  Undo
                </button>
                <button type="button" className="btn btn--secondary btn--sm" disabled={editFuture.length === 0 || busy !== null} onClick={() => void handleRedo()}>
                  Redo
                </button>
                <button type="button" className="btn btn--ghost btn--sm" disabled={busy !== null} onClick={() => void handleResetEdits()}>
                  Reset
                </button>
              </div>

              <div className="assets-row-2">
                <div className="assets-field">
                  <label>Target Height (studs)</label>
                  <input
                    type="number"
                    className="assets-input"
                    placeholder="Auto"
                    value={editDraft.targetHeightStuds ?? ''}
                    onChange={(e) =>
                      setEditDraft((d) => ({
                        ...d,
                        targetHeightStuds: e.target.value ? Number(e.target.value) : null
                      }))
                    }
                  />
                </div>
                <div className="assets-field">
                  <label>Pivot Mode</label>
                  <select
                    className="assets-select"
                    value={editDraft.pivotMode}
                    onChange={(e) =>
                      setEditDraft((d) => ({ ...d, pivotMode: e.target.value as AssetPivotMode }))
                    }
                  >
                    <option value="bottom-center">Bottom-Center (Y=0)</option>
                    <option value="center">Center</option>
                    <option value="original">Original</option>
                  </select>
                </div>
              </div>

              <div className="assets-field">
                <label>Rotate 90° Quick Fix</label>
                <div className="assets-btn-row">
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <button
                      key={axis}
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() =>
                        setEditDraft((d) => ({
                          ...d,
                          rotationDeg: {
                            ...d.rotationDeg,
                            [axis]: (d.rotationDeg[axis] + 90) % 360
                          }
                        }))
                      }
                    >
                      {axis.toUpperCase()} +90° ({editDraft.rotationDeg[axis]}°)
                    </button>
                  ))}
                </div>
              </div>

              <div className="assets-slider-row">
                <div className="assets-slider-row__head">
                  <span>Polygon Decimate</span>
                  <span className="mono">{Math.round(editDraft.decimateRatio * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={editDraft.decimateRatio}
                  onChange={(e) =>
                    setEditDraft((d) => ({ ...d, decimateRatio: Number(e.target.value) }))
                  }
                />
              </div>

              <div className="assets-row-2">
                <div className="assets-field">
                  <label>Shading</label>
                  <select
                    className="assets-select"
                    value={editDraft.shading}
                    onChange={(e) =>
                      setEditDraft((d) => ({ ...d, shading: e.target.value as AssetShadingMode }))
                    }
                  >
                    <option value="preserve">Preserve</option>
                    <option value="flat">Flat (Low-Poly)</option>
                    <option value="smooth">Smooth</option>
                  </select>
                </div>
                <div className="assets-field">
                  <label>Max Texture Size</label>
                  <select
                    className="assets-select"
                    value={editDraft.maxTextureSize}
                    onChange={(e) =>
                      setEditDraft((d) => ({
                        ...d,
                        maxTextureSize: Number(e.target.value) as AssetMaxTextureSize
                      }))
                    }
                  >
                    <option value={0}>Original</option>
                    <option value={2048}>2048 px</option>
                    <option value={1024}>1024 px</option>
                    <option value={512}>512 px</option>
                    <option value={256}>256 px</option>
                  </select>
                </div>
              </div>

              <div className="assets-slider-row">
                <div className="assets-slider-row__head">
                  <span>Roughness ×</span>
                  <span className="mono">{editDraft.roughnessScale.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.2}
                  max={2}
                  step={0.05}
                  value={editDraft.roughnessScale}
                  onChange={(e) =>
                    setEditDraft((d) => ({ ...d, roughnessScale: Number(e.target.value) }))
                  }
                />
              </div>

              <div className="assets-slider-row">
                <div className="assets-slider-row__head">
                  <span>Metalness ×</span>
                  <span className="mono">{editDraft.metalnessScale.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={editDraft.metalnessScale}
                  onChange={(e) =>
                    setEditDraft((d) => ({ ...d, metalnessScale: Number(e.target.value) }))
                  }
                />
              </div>

              <div className="assets-field">
                <label>Albedo Tint</label>
                <input
                  type="color"
                  className="assets-color-input"
                  value={editDraft.albedoTint}
                  onChange={(e) => setEditDraft((d) => ({ ...d, albedoTint: e.target.value }))}
                />
              </div>

              <label className="assets-part-row u-pointer">
                <span>DoubleSided</span>
                <input
                  type="checkbox"
                  checked={editDraft.doubleSided}
                  onChange={(e) => setEditDraft((d) => ({ ...d, doubleSided: e.target.checked }))}
                />
              </label>

              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy !== null}
                onClick={() => void applyEditsWithHistory(editDraft, 'Applied edits and re-checked Roblox status.')}
              >
                Apply Adjustments
              </button>
            </>
          ) : (
            <>
              <div className="assets-panel-title">Roblox Studio Preset</div>
              <div className="assets-field">
                <label>CollisionFidelity</label>
                <select
                  className="assets-select"
                  value={detail.robloxPreset.collisionFidelity}
                  onChange={(e) =>
                    void handleMetaUpdate({
                      robloxPreset: { collisionFidelity: e.target.value as RobloxCollisionFidelity }
                    })
                  }
                >
                  {ROBLOX_COLLISION_FIDELITIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              <div className="assets-field">
                <label>RenderFidelity</label>
                <select
                  className="assets-select"
                  value={detail.robloxPreset.renderFidelity}
                  onChange={(e) =>
                    void handleMetaUpdate({
                      robloxPreset: { renderFidelity: e.target.value as RobloxRenderFidelity }
                    })
                  }
                >
                  {ROBLOX_RENDER_FIDELITIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              {(['anchored', 'canCollide', 'castShadow'] as const).map((flag) => (
                <label key={flag} className="assets-part-row u-pointer">
                  <span>{flag}</span>
                  <input
                    type="checkbox"
                    checked={detail.robloxPreset[flag]}
                    onChange={(e) =>
                      void handleMetaUpdate({ robloxPreset: { [flag]: e.target.checked } })
                    }
                  />
                </label>
              ))}

              <div className="assets-field">
                <label htmlFor="roblox-asset-id">rbxassetid:// (after 3D Importer upload)</label>
                <div className="assets-refine-bar">
                  <input
                    id="roblox-asset-id"
                    className="assets-input"
                    placeholder="e.g. 1234567890"
                    value={robloxIdDraft}
                    onChange={(e) => setRobloxIdDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => void handleMetaUpdate({ robloxAssetId: robloxIdDraft || null })}
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="assets-section-card" data-testid="assets-upload-route-card">
                <div className="assets-panel-title">
                  <span>Upload to Roblox</span>
                  <div className="assets-btn-row">
                    <StatusPill
                      tone={
                        uploadRoute?.activeRoute === 'studio-mcp'
                          ? 'success'
                          : uploadRoute?.activeRoute === 'open-cloud-api'
                            ? 'accent'
                            : 'warning'
                      }
                      dot
                    >
                      {uploadRoute?.activeRoute === 'studio-mcp'
                        ? 'Studio MCP (No key)'
                        : uploadRoute?.activeRoute === 'open-cloud-api'
                          ? 'Open Cloud API (Fallback)'
                          : 'Setup needed'}
                    </StatusPill>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => void refreshUploadRoute(projectId, detail.id)}
                      title="Refresh upload route"
                    >
                      <Icon name="refresh" size={12} />
                    </button>
                  </div>
                </div>
                <span className="assets-check__msg">
                  {uploadRoute?.summary ?? 'Checking Studio MCP and fallback API status…'}
                </span>
                {uploadRoute && uploadRoute.activeRoute !== 'none' ? (
                  <div className="assets-btn-row">
                    {busy === 'upload' ? (
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        onClick={() =>
                          void window.roblue.assets.cancelUpload(uploadEvent?.jobId)
                        }
                      >
                        Cancel Upload
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busy !== null}
                        onClick={() => void handleUploadToRoblox()}
                        data-testid="assets-upload-roblox-btn"
                      >
                        Upload to Roblox
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="assets-btn-row">
                    {uploadRoute?.mcp.studioId && !uploadRoute.mcp.pathApproved && project?.path ? (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        data-testid="assets-copy-folder-btn"
                        onClick={() => {
                          void navigator.clipboard
                            ?.writeText(project.path)
                            .then(() => {
                              setCopiedFolderPath(true)
                              window.setTimeout(() => setCopiedFolderPath(false), 2000)
                            })
                            .catch(() => undefined)
                        }}
                      >
                        <Icon name={copiedFolderPath ? 'check' : 'file'} size={12} />
                        {copiedFolderPath ? 'Copied Path' : 'Copy Folder Path'}
                      </button>
                    ) : null}
                    {uploadRoute?.mcp.studioId &&
                    (!uploadRoute.mcp.hasAssetRead || !uploadRoute.mcp.hasAssetWrite) &&
                    uploadRoute.mcp.requestsEnabled ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busy !== null}
                        onClick={() => void handleGrantStudioUploadPerms()}
                      >
                        Grant Studio Permission
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={onGoSettings}
                    >
                      Configure API Fallback
                    </button>
                  </div>
                )}
                {uploadEvent && uploadEvent.phase !== 'done' ? (
                  <div className="assets-gen-status" data-testid="assets-upload-status">
                    <span>{uploadEvent.message}</span>
                  </div>
                ) : null}
              </div>

              <div className="assets-section-card">
                <div className="assets-panel-title">
                  <span>Live Insert into Studio</span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void refreshStudioCaps(projectId)}
                    title="Refresh Roblox Studio connection"
                  >
                    <Icon name="refresh" size={12} />
                  </button>
                </div>
                {!detail.robloxAssetId ? (
                  <span className="assets-check__msg">
                    Requires a <code>rbxassetid://</code> first (upload above or save an ID manually).
                  </span>
                ) : !studioCaps?.ready ? (
                  <span className="assets-check__msg">
                    {studioCaps?.message ?? 'Open Roblox Studio with a place loaded to insert live.'}
                  </span>
                ) : (
                  <>
                    <div className="assets-field">
                      <label htmlFor="insert-studio-target">Studio Instance</label>
                      <select
                        id="insert-studio-target"
                        className="assets-select"
                        value={selectedStudioId}
                        onChange={(e) => setSelectedStudioId(e.target.value)}
                      >
                        {studioCaps.studios.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.mode ?? 'Edit'})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="assets-field">
                      <label htmlFor="insert-parent-path">Parent Path</label>
                      <select
                        id="insert-parent-path"
                        className="assets-select"
                        value={insertParentPath}
                        onChange={(e) => setInsertParentPath(e.target.value)}
                      >
                        <option value="game.Workspace">game.Workspace</option>
                        <option value="game.ReplicatedStorage">game.ReplicatedStorage</option>
                        <option value="game.ServerStorage">game.ServerStorage</option>
                      </select>
                    </div>
                    <label className="assets-part-row u-pointer">
                      <span>Apply Roblox preset</span>
                      <input
                        type="checkbox"
                        checked={insertApplyPreset}
                        onChange={(e) => setInsertApplyPreset(e.target.checked)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={busy !== null}
                      onClick={() => void handleInsertIntoStudio()}
                      data-testid="assets-insert-studio-btn"
                    >
                      Insert into Studio
                    </button>
                  </>
                )}
              </div>

              <div className="assets-panel-title">Local Export (Roblox 3D Importer)</div>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleExport('glb')}
                data-testid="assets-export-glb-btn"
              >
                <Icon name="download" size={14} />
                Export .GLB (3D Importer)
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleExportLodPack()}
              >
                Export LOD Pack (LOD0–2)
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleExport('pbr')}
                data-testid="assets-export-pbr-btn"
              >
                Export SurfaceAppearance PBR Pack
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleExport('rbxmx')}
                data-testid="assets-export-rbxmx-btn"
              >
                Export .RBXMX (Roblox Model)
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={busy !== null}
                onClick={() => void handleExport('obj')}
              >
                Export .OBJ + .MTL
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => void window.roblue.assets.reveal(projectId, detail.id)}
              >
                <Icon name="folder" size={14} />
                Reveal Asset Folder
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => void handleSyncCatalog()}
              >
                <Icon name="refresh" size={14} />
                Sync AssetCatalog.luau
              </button>
              {onSendToChat ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={handleSendToChat}
                >
                  <Icon name="message" size={14} />
                  Send to AI Chat
                </button>
              ) : null}
            </>
          )}
        </div>
      </aside>

      {/* ---------- Project 3D Budget Dashboard Modal ---------- */}
      {budgetOpen ? (
        <div
          className="assets-modal-backdrop"
          role="dialog"
          aria-label="Project 3D asset budget"
          data-testid="assets-budget-modal"
        >
          <div className="assets-modal">
            <div className="assets-modal__head">
              <strong>Project 3D Asset Budget</strong>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => setBudgetOpen(false)}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
            <div className="assets-modal__body">
              {!budget ? (
                <p className="assets-check__msg">Calculating project 3D budget…</p>
              ) : (
                <>
                  <div className="assets-notice">
                    <StatusPill
                      tone={
                        budget.mobileRating === 'great'
                          ? 'success'
                          : budget.mobileRating === 'heavy'
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      Mobile: {budget.mobileRating.toUpperCase()}
                    </StatusPill>{' '}
                    {budget.guidance}
                  </div>
                  <div className="assets-budget-grid">
                    <div className="assets-budget-stat">
                      <span className="assets-budget-stat__label">Assets</span>
                      <span className="assets-budget-stat__val">{budget.totalAssets}</span>
                    </div>
                    <div className="assets-budget-stat">
                      <span className="assets-budget-stat__label">Total Triangles</span>
                      <span className="assets-budget-stat__val">
                        {budget.totalTriangles.toLocaleString()}
                      </span>
                    </div>
                    <div className="assets-budget-stat">
                      <span className="assets-budget-stat__label">Est. VRAM</span>
                      <span className="assets-budget-stat__val">
                        {(budget.totalEstimatedVramBytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                    </div>
                    <div className="assets-budget-stat">
                      <span className="assets-budget-stat__label">Uploaded</span>
                      <span className="assets-budget-stat__val">
                        {budget.uploadedCount}/{budget.totalAssets}
                      </span>
                    </div>
                  </div>
                  <table className="assets-budget-table">
                    <thead>
                      <tr>
                        <th>Asset</th>
                        <th>Status</th>
                        <th>Tris</th>
                        <th>VRAM</th>
                        <th>Cloud ID</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {budget.assets.map((row) => (
                        <tr key={row.id}>
                          <td>{row.name}</td>
                          <td>
                            <StatusPill tone={statusTone(row.status)}>
                              {row.score}
                            </StatusPill>
                          </td>
                          <td className="mono">{row.triangles.toLocaleString()}</td>
                          <td className="mono">
                            {(row.estimatedVramBytes / (1024 * 1024)).toFixed(2)} MB
                          </td>
                          <td>{row.hasRobloxAssetId ? 'Yes' : 'Missing'}</td>
                          <td>
                            <div className="assets-btn-row">
                              <button
                                type="button"
                                className="btn btn--ghost btn--sm"
                                onClick={() => {
                                  setBudgetOpen(false)
                                  void handleSelectAsset(row.id)
                                }}
                              >
                                Inspect
                              </button>
                              {!row.hasRobloxAssetId &&
                              uploadRoute &&
                              uploadRoute.activeRoute !== 'none' ? (
                                <button
                                  type="button"
                                  className="btn btn--secondary btn--sm"
                                  disabled={busy !== null}
                                  onClick={() => {
                                    setBudgetOpen(false)
                                    void handleUploadToRoblox(row.id)
                                  }}
                                >
                                  Upload
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------- Starter Templates Modal ---------- */}
      {templatesOpen ? (
        <div className="assets-modal-backdrop" role="dialog" aria-label="Starter templates">
          <div className="assets-modal">
            <div className="assets-modal__head">
              <strong>Starter Procedural 3D Templates</strong>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setTemplatesOpen(false)}>
                <Icon name="close" size={15} />
              </button>
            </div>
            <div className="assets-modal__body">
              <div className="assets-template-grid">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="assets-template-card"
                    data-testid={`template-card-${tpl.id}`}
                    onClick={() => void handleCreateTemplate(tpl.id)}
                  >
                    <strong>{tpl.name}</strong>
                    <span className="assets-check__msg">{tpl.description}</span>
                    <div className="assets-btn-row">
                      <StatusPill tone="neutral">{PROFILE_LABELS[tpl.profile]}</StatusPill>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------- Procedural Code Modal ---------- */}
      {codeModalOpen ? (
        <div className="assets-modal-backdrop" role="dialog" aria-label="Procedural generator code">
          <div className="assets-modal">
            <div className="assets-modal__head">
              <strong>generator.js — {detail?.name}</strong>
              <div className="assets-btn-row">
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={busy !== null}
                  onClick={() => void handleSaveCode()}
                >
                  Compile &amp; Save
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setCodeModalOpen(false)}>
                  <Icon name="close" size={15} />
                </button>
              </div>
            </div>
            <div className="assets-modal__body">
              <textarea
                className="assets-code-editor"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
                spellCheck={false}
              />
            </div>
          </div>
        </div>
      ) : null}

      {confirmDialog}
      </div>
      {thumbTesterOpen ? (
        <ThumbnailTesterModal
          projectId={projectId}
          projectName={project.name}
          initialImageDataUrl={thumbTesterImage}
          onCapture3d={() => viewportRef.current?.captureThumbnail() ?? null}
          onClose={() => setThumbTesterOpen(false)}
        />
      ) : null}
    </div>
  )
}
