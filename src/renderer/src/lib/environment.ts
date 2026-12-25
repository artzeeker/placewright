import { useEffect, useState } from 'react'
import type {
  ProjectEnvironmentStatus,
  ProjectEnvironmentTool,
  ProjectEnvironmentToolId,
  ProjectFeatureGate,
  ProjectFeatureId
} from '@shared/contracts'

export interface EnvironmentState {
  projectId: string
  status: ProjectEnvironmentStatus | null
  loading: boolean
  error: string | null
  updatedAt: number
}

const EMPTY_STATE: EnvironmentState = {
  projectId: '',
  status: null,
  loading: false,
  error: null,
  updatedAt: 0
}

const states = new Map<string, EnvironmentState>()
const inFlight = new Map<string, Promise<ProjectEnvironmentStatus | null>>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function setState(projectId: string, next: EnvironmentState): void {
  states.set(projectId, next)
  emit()
}

export function getEnvironmentState(projectId: string): EnvironmentState {
  if (!projectId) {
    return EMPTY_STATE
  }
  return (
    states.get(projectId) ?? {
      ...EMPTY_STATE,
      projectId
    }
  )
}

export function subscribeEnvironment(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function applyEnvironmentStatus(
  projectId: string,
  status: ProjectEnvironmentStatus
): void {
  if (!projectId) return
  setState(projectId, {
    projectId,
    status,
    loading: false,
    error: null,
    updatedAt: Date.now()
  })
}

export function ensureEnvironment(
  projectId: string,
  refresh = false
): Promise<ProjectEnvironmentStatus | null> {
  if (!projectId) {
    return Promise.resolve(null)
  }
  const existing = states.get(projectId)
  if (!refresh && existing?.status && !existing.error) {
    return Promise.resolve(existing.status)
  }
  const pending = inFlight.get(projectId)
  if (pending && !refresh) {
    return pending
  }
  setState(projectId, {
    ...getEnvironmentState(projectId),
    loading: true,
    error: null
  })
  const promise = window.placewright.environment
    .status(projectId, refresh)
    .then((result) => {
      if (result.ok) {
        applyEnvironmentStatus(projectId, result.value)
        return result.value
      }
      const current = getEnvironmentState(projectId)
      setState(projectId, {
        ...current,
        loading: false,
        error: result.error
      })
      return current.status
    })
    .catch((caught: unknown) => {
      const current = getEnvironmentState(projectId)
      setState(projectId, {
        ...current,
        loading: false,
        error: caught instanceof Error ? caught.message : 'Unexpected error.'
      })
      return current.status
    })
    .finally(() => {
      if (inFlight.get(projectId) === promise) {
        inFlight.delete(projectId)
      }
    })
  inFlight.set(projectId, promise)
  return promise
}

export function refreshEnvironment(
  projectId: string
): Promise<ProjectEnvironmentStatus | null> {
  return ensureEnvironment(projectId, true)
}

export function useProjectEnvironment(projectId: string): EnvironmentState {
  const [state, setState] = useState<EnvironmentState>(() =>
    getEnvironmentState(projectId)
  )

  useEffect(() => {
    let active = true
    const sync = (): void => {
      if (active) {
        setState(getEnvironmentState(projectId))
      }
    }
    const unsubscribe = subscribeEnvironment(sync)
    sync()
    if (projectId) {
      void ensureEnvironment(projectId)
    }
    return () => {
      active = false
      unsubscribe()
    }
  }, [projectId])

  return state.projectId === projectId ? state : getEnvironmentState(projectId)
}

export function getFeatureGate(
  status: ProjectEnvironmentStatus | null,
  featureId: ProjectFeatureId
): ProjectFeatureGate | null {
  return status?.features.find((feature) => feature.id === featureId) ?? null
}

export function isFeatureEnabled(
  status: ProjectEnvironmentStatus | null,
  featureId: ProjectFeatureId
): boolean {
  const gate = getFeatureGate(status, featureId)
  return gate ? gate.enabled : true
}

export function featureBlockedMessage(
  status: ProjectEnvironmentStatus | null,
  featureId: ProjectFeatureId
): string | null {
  const gate = getFeatureGate(status, featureId)
  return gate && !gate.enabled
    ? (gate.message ?? `${gate.label} is unavailable until the project environment is ready.`)
    : null
}

export function getEnvironmentTool(
  status: ProjectEnvironmentStatus | null,
  toolId: ProjectEnvironmentToolId
): ProjectEnvironmentTool | null {
  return status?.tools.find((tool) => tool.id === toolId) ?? null
}

export function requiredToolLabel(status: ProjectEnvironmentStatus | null): string {
  if (!status) return 'Checking environment…'
  if (status.ready) return 'Environment ready'
  const names = status.tools
    .filter((tool) => status.requiredMissing.includes(tool.id))
    .map((tool) => tool.name)
  return names.length > 0
    ? `Setup needed: ${names.join(', ')}`
    : 'Setup needed'
}
