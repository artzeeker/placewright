import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  AgentModelOption,
  AgentModelsResult
} from '@shared/contracts'
import { Icon } from './Icon'

const modelsCache = new Map<string, AgentModelsResult>()

export function clearAgentModelsCache(agentId?: AgentId): void {
  if (agentId) modelsCache.delete(agentId)
  else modelsCache.clear()
}

export function useAgentModels(
  agentId: AgentId | null | undefined,
  projectId?: string | null,
  enabled = true
): {
  result: AgentModelsResult | null
  loading: boolean
  refresh: () => void
} {
  const [result, setResult] = useState<AgentModelsResult | null>(() =>
    agentId ? (modelsCache.get(agentId) ?? null) : null
  )
  const [loading, setLoading] = useState(false)
  const requestSeqRef = useRef(0)
  const currentAgentRef = useRef<AgentId | null | undefined>(agentId)
  currentAgentRef.current = agentId

  const fetchModels = useCallback(
    async (force: boolean) => {
      if (!enabled || !agentId || !window.roblue?.agent?.listModels) {
        setLoading(false)
        return
      }
      if (!force) {
        const cached = modelsCache.get(agentId)
        if (cached) {
          setResult(cached)
          setLoading(false)
          return
        }
      }
      const seq = requestSeqRef.current + 1
      requestSeqRef.current = seq
      setLoading(true)
      try {
        const res = await window.roblue.agent.listModels(agentId, projectId ?? undefined, force)
        if (currentAgentRef.current !== agentId || requestSeqRef.current !== seq) {
          return
        }
        if (res.ok) {
          if (!res.value.error) {
            modelsCache.set(agentId, res.value)
          }
          setResult(res.value)
        }
      } catch {
        // Leave existing state quietly.
      } finally {
        if (currentAgentRef.current === agentId && requestSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [agentId, projectId, enabled]
  )

  useEffect(() => {
    requestSeqRef.current += 1
    if (!agentId) {
      setResult(null)
      setLoading(false)
      return
    }
    const cached = modelsCache.get(agentId) ?? null
    setResult(cached)
    if (enabled && !cached) {
      setLoading(true)
      void fetchModels(false)
    } else if (!enabled) {
      setLoading(false)
    } else {
      setLoading(false)
    }
  }, [agentId, enabled, fetchModels])

  return {
    result,
    loading,
    refresh: () => {
      void fetchModels(true)
    }
  }
}

interface ModelSelectProps {
  agentId: AgentId | null | undefined
  modelId: string | null | undefined
  projectId?: string | null
  disabled?: boolean
  ariaLabel?: string
  testId?: string
  placeholder?: string
  className?: string
  style?: React.CSSProperties
  onChange: (modelId: string | null) => void
}

export function ModelSelect({
  agentId,
  modelId,
  projectId,
  disabled = false,
  ariaLabel = 'Model',
  testId,
  placeholder = 'Agent default model',
  className = 'assets-select',
  style,
  onChange
}: ModelSelectProps): React.JSX.Element {
  const { result, loading, refresh } = useAgentModels(agentId, projectId, Boolean(agentId))

  const grouped = useMemo(() => {
    const groups = new Map<string, AgentModelOption[]>()
    const flat: AgentModelOption[] = []
    for (const model of result?.models ?? []) {
      if (model.group) {
        const list = groups.get(model.group) ?? []
        list.push(model)
        groups.set(model.group, list)
      } else {
        flat.push(model)
      }
    }
    return { groups: [...groups.entries()], flat }
  }, [result])

  const hasCurrent = !modelId || (result?.models ?? []).some((m) => m.value === modelId)

  return (
    <span className="agent-picker-inline" style={style}>
      <select
        className={`${className} agent-picker-model--grow`}
        aria-label={ariaLabel}
        data-testid={testId}
        value={modelId ?? ''}
        disabled={disabled || !agentId}
        onChange={(e) => onChange(e.target.value || null)}
        title={result?.error ?? (loading ? 'Loading models…' : undefined)}
      >
        <option value="">{loading ? 'Loading models…' : placeholder}</option>
        {!hasCurrent && modelId ? <option value={modelId}>{modelId}</option> : null}
        {grouped.flat.map((m) => (
          <option key={m.value} value={m.value} title={m.description ?? undefined}>
            {m.name}
          </option>
        ))}
        {grouped.groups.map(([groupName, list]) => (
          <optgroup key={groupName} label={groupName}>
            {list.map((m) => (
              <option key={m.value} value={m.value} title={m.description ?? undefined}>
                {m.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        type="button"
        className="btn btn--ghost btn--sm agent-picker-refresh"
        aria-label="Refresh models"
        title="Refresh available models from agent"
        disabled={disabled || !agentId || loading}
        onClick={refresh}
      >
        <Icon name="refresh" size={11} />
      </button>
    </span>
  )
}

interface EffortSelectProps {
  agentId: AgentId | null | undefined
  effort: string | null | undefined
  projectId?: string | null
  disabled?: boolean
  hideWhenUnsupported?: boolean
  ariaLabel?: string
  testId?: string
  placeholder?: string
  className?: string
  style?: React.CSSProperties
  onChange: (effort: string | null) => void
}

export function EffortSelect({
  agentId,
  effort,
  projectId,
  disabled = false,
  hideWhenUnsupported = false,
  ariaLabel = 'Reasoning effort',
  testId,
  placeholder = 'Default effort',
  className = 'assets-select',
  style,
  onChange
}: EffortSelectProps): React.JSX.Element | null {
  const { result, loading } = useAgentModels(agentId, projectId, Boolean(agentId))
  const options = result?.effortOptions ?? []
  const supported = Boolean(result?.effortSupported)

  if (hideWhenUnsupported && result && !supported && !effort) {
    return null
  }

  const hasCurrent = !effort || options.some((opt) => opt.value === effort)
  const emptyLabel = loading
    ? 'Loading effort…'
    : result && !supported
      ? 'Not supported'
      : placeholder

  return (
    <select
      className={`${className} agent-picker-model`}
      aria-label={ariaLabel}
      data-testid={testId}
      value={effort ?? ''}
      disabled={disabled || !agentId || (Boolean(result) && !supported && !effort)}
      onChange={(e) => onChange(e.target.value || null)}
      title={
        result?.effortOptionName
          ? `${result.effortOptionName}${result.currentEffort ? ` (agent default: ${result.currentEffort})` : ''}`
          : (result?.error ?? undefined)
      }
      style={style}
    >
      <option value="">{emptyLabel}</option>
      {!hasCurrent && effort ? <option value={effort}>{effort}</option> : null}
      {options.map((opt) => (
        <option key={opt.value} value={opt.value} title={opt.description ?? undefined}>
          {opt.name}
        </option>
      ))}
    </select>
  )
}

interface AgentModelPickerProps {
  agents: AgentDetection[]
  agentId: AgentId
  modelId: string | null
  effort?: string | null
  showEffort?: boolean
  projectId?: string | null
  allowInherit?: boolean
  inheritLabel?: string
  inheritedAgentId?: AgentId | null
  disabled?: boolean
  compact?: boolean
  agentAriaLabel?: string
  modelAriaLabel?: string
  effortAriaLabel?: string
  agentTestId?: string
  modelTestId?: string
  effortTestId?: string
  onChange: (agentId: AgentId | null, modelId: string | null, effort?: string | null) => void
}

export function AgentModelPicker({
  agents,
  agentId,
  modelId,
  effort = null,
  showEffort = false,
  projectId,
  allowInherit = false,
  inheritLabel = 'Use default',
  inheritedAgentId = null,
  disabled = false,
  compact = false,
  agentAriaLabel = 'AI agent',
  modelAriaLabel = 'AI model',
  effortAriaLabel = 'AI effort',
  agentTestId,
  modelTestId,
  effortTestId,
  onChange
}: AgentModelPickerProps): React.JSX.Element {
  const effectiveAgentId =
    allowInherit && inheritedAgentId === null ? agentId : (inheritedAgentId ?? agentId)
  const selectedValue = allowInherit ? (inheritedAgentId ?? '') : agentId
  const agentReady = agents.some((a) => a.id === effectiveAgentId && a.status === 'ready')

  return (
    <div
      className={compact ? 'agent-picker-group agent-picker-group--compact' : 'agent-picker-group'}
    >
      <select
        className={`assets-select ${compact ? 'agent-picker-select--compact' : 'agent-picker-select'}`}
        aria-label={agentAriaLabel}
        data-testid={agentTestId}
        value={selectedValue}
        disabled={disabled || agents.length === 0}
        onChange={(e) => {
          const next = e.target.value
          if (allowInherit && !next) {
            onChange(null, null, null)
          } else {
            onChange(next as AgentId, null, null)
          }
        }}
      >
        {allowInherit ? <option value="">{inheritLabel}</option> : null}
        {agents.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}
            {candidate.status === 'ready' ? '' : ' (not ready)'}
          </option>
        ))}
      </select>
      <ModelSelect
        agentId={effectiveAgentId}
        modelId={modelId}
        projectId={projectId}
        disabled={disabled || !agentReady}
        ariaLabel={modelAriaLabel}
        testId={modelTestId}
        placeholder="Default model"
        className="assets-select u-flex-1"
        onChange={(nextModel) =>
          onChange(allowInherit ? (inheritedAgentId ?? null) : agentId, nextModel, effort)
        }
      />
      {showEffort ? (
        <EffortSelect
          agentId={effectiveAgentId}
          effort={effort}
          projectId={projectId}
          disabled={disabled || !agentReady}
          hideWhenUnsupported
          ariaLabel={effortAriaLabel}
          testId={effortTestId}
          placeholder="Default effort"
          className={`assets-select ${compact ? 'agent-picker-effort--compact' : 'agent-picker-effort'}`}
          onChange={(nextEffort) =>
            onChange(allowInherit ? (inheritedAgentId ?? null) : agentId, modelId, nextEffort)
          }
        />
      ) : null}
    </div>
  )
}
