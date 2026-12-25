import { useEffect, useRef, useState } from 'react'
import type {
  Project,
  RojoServerStatus,
  SceneSyncStatus,
  StudioCockpitStatus,
  StudioScreenshotResult
} from '@shared/contracts'
import { Icon } from './Icon'
import { StatusPill, type Tone } from './StatusPill'
import {
  getStudioCache,
  patchStudioCache,
  saveProjectThumbnailFromScreenshot,
  subscribeStudioCache
} from '../lib/studioCache'
import {
  featureBlockedMessage,
  isFeatureEnabled,
  useProjectEnvironment
} from '../lib/environment'
import '../styles/views-quiet-studio.css'

interface StudioViewProps {
  project: Project | null
  onGoProjects: () => void
}

type StatusMode = 'initial' | 'refresh' | 'poll'

const EMPTY_CONSOLE =
  'No console output yet. Run scripts or start a playtest in Studio to see output here.'

const MAX_CONSOLE_CHARS = 200_000
const CONSOLE_STICK_THRESHOLD_PX = 24

interface StudioConsoleAux {
  rawConsole: string
  consoleUpdatedAt: string | null
}

// Console polling helpers that complement the shared studio cache while the
// user switches views. The shared snapshot lives in studioCache so the top
// bar, command palette, and Studio cockpit stay in sync.
const studioConsoleAux = new Map<string, StudioConsoleAux>()

const ROJO_STATE_LABELS: Record<RojoServerStatus['state'], string> = {
  stopped: 'Stopped',
  starting: 'Starting',
  running: 'Running',
  error: 'Error',
  unavailable: 'Unavailable'
}

