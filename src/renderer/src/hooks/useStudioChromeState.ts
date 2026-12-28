import { useEffect, useRef, useState } from 'react'
import type {
  Project,
  ProjectEnvironmentStatus,
  SceneSyncStatus,
  StudioCockpitStatus
} from '@shared/contracts'
import {
  getStudioCache,
  patchStudioCache,
  saveProjectThumbnailFromScreenshot,
  subscribeStudioCache,
  type StudioProjectCache
} from '../lib/studioCache'
import { featureBlockedMessage, isFeatureEnabled, useProjectEnvironment } from '../lib/environment'

const EMPTY_STUDIO_CACHE: StudioProjectCache = {
  status: null,
  selectedStudioId: null,
  consoleText: '',
  clearedBaseline: null,
  screenshot: null,
  updatedAt: 0
}

function mergeStudioStatus(projectId: string, status: StudioCockpitStatus): void {
  const current = getStudioCache(projectId)
  const selectedStudioId =
    current.selectedStudioId &&
    status.studios.some((studio) => studio.id === current.selectedStudioId)
      ? current.selectedStudioId
      : (status.studios[0]?.id ?? null)
  patchStudioCache(projectId, { status, selectedStudioId })
}

export interface StudioChromeState {
  environmentLoading: boolean
  environmentStatus: ProjectEnvironmentStatus | null
  environmentLabel: string
  environmentTitle: string
  studioReady: boolean
  isPlaying: boolean
  rojoEnabled: boolean
  rojoBlockedMessage: string | null
  rojoForThisProject: boolean
  rojoForOtherProject: boolean
  rojoState: string | null
  rojoLabel: string
  sceneStatus: SceneSyncStatus | null
  busy: string | null
  feedback: string | null
  playTitle: string
  captureTitle: string
  rojoTitle: string
  handleTogglePlay: () => Promise<void>
  handleCapture: () => Promise<void>
  handleToggleRojo: () => Promise<void>
  handleOpenStudio: () => Promise<void>
}