function rojoTone(state: RojoServerStatus['state']): Tone {
  switch (state) {
    case 'running':
      return 'success'
    case 'starting':
      return 'accent'
    case 'error':
      return 'danger'
    case 'unavailable':
      return 'warning'
    default:
      return 'neutral'
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unexpected error.'
}

function joinConsoleText(previous: string, addition: string): string {
  if (!addition) return previous
  if (!previous) return addition
  const separator = previous.endsWith('\n') || addition.startsWith('\n') ? '' : '\n'
  return `${previous}${separator}${addition}`
}

function mergeConsoleText(previous: string, incoming: string): string {
  if (!incoming) return previous
  if (!previous) return incoming
  if (incoming === previous) return previous
  // Studio returns cumulative snapshots, so a longer snapshot that starts with
  // the previous one supersedes it. Repeated log lines are preserved because
  // the whole prefix is compared, never a substring.
  if (incoming.startsWith(previous)) return incoming

  // Rolling snapshots or chunked output: strip the longest suffix of previous
  // that overlaps the start of incoming before appending the remainder.
  const maxOverlap = Math.min(previous.length, incoming.length)
  for (let length = maxOverlap; length > 0; length -= 1) {
    if (previous.endsWith(incoming.slice(0, length))) {
      const remainder = incoming.slice(length)
      if (!remainder) {
        // The whole chunk already sits at the tail of previous. It may still
        // be a genuinely repeated line (e.g. "Hit!"), so never drop it.
        return joinConsoleText(previous, incoming)
      }
      return joinConsoleText(previous, remainder)
    }
  }
  return joinConsoleText(previous, incoming)
}

function capConsoleText(text: string): string {
  return text.length > MAX_CONSOLE_CHARS ? text.slice(text.length - MAX_CONSOLE_CHARS) : text
}

export function StudioView({ project, onGoProjects }: StudioViewProps): React.JSX.Element {
  const projectId = project?.id ?? ''
  const projectExists = project?.exists ?? false
  const envState = useProjectEnvironment(projectId)
  const envStatus = envState.projectId === projectId ? envState.status : null
  const rojoEnabled = isFeatureEnabled(envStatus, 'studio.rojo')
  const rojoBlockedMessage = featureBlockedMessage(envStatus, 'studio.rojo')
  const initialCache = projectId ? getStudioCache(projectId) : undefined
  const initialAux = projectId ? studioConsoleAux.get(projectId) : undefined
  const [status, setStatus] = useState<StudioCockpitStatus | null>(
    initialCache?.status ?? null
  )
  const [loading, setLoading] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [selectedStudioId, setSelectedStudioId] = useState(
    initialCache?.selectedStudioId ?? ''
  )
  const [consoleText, setConsoleText] = useState(initialCache?.consoleText ?? '')
  const [consoleUpdatedAt, setConsoleUpdatedAt] = useState<string | null>(
    initialAux?.consoleUpdatedAt ?? null
  )
  const [consoleError, setConsoleError] = useState<string | null>(null)
  const [consoleRefreshing, setConsoleRefreshing] = useState(false)
  const [screenshot, setScreenshot] = useState<StudioScreenshotResult | null>(
    initialCache?.screenshot ?? null
  )
  const [sceneStatus, setSceneStatus] = useState<SceneSyncStatus | null>(null)
  const [sceneBusy, setSceneBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!projectId || !projectExists) {
      setSceneStatus(null)
      return
    }
    let cancelled = false
    void window.placewright.scene
      .status(projectId)
      .then((res) => {
        if (!cancelled && projectIdRef.current === projectId && res.ok) {
          setSceneStatus(res.value)
        }
      })
      .catch(() => undefined)
    const unsubscribe = window.placewright.scene.onUpdated((event) => {
      if (event.projectId === projectId && mountedRef.current) {
        setSceneStatus(event.status)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [projectId, projectExists])

  async function handleOpenPlaceInStudio(): Promise<void> {
    if (!projectId || sceneBusy || !rojoEnabled) return
    setActionError(null)
    setNotice(null)
    setSceneBusy('open')
    try {
      const res = await window.placewright.scene.openInStudio(projectId)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setSceneStatus(res.value.status)
      setNotice(res.value.message)
      const studioRes = await window.placewright.studio.status(projectId, true)
      if (studioRes.ok) {
        setStatus(studioRes.value)
        patchStudioCache(projectId, { status: studioRes.value })
      }
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setSceneBusy(null)
    }
  }

  async function handleRebuildPlace(): Promise<void> {
    if (!projectId || sceneBusy || !rojoEnabled) return
    setActionError(null)
    setNotice(null)
    setSceneBusy('build')
    try {
      const res = await window.placewright.scene.buildPlace(projectId)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setSceneStatus(res.value)
      setNotice('Rebuilt canonical place file from current code and scene.')
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setSceneBusy(null)
    }
  }

  async function handleSyncSceneFromStudio(): Promise<void> {
    if (!projectId || sceneBusy || !rojoEnabled) return
    setActionError(null)
    setNotice(null)
    setSceneBusy('sync')
    try {
      const res = await window.placewright.scene.syncFromStudio(projectId)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setSceneStatus(res.value.status)
      setNotice(
        res.value.changedFiles.length > 0
          ? `Synced ${res.value.changedFiles.length} scene file(s) back into Git.`
          : 'Scene is already up to date with Git.'
      )
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      if (mountedRef.current) setSceneBusy(null)
    }
  }

  async function handleToggleAutoSync(enabled: boolean): Promise<void> {
    setActionError(null)
    try {
      const res = await window.placewright.scene.setAutoSync(enabled)
      if (!res.ok) {
        setActionError(res.error)
        return
      }
      setSceneStatus((prev) => (prev ? { ...prev, autoSyncOnSave: res.value } : prev))
    } catch (caught) {
      setActionError(errorMessage(caught))
    }
  }

  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const mountedRef = useRef(true)
  const busyActionRef = useRef<string | null>(null)
  busyActionRef.current = busyAction
  const actionTokenRef = useRef(0)
  const selectedStudioIdRef = useRef(selectedStudioId)
  selectedStudioIdRef.current = selectedStudioId
  const statusInFlightRef = useRef(false)
  const statusRequestSeqRef = useRef(0)
  const pendingRefreshRef = useRef(false)
  const consoleTextRef = useRef(consoleText)
  consoleTextRef.current = consoleText
  const rawConsoleRef = useRef(initialAux?.rawConsole ?? '')
  const clearedBaselineRef = useRef<string | null>(initialCache?.clearedBaseline ?? null)
  const consoleRequestSeqRef = useRef(0)
  const consoleInFlightRef = useRef(0)
  const pendingConsoleRefreshRef = useRef(false)
  const consoleRef = useRef<HTMLPreElement>(null)
  const stickToBottomRef = useRef(true)

  const activeStudio = status
    ? status.studios.find((studio) => studio.id === selectedStudioId) ??
      status.studios[0] ??
      null
    : null
  const studioReady = Boolean(
    status &&
      status.mcp.state === 'connected' &&
      status.mcp.supported &&
      activeStudio !== null
  )
  const busy = busyAction !== null
  const rojo = status?.rojo ?? null
  const rojoRunning = rojo?.state === 'running' || rojo?.state === 'starting'
  const rojoForOtherProject = Boolean(
    rojoRunning && rojo?.projectId && rojo.projectId !== projectId
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Mirror Studio actions triggered from the top bar, command palette, or
  // chat surfaces into the cockpit as soon as they update the shared cache.
  useEffect(() => {
    if (!projectId) {
      return
    }
    const id = projectId
    return subscribeStudioCache((changedProjectId) => {
      if (changedProjectId !== id || !mountedRef.current || projectIdRef.current !== id) {
        return
      }
      const cache = getStudioCache(id)
      setStatus((previous) => (previous === cache.status ? previous : cache.status))
      const nextSelected = cache.selectedStudioId ?? ''
      if (nextSelected !== selectedStudioIdRef.current) {
        selectedStudioIdRef.current = nextSelected
        setSelectedStudioId(nextSelected)
        resetConsoleView()
        setScreenshot(null)
        studioConsoleAux.set(id, { rawConsole: '', consoleUpdatedAt: null })
        patchStudioCache(id, { consoleText: '', clearedBaseline: null, screenshot: null })
      }
      if (cache.consoleText !== consoleTextRef.current) {
        consoleTextRef.current = cache.consoleText
        setConsoleText(cache.consoleText)
        rawConsoleRef.current = cache.consoleText
      }
      if (cache.clearedBaseline !== clearedBaselineRef.current) {
        clearedBaselineRef.current = cache.clearedBaseline
      }
      setScreenshot((previous) =>
        previous === cache.screenshot ? previous : cache.screenshot
      )
    })
  }, [projectId])

  // Keep the console pinned to the bottom while the user is already near it.
  useEffect(() => {
    if (!stickToBottomRef.current) {
      return
    }
    const element = consoleRef.current
    if (element) {
      element.scrollTop = element.scrollHeight
    }
  }, [consoleText, selectedStudioId, studioReady])

  function resetConsoleView(): void {
    consoleRequestSeqRef.current += 1
    consoleInFlightRef.current = 0
    pendingConsoleRefreshRef.current = false
    rawConsoleRef.current = ''
    clearedBaselineRef.current = null
    consoleTextRef.current = ''
    stickToBottomRef.current = true
    setConsoleText('')
    setConsoleUpdatedAt(null)
    setConsoleError(null)
    setConsoleRefreshing(false)
  }

  function applyConsoleOutput(raw: string, capturedAt: string): void {
    const cleared = clearedBaselineRef.current
    const previousRaw = rawConsoleRef.current
    let nextVisible: string

    if (cleared !== null) {
      if (raw.startsWith(cleared)) {
        // Cumulative output: show only what Studio appended after Clear.
        nextVisible = raw.slice(cleared.length)
      } else {
        // Studio cleared/restarted its console or trimmed its buffer past the
        // cleared baseline. Drop the stale baseline and fall back cleanly.
        clearedBaselineRef.current = null
        nextVisible =
          raw.length <= cleared.length ? raw : mergeConsoleText(consoleTextRef.current, raw)
      }
    } else if (!previousRaw || raw.startsWith(previousRaw)) {
      nextVisible = raw
    } else if (raw.length < previousRaw.length) {
      // Studio restarted or cleared its console; replace instead of appending.
      nextVisible = raw
    } else {
      // Rolling window: preserve earlier lines and merge the overlap.
      nextVisible = mergeConsoleText(consoleTextRef.current, raw)
    }

    rawConsoleRef.current = raw
    const capped = capConsoleText(nextVisible)
    consoleTextRef.current = capped
    setConsoleText(capped)
    setConsoleUpdatedAt(capturedAt)
    const id = projectIdRef.current
    if (id) {
      studioConsoleAux.set(id, { rawConsole: raw, consoleUpdatedAt: capturedAt })
      patchStudioCache(id, {
        consoleText: capped,
        clearedBaseline: clearedBaselineRef.current
      })
    }
  }

  function applyStatus(next: StudioCockpitStatus): void {
    setStatus(next)
    const currentSelected = selectedStudioIdRef.current
    const stillExists =
      currentSelected !== '' && next.studios.some((studio) => studio.id === currentSelected)
    const nextSelected = stillExists ? currentSelected : next.studios[0]?.id ?? ''
    let resetConsole = false
    if (nextSelected !== currentSelected) {
      selectedStudioIdRef.current = nextSelected
      setSelectedStudioId(nextSelected)
      resetConsoleView()
      setScreenshot(null)
      resetConsole = true
    }
    if (next.studios.length === 0) {
      resetConsoleView()
      setScreenshot(null)
      resetConsole = true
    }
    const id = projectIdRef.current
    if (id) {
      const patch: {
        status: StudioCockpitStatus
        selectedStudioId: string | null
        consoleText?: string
        clearedBaseline?: string | null
        screenshot?: StudioScreenshotResult | null
      } = {
        status: next,
        selectedStudioId: nextSelected || null
      }
      if (resetConsole) {
        studioConsoleAux.set(id, { rawConsole: '', consoleUpdatedAt: null })
        patch.consoleText = ''
        patch.clearedBaseline = null
        patch.screenshot = null
      }
      patchStudioCache(id, patch)
    }
  }

  async function fetchStatus(mode: StatusMode): Promise<void> {
    const id = projectIdRef.current
    if (!id) return
    if (statusInFlightRef.current) {
      if (mode === 'refresh') {
        pendingRefreshRef.current = true
        setLoading(true)
      }
      return
    }
    const requestSeq = statusRequestSeqRef.current + 1
    statusRequestSeqRef.current = requestSeq
    statusInFlightRef.current = true
    if (mode !== 'poll') {
      setLoading(true)
    }
    try {
      const result = await window.placewright.studio.status(id, mode === 'refresh')
      if (!mountedRef.current || projectIdRef.current !== id) return
      if (requestSeq !== statusRequestSeqRef.current) return
      if (!result.ok) {
        setStatusError(result.error)
        return
      }
      setStatusError(null)
      applyStatus(result.value)
    } catch (caught) {
      if (
        mountedRef.current &&
        projectIdRef.current === id &&
        requestSeq === statusRequestSeqRef.current
      ) {
        setStatusError(errorMessage(caught))
      }
    } finally {
      if (requestSeq === statusRequestSeqRef.current) {
        statusInFlightRef.current = false
        if (
          mode !== 'poll' &&
          !pendingRefreshRef.current &&
          mountedRef.current &&
          projectIdRef.current === id
        ) {
          setLoading(false)
        }
        if (pendingRefreshRef.current) {
          pendingRefreshRef.current = false
          if (mountedRef.current && projectIdRef.current === id) {
            void fetchStatus('refresh')
          }
        }
      }
    }
  }

  useEffect(() => {
    const cached = projectId ? getStudioCache(projectId) : undefined
    const aux = projectId ? studioConsoleAux.get(projectId) : undefined
    setLoading(false)
    setStatusError(null)
    setActionError(null)
    setNotice(null)
    setBusyAction(null)
    busyActionRef.current = null
    actionTokenRef.current += 1
    statusRequestSeqRef.current += 1
    statusInFlightRef.current = false
    pendingRefreshRef.current = false
    resetConsoleView()
    const cachedStudioId = cached?.selectedStudioId ?? ''
    selectedStudioIdRef.current = cachedStudioId
    setSelectedStudioId(cachedStudioId)
    const cachedConsoleText = cached?.consoleText ?? ''
    consoleTextRef.current = cachedConsoleText
    setConsoleText(cachedConsoleText)
    rawConsoleRef.current = aux?.rawConsole ?? ''
    clearedBaselineRef.current = cached?.clearedBaseline ?? null
    setConsoleUpdatedAt(aux?.consoleUpdatedAt ?? null)
    setScreenshot(cached?.screenshot ?? null)
    setStatus(cached?.status ?? null)
    if (!projectId || !projectExists) {
      return
    }
    void fetchStatus('initial')
    // Fetch is intentionally scoped to project changes; later refreshes use polling
    // and explicit refresh actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectExists])

  useEffect(() => {
    if (!projectId || !projectExists) {
      return
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && busyActionRef.current === null) {
        void fetchStatus('poll')
      }
    }, 2500)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectExists])

  // Console polling is tied to the selected studio and only runs while the
  // MCP connection reports a supported, active Studio instance.
  useEffect(() => {
    if (!studioReady || !activeStudio) {
      return
    }
    const requestProjectId = projectId
    const studioId = activeStudio.id
    let cancelled = false

    function pollConsole(): void {
      if (cancelled || document.visibilityState !== 'visible') return
      if (consoleInFlightRef.current !== 0) return
      void runConsoleRequest(requestProjectId, studioId, false)
    }

    pollConsole()
    const timer = window.setInterval(pollConsole, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      // Invalidate any request that is still in flight for this studio.
      consoleRequestSeqRef.current += 1
      consoleInFlightRef.current = 0
      pendingConsoleRefreshRef.current = false
      setConsoleRefreshing(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, activeStudio?.id, studioReady])

  async function runConsoleRequest(
    targetProjectId: string,
    targetStudioId: string,
    manual: boolean
  ): Promise<void> {
    if (consoleInFlightRef.current !== 0) {
      if (manual) {
        pendingConsoleRefreshRef.current = true
        setConsoleRefreshing(true)
      }
      return
    }
    const requestSeq = consoleRequestSeqRef.current + 1
    consoleRequestSeqRef.current = requestSeq
    consoleInFlightRef.current = requestSeq
    if (manual) {
      setConsoleRefreshing(true)
    }
    const isCurrent = (): boolean =>
      mountedRef.current &&
      projectIdRef.current === targetProjectId &&
      selectedStudioIdRef.current === targetStudioId &&
      consoleRequestSeqRef.current === requestSeq
    try {
      const result = await window.placewright.studio.console(targetProjectId, targetStudioId)
      if (!isCurrent()) return
      if (!result.ok) {
        setConsoleError(result.error)
        return
      }
      setConsoleError(null)
      applyConsoleOutput(result.value.text, result.value.capturedAt)
    } catch (caught) {
      if (isCurrent()) {
        setConsoleError(errorMessage(caught))
      }
    } finally {
      if (consoleInFlightRef.current === requestSeq) {
        consoleInFlightRef.current = 0
      }
      if (consoleRequestSeqRef.current === requestSeq) {
        if (pendingConsoleRefreshRef.current) {
          pendingConsoleRefreshRef.current = false
          const nextProjectId = projectIdRef.current
          const nextStudioId = selectedStudioIdRef.current
          if (mountedRef.current && nextProjectId && nextStudioId) {
            void runConsoleRequest(nextProjectId, nextStudioId, true)
          } else {
            setConsoleRefreshing(false)
          }
        } else if (manual) {
          setConsoleRefreshing(false)
        }
      }
    }
  }

  async function perform<T>(
    key: string,
    targetProjectId: string,
    targetStudioId: string | null,
    task: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>
  ): Promise<T | null> {
    if (busyActionRef.current) {
      return null
    }
    const actionToken = actionTokenRef.current + 1
    actionTokenRef.current = actionToken
    busyActionRef.current = key
    setBusyAction(key)
    setActionError(null)
    setNotice(null)
    const isCurrent = (): boolean =>
      mountedRef.current &&
      projectIdRef.current === targetProjectId &&
      (targetStudioId === null || selectedStudioIdRef.current === targetStudioId)
    try {
      const result = await task()
      if (!isCurrent()) {
        return null
      }
      if (!result.ok) {
        setActionError(result.error)
        return null
      }
      return result.value
    } catch (caught) {
      if (isCurrent()) {
        setActionError(errorMessage(caught))
      }
      return null
    } finally {
      if (actionTokenRef.current === actionToken) {
        busyActionRef.current = null
        if (mountedRef.current) {
          setBusyAction(null)
        }
      }
    }
  }

  function handleRefresh(): void {
    setActionError(null)
    setStatusError(null)
    void fetchStatus('refresh')
  }

  async function handleRojoStart(): Promise<void> {
    if (!projectId) return
    const targetProjectId = projectId
    const value = await perform('rojo-start', targetProjectId, null, () =>
      window.placewright.studio.rojoStart(targetProjectId)
    )
    if (!mountedRef.current || projectIdRef.current !== targetProjectId) return
    if (value) {
      applyStatus(value)
      setNotice('Rojo server started.')
    } else {
      void fetchStatus('poll')
    }
  }

  async function handleRojoStop(): Promise<void> {
    if (!projectId) return
    const targetProjectId = projectId
    const value = await perform('rojo-stop', targetProjectId, null, () =>
      window.placewright.studio.rojoStop(targetProjectId)
    )
    if (!mountedRef.current || projectIdRef.current !== targetProjectId) return
    if (value) {
      applyStatus(value)
      setNotice('Rojo server stopped.')
    }
  }

  async function handlePlay(isStart: boolean): Promise<void> {
    if (!projectId || !activeStudio) return
    const targetProjectId = projectId
    const targetStudioId = activeStudio.id
    const value = await perform(
      isStart ? 'play-start' : 'play-stop',
      targetProjectId,
      targetStudioId,
      () => window.placewright.studio.setPlay(targetProjectId, targetStudioId, isStart)
    )
    if (
      !mountedRef.current ||
      projectIdRef.current !== targetProjectId ||
      selectedStudioIdRef.current !== targetStudioId
    ) {
      return
    }
    if (value) {
      applyStatus(value)
      setNotice(isStart ? 'Playtest started.' : 'Playtest stopped.')
    } else {
      void fetchStatus('poll')
    }
  }

  async function handleCapture(): Promise<void> {
    if (!projectId || !activeStudio) return
    const targetProjectId = projectId
    const targetStudioId = activeStudio.id
    const value = await perform('screenshot', targetProjectId, targetStudioId, () =>
      window.placewright.studio.screenshot(targetProjectId, targetStudioId)
    )
    if (
      !mountedRef.current ||
      projectIdRef.current !== targetProjectId ||
      selectedStudioIdRef.current !== targetStudioId
    ) {
      return
    }
    if (value) {
      setScreenshot(value)
      saveProjectThumbnailFromScreenshot(targetProjectId, value.dataUrl)
      patchStudioCache(targetProjectId, { screenshot: value })
      setNotice('Screenshot captured.')
    }
  }

  async function handleSaveScreenshot(): Promise<void> {
    if (!projectId || !project || !screenshot) return
    const targetProjectId = projectId
    const screenshotDataUrl = screenshot.dataUrl
    const suggestedName = `${project.name}-studio`
    const value = await perform('save-screenshot', targetProjectId, null, () =>
      window.placewright.studio.saveScreenshot(targetProjectId, screenshotDataUrl, suggestedName)
    )
    if (!mountedRef.current || projectIdRef.current !== targetProjectId) return
    if (!value) return
    if (value.saved && value.path) {
      setNotice(`Screenshot saved to ${value.path}`)
    } else if (value.saved) {
      setNotice('Screenshot saved.')
    } else {
      setNotice('Screenshot save canceled.')
    }
  }

  function handleRefreshConsole(): void {
    if (!projectId || !activeStudio) return
    const targetProjectId = projectId
    const targetStudioId = activeStudio.id
    void runConsoleRequest(targetProjectId, targetStudioId, true)
  }

  function handleClearConsole(): void {
    consoleRequestSeqRef.current += 1
    consoleInFlightRef.current = 0
    pendingConsoleRefreshRef.current = false
    const clearedBaseline = rawConsoleRef.current || consoleTextRef.current
    clearedBaselineRef.current = clearedBaseline
    consoleTextRef.current = ''
    stickToBottomRef.current = true
    setConsoleText('')
    setConsoleUpdatedAt(null)
    setConsoleError(null)
    setConsoleRefreshing(false)
    const id = projectIdRef.current
    if (id) {
      studioConsoleAux.set(id, { rawConsole: rawConsoleRef.current, consoleUpdatedAt: null })
      patchStudioCache(id, { consoleText: '', clearedBaseline })
    }
  }

  function handleConsoleScroll(): void {
    const element = consoleRef.current
    if (!element) return
    stickToBottomRef.current =
      element.scrollHeight - element.scrollTop - element.clientHeight <=
      CONSOLE_STICK_THRESHOLD_PX
  }

  function handleCompleteSelectStudio(studioId: string): void {
    if (studioId === selectedStudioIdRef.current) return
    selectedStudioIdRef.current = studioId
    setSelectedStudioId(studioId)
    resetConsoleView()
    setScreenshot(null)
    const id = projectIdRef.current
    if (id) {
      studioConsoleAux.set(id, { rawConsole: '', consoleUpdatedAt: null })
      patchStudioCache(id, {
        selectedStudioId: studioId,
        consoleText: '',
        clearedBaseline: null,
        screenshot: null
      })
    }
  }

  let studioPillLabel = 'Studio closed'
  let studioPillTone: Tone = 'warning'
  if (status) {
    if (!status.installation.installed || status.mcp.state === 'unavailable') {
      studioPillLabel = 'Unavailable'
      studioPillTone = 'warning'
    } else if (status.mcp.state === 'error') {
      studioPillLabel = 'MCP error'
      studioPillTone = 'danger'
    } else if (status.mcp.state === 'unsupported' || !status.mcp.supported) {
      studioPillLabel = 'Unsupported'
      studioPillTone = 'danger'
    } else if (!activeStudio) {
      studioPillLabel = status.studioProcessRunning ? 'No active place' : 'Studio closed'
      studioPillTone = 'warning'
    } else if (activeStudio.isPlaying) {
      studioPillLabel = 'Playing'
      studioPillTone = 'success'
    } else {
      studioPillLabel = 'Ready'
      studioPillTone = 'success'
    }
  }

  return (
    <div className="view studio-view">
      <header className="page-header code-page-header">
        <div>
          <p className="eyebrow">Studio cockpit</p>
          <h1>Studio</h1>
          <p className="page-subtitle">
            Run a Rojo server for the project, connect to Roblox Studio through Studio MCP, start
            or stop playtests, stream console output, and capture screenshots.
          </p>
        </div>
        <div className="studio-header__actions">
          {project ? (
            <div className="project-context" title={project.path}>
              <Icon name="folder" size={16} />
              <div className="project-context__text">
                <span>{project.name}</span>
                <code>{project.path}</code>
              </div>
            </div>
          ) : null}
          {project && project.exists ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={handleRefresh}
              disabled={loading || busy}
              data-testid="studio-refresh"
            >
              <Icon name="refresh" size={14} />
              {loading ? 'Refreshing…' : 'Refresh cockpit'}
            </button>
          ) : null}
        </div>
      </header>

      {!project ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="studio" size={26} />
          </div>
          <p className="eyebrow">No active project</p>
          <h2>Open a project to use the Studio cockpit</h2>
          <p>
            The cockpit connects the active project to Rojo and Roblox Studio. Open or add a
            project, then return here to start Rojo and playtest.
          </p>
          <button type="button" className="btn btn--primary" onClick={onGoProjects}>
            <Icon name="folder" size={16} />
            Go to Projects
          </button>
        </section>
      ) : !project.exists ? (
        <div className="chat-inline-warning" role="alert">
          <Icon name="alert" size={16} />
          <span>
            Project folder not found: <code>{project.path}</code>. Reconnect the project before
            using the Studio cockpit.
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={onGoProjects}
          >
            Go to Projects
          </button>
        </div>
      ) : loading && !status ? (
        <div className="studio-loading card" role="status">
          <span className="spinner" aria-hidden="true" />
          <p>Checking Rojo and Roblox Studio…</p>
        </div>
      ) : !status ? (
        <section className="chat-empty card">
          <div className="chat-empty__glyph" aria-hidden="true">
            <Icon name="alert" size={26} />
          </div>
          <p className="eyebrow">Studio cockpit</p>
          <h2>Could not read cockpit status</h2>
          <p>{statusError ?? 'Studio status is unavailable.'}</p>
          <button type="button" className="btn btn--primary" onClick={handleRefresh}>
            <Icon name="refresh" size={16} />
            Retry
          </button>
        </section>
      ) : (
        <>
          {statusError ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{statusError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio status error"
                onClick={() => setStatusError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {actionError ? (
            <div className="notice notice--danger git-banner" role="alert">
              <Icon name="alert" size={15} />
              <span>{actionError}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio action error"
                onClick={() => setActionError(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--info git-banner" role="status">
              <Icon name="check" size={15} />
              <span>{notice}</span>
              <button
                type="button"
                className="global-error__close"
                aria-label="Dismiss Studio notice"
                onClick={() => setNotice(null)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}

          <div className="studio-grid">
            <section
              className="card studio-card"
              data-testid="studio-scene-card"
              style={{ gridColumn: '1 / -1' }}
            >
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="studio" size={20} />
                  </div>
                  <div>
                    <h2>Unified Code &amp; Scene Sync</h2>
                    <p>
                      Build a fresh place from Git, open it in Studio with Rojo serve, and sync
                      Studio edits back into <code>scene/</code>.
                    </p>
                  </div>
                </div>
                <StatusPill
                  tone={
                    sceneStatus?.unsyncedStudioChanges
                      ? 'warning'
                      : sceneStatus?.placeFileExists
                        ? 'success'
                        : 'neutral'
                  }
                  dot
                >
                  {sceneStatus?.unsyncedStudioChanges
                    ? 'Unsynced Studio edits'
                    : sceneStatus?.placeFileExists
                      ? 'In sync'
                      : 'Not built yet'}
                </StatusPill>
              </div>
              <dl className="detail-grid detail-grid--compact">
                <div className="detail-grid__wide">
                  <dt>Place file</dt>
                  <dd>
                    <code>{sceneStatus?.placeFilePath ?? 'build/<Project>.rbxlx'}</code>
                  </dd>
                </div>
                <div>
                  <dt>Last built</dt>
                  <dd>
                    {sceneStatus?.lastBuiltAt
                      ? new Date(sceneStatus.lastBuiltAt).toLocaleTimeString()
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Last synced</dt>
                  <dd>
                    {sceneStatus?.lastSyncedAt
                      ? `${new Date(sceneStatus.lastSyncedAt).toLocaleTimeString()}${
                          sceneStatus.lastSyncSummary ? ` · ${sceneStatus.lastSyncSummary}` : ''
                        }`
                      : '—'}
                  </dd>
                </div>
              </dl>
              <div className="studio-card__actions" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginTop: '10px' }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => void handleOpenPlaceInStudio()}
                  disabled={sceneBusy !== null || !rojoEnabled}
                  title={!rojoEnabled ? (rojoBlockedMessage ?? 'Install Rojo & plugin first.') : undefined}
                  data-testid="studio-open-place"
                >
                  <Icon name="studio" size={14} />
                  {sceneBusy === 'open' ? 'Opening…' : 'Open in Studio'}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() => void handleRebuildPlace()}
                  disabled={sceneBusy !== null || !rojoEnabled}
                  data-testid="studio-rebuild-place"
                >
                  <Icon name="refresh" size={14} />
                  {sceneBusy === 'build' ? 'Building…' : 'Rebuild Place'}
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--small"
                  onClick={() => void handleSyncSceneFromStudio()}
                  disabled={sceneBusy !== null || !rojoEnabled || !sceneStatus?.placeFileExists}
                  data-testid="studio-sync-scene"
                >
                  <Icon name="arrowDown" size={14} />
                  {sceneBusy === 'sync' ? 'Syncing…' : 'Sync Scene from Studio'}
                </button>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', fontSize: '12px', color: 'var(--text-soft)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={sceneStatus?.autoSyncOnSave ?? true}
                    onChange={(event) => void handleToggleAutoSync(event.target.checked)}
                    data-testid="studio-auto-sync-toggle"
                  />
                  Auto-syncback on Studio Save
                </label>
              </div>
            </section>

            <section className="card studio-card" data-testid="studio-rojo-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="terminal" size={20} />
                  </div>
                  <div>
                    <h2>Rojo server</h2>
                    <p>Sync the project into Studio through a local Rojo server</p>
                  </div>
                </div>
                {rojo ? (
                  <StatusPill tone={rojoTone(rojo.state)} dot>
                    {ROJO_STATE_LABELS[rojo.state]}
                  </StatusPill>
                ) : null}
              </div>

              {rojo ? (
                <>
                  <dl className="detail-grid studio-details">
                    <div>
                      <dt>Version</dt>
                      <dd>{rojo.version ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>Project file</dt>
                      <dd>
                        <code>{rojo.projectFile ?? '—'}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Port</dt>
                      <dd>{rojo.port ?? '—'}</dd>
                    </div>
                    <div>
                      <dt>PID</dt>
                      <dd>{rojo.pid ?? '—'}</dd>
                    </div>
                    {rojo.url ? (
                      <div className="detail-grid__wide">
                        <dt>URL</dt>
                        <dd>
                          <code>{rojo.url}</code>
                        </dd>
                      </div>
                    ) : null}
                    {rojo.launcher ? (
                      <div className="detail-grid__wide">
                        <dt>Launcher</dt>
                        <dd>
                          <code>{rojo.launcher}</code>
                        </dd>
                      </div>
                    ) : null}
                  </dl>

                  {rojoForOtherProject ? (
                    <div className="notice notice--warning" role="status">
                      <Icon name="info" size={15} />
                      <span>
                        Rojo is currently running for another project. Stop that server before
                        starting Rojo for this project.
                      </span>
                    </div>
                  ) : null}
                  {rojo.message ? (
                    <div
                      className={`notice ${
                        rojo.state === 'error' ? 'notice--danger' : 'notice--warning'
                      }`}
                      role="status"
                    >
                      <Icon name="alert" size={15} />
                      <span>{rojo.message}</span>
                    </div>
                  ) : null}
                  {rojo.state === 'running' && rojo.url ? (
                    <p className="studio-card__hint">
                      Rojo is serving the project at <code>{rojo.url}</code>. Connect the Rojo
                      plugin in Studio to sync files.
                    </p>
                  ) : null}
                  {rojo.output.length > 0 ? (
                    <pre
                      className="studio-rojo-output"
                      data-testid="studio-rojo-output"
                      aria-label="Rojo server output"
                      tabIndex={0}
                    >
                      {rojo.output.slice(-12).join('\n')}
                    </pre>
                  ) : null}

                  <div className="studio-card__actions">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handleRojoStart()}
                      disabled={busy || rojoRunning || !rojoEnabled}
                      title={
                        rojoEnabled
                          ? 'Start the Rojo server for this project'
                          : (rojoBlockedMessage ??
                            'Rojo is not available for this project')
                      }
                      data-testid="rojo-start"
                    >
                      <Icon name="play" size={14} />
                      {busyAction === 'rojo-start' ? 'Starting…' : 'Start Rojo'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handleRojoStop()}
                      disabled={busy || !rojoRunning}
                      data-testid="rojo-stop"
                    >
                      <Icon name="stop" size={14} />
                      {busyAction === 'rojo-stop' ? 'Stopping…' : 'Stop Rojo'}
                    </button>
                  </div>
                </>
              ) : null}
            </section>

            <section className="card studio-card" data-testid="studio-connection-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="plug" size={20} />
                  </div>
                  <div>
                    <h2>Roblox Studio</h2>
                    <p>Studio MCP connection, active instances, and playtest controls</p>
                  </div>
                </div>
                <StatusPill tone={studioPillTone} dot>
                  {studioPillLabel}
                </StatusPill>
              </div>

              {status.message ? (
                <div
                  className={`notice ${
                    status.mcp.state === 'error' ||
                    status.mcp.state === 'unsupported' ||
                    !status.installation.installed
                      ? 'notice--danger'
                      : 'notice--warning'
                  }`}
                  role="status"
                  data-testid="studio-state-message"
                >
                  <Icon
                    name={
                      status.mcp.state === 'error' || status.mcp.state === 'unsupported'
                        ? 'alert'
                        : 'info'
                    }
                    size={15}
                  />
                  <span>{status.message}</span>
                </div>
              ) : (
                <div className="notice notice--info" role="status" data-testid="studio-state-message">
                  <Icon name="check" size={15} />
                  <span>Studio MCP connected and an active Studio instance is ready.</span>
                </div>
              )}

              <dl className="detail-grid studio-details">
                <div>
                  <dt>Studio MCP</dt>
                  <dd>
                    {status.mcp.state === 'connected'
                      ? 'Connected'
                      : status.mcp.state === 'unsupported'
                        ? 'Unsupported'
                        : status.mcp.state === 'error'
                          ? 'Error'
                          : 'Unavailable'}
                  </dd>
                </div>
                <div>
                  <dt>Protocol</dt>
                  <dd>{status.mcp.protocolVersion ?? '—'}</dd>
                </div>
                <div>
                  <dt>Server</dt>
                  <dd>
                    {status.mcp.serverName
                      ? `${status.mcp.serverName}${
                          status.mcp.serverVersion ? ` ${status.mcp.serverVersion}` : ''
                        }`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>Tools</dt>
                  <dd>
                    {status.mcp.toolCount > 0
                      ? `${status.mcp.toolCount} available`
                      : '—'}
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Studio process</dt>
                  <dd>
                    {status.studioProcessRunning === true
                      ? 'Running'
                      : status.studioProcessRunning === false
                        ? 'Not running'
                        : 'Unknown'}
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Installation</dt>
                  <dd>
                    <code>{status.installation.versionDir ?? 'Not found'}</code>
                  </dd>
                </div>
                <div className="detail-grid__wide">
                  <dt>Studio MCP path</dt>
                  <dd>
                    <code>{status.installation.mcpExecutable ?? 'Not found'}</code>
                  </dd>
                </div>
              </dl>

              {activeStudio ? (
                <div className="studio-instance" data-testid="studio-instance">
                  <div className="studio-instance__top">
                    {status.studios.length > 1 ? (
                      <>
                        <label htmlFor="studio-instance-select">Studio instance</label>
                        <select
                          id="studio-instance-select"
                          aria-label="Studio instance"
                          value={activeStudio.id}
                          onChange={(event) => handleCompleteSelectStudio(event.target.value)}
                          disabled={busy}
                        >
                          {status.studios.map((studio) => (
                            <option key={studio.id} value={studio.id}>
                              {studio.name}
                            </option>
                          ))}
                        </select>
                      </>
                    ) : (
                      <>
                        <span className="studio-instance__label">Studio instance</span>
                        <code className="studio-instance__single">{activeStudio.name}</code>
                      </>
                    )}
                  </div>
                  <div className="studio-instance__meta">
                    <StatusPill
                      tone={activeStudio.isPlaying ? 'success' : 'neutral'}
                      dot
                    >
                      {activeStudio.isPlaying ? 'Playing' : 'Editing'}
                    </StatusPill>
                    <span>Mode: {activeStudio.mode ?? '—'}</span>
                    <span>State: {activeStudio.state ?? '—'}</span>
                    {activeStudio.placeId ? <span>Place: {activeStudio.placeId}</span> : null}
                  </div>
                  {activeStudio.file ? (
                    <p className="studio-card__hint studio-card__hint--path">
                      <code>{activeStudio.file}</code>
                    </p>
                  ) : null}
                  <div className="studio-playtest">
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => void handlePlay(true)}
                      disabled={busy || !studioReady || activeStudio.isPlaying}
                      data-testid="start-play"
                    >
                      <Icon name="play" size={14} />
                      {busyAction === 'play-start' ? 'Starting…' : 'Start Playtest'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      onClick={() => void handlePlay(false)}
                      disabled={busy || !studioReady || !activeStudio.isPlaying}
                      data-testid="stop-play"
                    >
                      <Icon name="stop" size={14} />
                      {busyAction === 'play-stop' ? 'Stopping…' : 'Stop Playtest'}
                    </button>
                    <span className="studio-card__hint">
                      {activeStudio.isPlaying
                        ? 'Playtest is running in Studio. Stop returns to edit mode.'
                        : 'Start Playtest launches the play solo session in Studio.'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="studio-instance studio-instance--empty">
                  <Icon name="play" size={18} />
                  <p>
                    {status.mcp.state === 'connected' && status.mcp.supported
                      ? 'Playtest controls become available when an active Studio instance is connected.'
                      : 'Playtest controls are disabled until Studio MCP reports a supported, active Studio instance.'}
                  </p>
                </div>
              )}
            </section>

            <section className="card studio-card studio-console-card" data-testid="studio-console-card">
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="terminal" size={20} />
                  </div>
                  <div>
                    <h2>Console</h2>
                    <p>Output log streamed from the selected Studio instance</p>
                  </div>
                </div>
                <div className="studio-card__head-actions">
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => void handleRefreshConsole()}
                    disabled={!studioReady || consoleRefreshing}
                    data-testid="refresh-console"
                  >
                    <Icon name="refresh" size={13} />
                    {consoleRefreshing ? 'Refreshing…' : 'Refresh'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--small"
                    onClick={handleClearConsole}
                    disabled={!consoleText}
                  >
                    Clear
                  </button>
                </div>
              </div>
              {consoleError ? (
                <div className="notice notice--danger" role="alert">
                  <Icon name="alert" size={15} />
                  <span>{consoleError}</span>
                </div>
              ) : null}
              <pre
                ref={consoleRef}
                className="studio-console"
                data-testid="studio-console"
                aria-label="Studio console output"
                tabIndex={0}
                onScroll={handleConsoleScroll}
              >
                {consoleText ||
                  (studioReady
                    ? EMPTY_CONSOLE
                    : 'Console is unavailable until an active Studio instance is connected.')}
              </pre>
              <div className="studio-card__foot">
                <span>
                  {studioReady
                    ? 'Live polling via get_console_output'
                    : 'Not connected to an active Studio instance'}
                </span>
                {consoleUpdatedAt ? (
                  <span>Updated {new Date(consoleUpdatedAt).toLocaleTimeString()}</span>
                ) : null}
              </div>
            </section>

            <section
              className="card studio-card studio-screenshot-card"
              data-testid="studio-screenshot-card"
            >
              <div className="studio-card__head">
                <div className="studio-card__title">
                  <div className="studio-card__icon" aria-hidden="true">
                    <Icon name="camera" size={20} />
                  </div>
                  <div>
                    <h2>Screenshot</h2>
                    <p>Capture the current Studio viewport with screen_capture</p>
                  </div>
                </div>
                <div className="studio-card__head-actions">
                  {screenshot ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--small studio-save-shot"
                      onClick={() => void handleSaveScreenshot()}
                      disabled={busy}
                      title="Save the captured screenshot as a PNG file"
                      data-testid="save-screenshot"
                    >
                      <Icon name="file" size={14} />
                      {busyAction === 'save-screenshot' ? 'Saving…' : 'Save PNG'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => void handleCapture()}
                    disabled={busy || !studioReady}
                    data-testid="capture-screenshot"
                  >
                    <Icon name="camera" size={14} />
                    {busyAction === 'screenshot' ? 'Capturing…' : 'Capture screenshot'}
                  </button>
                </div>
              </div>
              {screenshot ? (
                <div className="studio-shot">
                  <div className="studio-shot__frame">
                    <img
                      src={screenshot.dataUrl}
                      alt="Studio screenshot"
                      data-testid="studio-screenshot"
                    />
                  </div>
                  <div className="studio-shot__meta">
                    <span>
                      Captured {new Date(screenshot.capturedAt).toLocaleTimeString()}
                    </span>
                    {screenshot.width && screenshot.height ? (
                      <span>
                        {screenshot.width} × {screenshot.height}
                      </span>
                    ) : null}
                    <span>{screenshot.mimeType}</span>
                  </div>
                  {screenshot.note ? (
                    <p className="studio-card__hint">{screenshot.note}</p>
                  ) : null}
                </div>
              ) : (
                <div className="studio-shot studio-shot--empty">
                  <Icon name="camera" size={26} />
                  <h3>No screenshot yet</h3>
                  <p>
                    Capture a screenshot while Studio is open to inspect the current viewport
                    here.
                  </p>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