export function useStudioChromeState(project: Project | null): StudioChromeState {
  const projectKey = project?.id ?? ''
  const environment = useProjectEnvironment(projectKey)
  const environmentStatus = environment.projectId === projectKey ? environment.status : null
  const rojoEnabled = isFeatureEnabled(environmentStatus, 'studio.rojo')
  const rojoBlockedMessage = featureBlockedMessage(environmentStatus, 'studio.rojo')

  const [cacheState, setCacheState] = useState<{
    projectId: string
    cache: StudioProjectCache
  }>(() => ({
    projectId: projectKey,
    cache: projectKey ? getStudioCache(projectKey) : EMPTY_STUDIO_CACHE
  }))
  const cache =
    cacheState.projectId === projectKey
      ? cacheState.cache
      : projectKey
        ? getStudioCache(projectKey)
        : EMPTY_STUDIO_CACHE

  const [busy, setBusy] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [sceneStatus, setSceneStatus] = useState<SceneSyncStatus | null>(null)

  const projectIdRef = useRef(projectKey)
  projectIdRef.current = projectKey
  const mountedRef = useRef(true)
  const busyRef = useRef<string | null>(null)
  const actionTokenRef = useRef(0)
  const feedbackTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const id = projectKey
    projectIdRef.current = id
    actionTokenRef.current += 1
    busyRef.current = null
    setBusy(null)
    setFeedback(null)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    if (!id) {
      setCacheState({ projectId: '', cache: EMPTY_STUDIO_CACHE })
      setSceneStatus(null)
      return
    }
    setCacheState({ projectId: id, cache: getStudioCache(id) })
    const unsubscribe = subscribeStudioCache((changedProjectId) => {
      if (changedProjectId === id) {
        setCacheState({ projectId: id, cache: getStudioCache(id) })
      }
    })
    let cancelled = false
    void window.roblue.studio
      .status(id, false)
      .then((result) => {
        if (cancelled || projectIdRef.current !== id) {
          return
        }
        if (result.ok) {
          mergeStudioStatus(id, result.value)
        }
      })
      .catch(() => undefined)
    setSceneStatus(null)
    void window.roblue.scene
      .status(id)
      .then((result) => {
        if (!cancelled && projectIdRef.current === id && result.ok) {
          setSceneStatus(result.value)
        }
      })
      .catch(() => undefined)
    const unsubScene = window.roblue.scene.onUpdated((event) => {
      if (event.projectId === id && mountedRef.current) {
        setSceneStatus(event.status)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
      unsubScene()
    }
  }, [projectKey])

  const status = cache.status
  const activeStudio = status
    ? (status.studios.find((studio) => studio.id === cache.selectedStudioId) ??
      status.studios[0] ??
      null)
    : null
  const activeStudioId = activeStudio?.id ?? null
  const studioReady = Boolean(
    status && status.mcp.state === 'connected' && status.mcp.supported && activeStudio
  )
  const isPlaying = Boolean(activeStudio?.isPlaying)
  const rojo = status?.rojo ?? null
  const rojoRunning = rojo?.state === 'running' || rojo?.state === 'starting'
  const rojoForThisProject = Boolean(project && rojoRunning && rojo?.projectId === project.id)
  const rojoForOtherProject = Boolean(
    project && rojoRunning && rojo?.projectId && rojo.projectId !== project.id
  )
  const rojoLabel = rojoForThisProject ? `Rojo :${rojo?.port ?? 34872}` : 'Rojo'

  function showFeedback(message: string): void {
    setFeedback(message)
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null
      if (mountedRef.current) {
        setFeedback(null)
      }
    }, 2000)
  }

  async function handleTogglePlay(): Promise<void> {
    if (!project || !activeStudioId || !studioReady || busyRef.current !== null) {
      return
    }
    const targetProjectId = project.id
    const targetStudioId = activeStudioId
    const isStart = !isPlaying
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'play'
    setBusy('play')
    try {
      const result = await window.roblue.studio.setPlay(targetProjectId, targetStudioId, isStart)
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      }
    } catch {
      // Studio cockpit reports action failures.
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleCapture(): Promise<void> {
    if (!project || !activeStudioId || !studioReady || busyRef.current !== null) {
      return
    }
    const targetProjectId = project.id
    const targetStudioId = activeStudioId
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'capture'
    setBusy('capture')
    try {
      const result = await window.roblue.studio.screenshot(targetProjectId, targetStudioId)
      if (result.ok) {
        patchStudioCache(targetProjectId, { screenshot: result.value })
        saveProjectThumbnailFromScreenshot(targetProjectId, result.value.dataUrl)
        if (projectIdRef.current === targetProjectId && mountedRef.current) {
          showFeedback('Captured')
        }
      }
    } catch {
      // Studio cockpit reports screenshot failures.
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleToggleRojo(): Promise<void> {
    if (!project || rojoForOtherProject || busyRef.current !== null) {
      return
    }
    if (!rojoForThisProject && !rojoEnabled) {
      return
    }
    const targetProjectId = project.id
    const stopping = rojoForThisProject
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'rojo'
    setBusy('rojo')
    try {
      const result = stopping
        ? await window.roblue.studio.rojoStop(targetProjectId)
        : await window.roblue.studio.rojoStart(targetProjectId)
      if (result.ok) {
        mergeStudioStatus(targetProjectId, result.value)
      } else {
        showFeedback(result.error)
      }
    } catch {
      showFeedback('Rojo request failed.')
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  async function handleOpenStudio(): Promise<void> {
    if (!project || !rojoEnabled || busyRef.current !== null) return
    const targetProjectId = project.id
    const token = actionTokenRef.current + 1
    actionTokenRef.current = token
    busyRef.current = 'open-studio'
    setBusy('open-studio')
    try {
      const result = await window.roblue.scene.openInStudio(targetProjectId)
      if (!result.ok) {
        showFeedback(result.error)
        return
      }
      if (projectIdRef.current === targetProjectId && mountedRef.current) {
        setSceneStatus(result.value.status)
        showFeedback(result.value.studioLaunched ? 'Opened Studio' : 'Place ready')
      }
      const studioRes = await window.roblue.studio.status(targetProjectId, true)
      if (studioRes.ok) {
        mergeStudioStatus(targetProjectId, studioRes.value)
      }
    } catch {
      showFeedback('Could not open Studio.')
    } finally {
      if (actionTokenRef.current === token) {
        busyRef.current = null
        if (mountedRef.current) {
          setBusy(null)
        }
      }
    }
  }

  const environmentLabel =
    environment.loading && !environmentStatus
      ? 'Env…'
      : environmentStatus
        ? environmentStatus.ready
          ? 'Env'
          : 'Setup'
        : 'Env'
  const environmentTitle = environmentStatus
    ? environmentStatus.summary
    : (environment.error ?? 'Project environment checklist')
  const playTitle = !studioReady
    ? 'Open a place in Roblox Studio to playtest'
    : isPlaying
      ? 'Stop playtest'
      : 'Start playtest'
  const captureTitle = !studioReady
    ? 'Open a place in Roblox Studio to capture'
    : 'Capture Studio viewport'
  const rojoTitle = rojoForOtherProject
    ? 'Rojo is running for another project.'
    : rojoForThisProject
      ? 'Stop Rojo server'
      : !rojoEnabled
        ? (rojoBlockedMessage ?? 'Rojo is unavailable.')
        : 'Start Rojo server'

  return {
    environmentLoading: environment.loading,
    environmentStatus,
    environmentLabel,
    environmentTitle,
    studioReady,
    isPlaying,
    rojoEnabled,
    rojoBlockedMessage,
    rojoForThisProject,
    rojoForOtherProject,
    rojoState: rojo?.state ?? null,
    rojoLabel,
    sceneStatus,
    busy,
    feedback,
    playTitle,
    captureTitle,
    rojoTitle,
    handleTogglePlay,
    handleCapture,
    handleToggleRojo,
    handleOpenStudio
  }
}
