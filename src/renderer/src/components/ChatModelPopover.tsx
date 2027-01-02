import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentDetection,
  AgentId,
  AgentModelOption,
  ChatConfigOptionView,
  FeatureAgentConfig
} from '@shared/contracts'
import { AgentBrandIcon } from './AgentBrandIcon'
import { useAgentModels } from './AgentModelPicker'
import { Icon } from './Icon'

interface ChatModelPopoverProps {
  agents: AgentDetection[]
  activeAgentId: AgentId
  modelId: string | null
  effort: string | null
  projectId: string | null
  sessionAgentId?: AgentId | null
  sessionLocked?: boolean
  featureAgentConfig?: FeatureAgentConfig
  configOptions?: ChatConfigOptionView[]
  configBusyId?: string | null
  align?: 'left' | 'right'
  onConfigChange?: (option: ChatConfigOptionView, value: string) => void
  onSwitchSessionAgent?: (
    agentId: AgentId,
    modelId: string | null,
    effort: string | null
  ) => void
  onSelectAgent: (agentId: AgentId) => void
  onSetFeatureAgent?: (config: FeatureAgentConfig) => void
}

function formatEffortLabel(value: string, name: string): string {
  if (value.trim().toLowerCase() === 'xhigh') {
    return 'XHigh'
  }
  return name.trim() || value
}

export const ChatModelPopover = memo(function ChatModelPopover({
  agents,
  activeAgentId,
  modelId,
  effort,
  projectId,
  sessionAgentId = null,
  sessionLocked = false,
  featureAgentConfig,
  configOptions = [],
  configBusyId = null,
  align = 'right',
  onConfigChange,
  onSwitchSessionAgent,
  onSelectAgent,
  onSetFeatureAgent
}: ChatModelPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [browsingAgentId, setBrowsingAgentId] = useState<AgentId>(activeAgentId)
  const [pendingEffortByAgent, setPendingEffortByAgent] = useState<Record<string, string>>({})
  const wrapRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setBrowsingAgentId(activeAgentId)
      setQuery('')
      requestAnimationFrame(() => searchRef.current?.focus())
    } else if (!open) {
      setBrowsingAgentId(activeAgentId)
    }
    wasOpenRef.current = open
  }, [activeAgentId, open])

  const { result: activeResult } = useAgentModels(
    activeAgentId,
    projectId,
    Boolean(activeAgentId)
  )
  const {
    result: browsingResult,
    loading: browsingLoading,
    refresh: refreshBrowsing
  } = useAgentModels(browsingAgentId, projectId, Boolean(browsingAgentId))

  const activeAgent =
    agents.find((candidate) => candidate.id === activeAgentId) ?? agents[0] ?? null
  const browsingAgent =
    agents.find((candidate) => candidate.id === browsingAgentId) ?? activeAgent ?? null

  const modelConfigOption = useMemo(
    () =>
      configOptions.find(
        (opt) => opt.category === 'model' || opt.id.toLowerCase() === 'model'
      ) ?? null,
    [configOptions]
  )
  const effortConfigOption = useMemo(
    () =>
      configOptions.find(
        (opt) =>
          opt.category === 'thought_level' ||
          opt.id === 'reasoning_effort' ||
          opt.id === 'effort' ||
          opt.id === 'thinking'
      ) ?? null,
    [configOptions]
  )
  const extraConfigOptions = useMemo(
    () =>
      configOptions.filter(
        (opt) =>
          opt.id !== modelConfigOption?.id &&
          opt.id !== effortConfigOption?.id &&
          opt.category !== 'mode' &&
          opt.id.toLowerCase() !== 'mode'
      ),
    [configOptions, effortConfigOption?.id, modelConfigOption?.id]
  )

  useEffect(() => {
    if (!open) {
      return undefined
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (
        wrapRef.current &&
        event.target instanceof Node &&
        !wrapRef.current.contains(event.target)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const useLiveConfig = Boolean(
    sessionAgentId && browsingAgentId === sessionAgentId && modelConfigOption
  )

  const triggerLabel = useMemo(() => {
    if (sessionAgentId && activeAgentId === sessionAgentId && modelConfigOption) {
      const choice = modelConfigOption.options.find(
        (item) => item.value === modelConfigOption.currentValue
      )
      return choice?.name ?? modelConfigOption.currentValue
    }
    if (modelId) {
      const matched = activeResult?.models.find((item) => item.value === modelId)
      return matched?.name ?? modelId
    }
    if (activeResult?.currentModelId) {
      const matched = activeResult.models.find(
        (item) => item.value === activeResult.currentModelId
      )
      return matched?.name ?? activeResult.currentModelId
    }
    return activeAgent?.name ?? 'Select model'
  }, [
    activeAgent?.name,
    activeAgentId,
    activeResult?.currentModelId,
    activeResult?.models,
    modelConfigOption,
    modelId,
    sessionAgentId
  ])

  const normalizedQuery = query.trim().toLowerCase()

  const matchingAgents = useMemo(() => {
    if (!normalizedQuery) return []
    return agents.filter(
      (candidate) =>
        candidate.name.toLowerCase().includes(normalizedQuery) ||
        candidate.id.toLowerCase().includes(normalizedQuery)
    )
  }, [agents, normalizedQuery])

  const effectiveSelectedModel = useMemo(() => {
    if (useLiveConfig && modelConfigOption) {
      return modelConfigOption.currentValue
    }
    if (browsingAgentId === activeAgentId) {
      return modelId ?? browsingResult?.currentModelId ?? ''
    }
    return browsingResult?.currentModelId ?? ''
  }, [
    activeAgentId,
    browsingAgentId,
    browsingResult?.currentModelId,
    modelConfigOption,
    modelId,
    useLiveConfig
  ])

  const modelChoices = useMemo(() => {
    if (useLiveConfig && modelConfigOption) {
      const base = modelConfigOption.options.map((choice) => ({
        value: choice.value,
        name: choice.name,
        selected: choice.value === modelConfigOption.currentValue
      }))
      if (!base.some((c) => c.selected) && modelConfigOption.currentValue) {
        base.unshift({
          value: modelConfigOption.currentValue,
          name: modelConfigOption.currentValue,
          selected: true
        })
      }
      return normalizedQuery
        ? base.filter(
            (item) =>
              item.name.toLowerCase().includes(normalizedQuery) ||
              item.value.toLowerCase().includes(normalizedQuery)
          )
        : base
    }

    const discoveredModels = browsingResult?.models ?? []
    if (discoveredModels.length > 0) {
      const base = discoveredModels.map((model) => ({
        value: model.value,
        name: model.name,
        selected: model.value === effectiveSelectedModel
      }))
      if (
        browsingAgentId === activeAgentId &&
        modelId &&
        !base.some((item) => item.value === modelId)
      ) {
        base.unshift({
          value: modelId,
          name: modelId,
          selected: true
        })
      }
      return normalizedQuery
        ? base.filter(
            (item) =>
              item.name.toLowerCase().includes(normalizedQuery) ||
              item.value.toLowerCase().includes(normalizedQuery)
          )
        : base
    }

    if (browsingLoading || browsingResult?.error) {
      return []
    }

    const fallback = [
      {
        value: '',
        name: 'Default model',
        selected: browsingAgentId === activeAgentId && !modelId
      }
    ]
    return normalizedQuery
      ? fallback.filter((item) => item.name.toLowerCase().includes(normalizedQuery))
      : fallback
  }, [
    activeAgentId,
    browsingAgentId,
    browsingLoading,
    browsingResult?.error,
    browsingResult?.models,
    effectiveSelectedModel,
    modelConfigOption,
    modelId,
    normalizedQuery,
    useLiveConfig
  ])

  const selectedModelMeta = useMemo<AgentModelOption | null>(() => {
    const models = browsingResult?.models ?? []
    if (!effectiveSelectedModel) return null
    return models.find((item) => item.value === effectiveSelectedModel) ?? null
  }, [browsingResult?.models, effectiveSelectedModel])

  const effortSteps = useMemo(() => {
    if (useLiveConfig && effortConfigOption && effortConfigOption.options.length > 0) {
      return effortConfigOption.options.map((choice) => ({
        value: choice.value,
        label: formatEffortLabel(choice.value, choice.name),
        isConfig: true
      }))
    }
    if (Array.isArray(selectedModelMeta?.effortOptions)) {
      return selectedModelMeta.effortOptions.map((opt) => ({
        value: opt.value,
        label: formatEffortLabel(opt.value, opt.name),
        isConfig: false
      }))
    }
    if (browsingResult?.effortSupported && browsingResult.effortOptions.length > 0) {
      return browsingResult.effortOptions.map((opt) => ({
        value: opt.value,
        label: formatEffortLabel(opt.value, opt.name),
        isConfig: false
      }))
    }
    return []
  }, [
    browsingResult?.effortOptions,
    browsingResult?.effortSupported,
    effortConfigOption,
    selectedModelMeta?.effortOptions,
    useLiveConfig
  ])

  const currentEffortValue = useMemo(() => {
    if (useLiveConfig && effortConfigOption) {
      return effortConfigOption.currentValue
    }
    if (browsingAgentId === activeAgentId && effort) {
      return effort
    }
    if (pendingEffortByAgent[browsingAgentId]) {
      return pendingEffortByAgent[browsingAgentId]
    }
    return (
      selectedModelMeta?.defaultEffort ??
      browsingResult?.currentEffort ??
      effortSteps[0]?.value ??
      ''
    )
  }, [
    activeAgentId,
    browsingAgentId,
    browsingResult?.currentEffort,
    effort,
    effortConfigOption,
    effortSteps,
    pendingEffortByAgent,
    selectedModelMeta?.defaultEffort,
    useLiveConfig
  ])

  const matchedEffortIdx = effortSteps.findIndex((step) => step.value === currentEffortValue)
  const currentEffortIdx = matchedEffortIdx >= 0 ? matchedEffortIdx : 0
  const currentEffortLabel = effortSteps[currentEffortIdx]?.label ?? '—'

  const switchingBlocked = Boolean(
    sessionAgentId && sessionLocked && browsingAgentId !== sessionAgentId
  )

  function handleRailClick(agentId: AgentId): void {
    setBrowsingAgentId(agentId)
    if (!sessionAgentId) {
      if (onSetFeatureAgent) {
        onSetFeatureAgent({ agentId, modelId: null, effort: null })
      } else {
        onSelectAgent(agentId)
      }
    }
  }

  function resolveEffortForModel(chosenValue: string): string | null {
    const chosenModel = (browsingResult?.models ?? []).find(
      (item) => item.value === chosenValue
    )
    const preferredEffort =
      (browsingAgentId === activeAgentId ? effort : null) ??
      pendingEffortByAgent[browsingAgentId] ??
      null
    if (Array.isArray(chosenModel?.effortOptions)) {
      if (chosenModel.effortOptions.length === 0) {
        return null
      }
      if (
        preferredEffort &&
        chosenModel.effortOptions.some((opt) => opt.value === preferredEffort)
      ) {
        return preferredEffort
      }
      return chosenModel.defaultEffort ?? null
    }
    return preferredEffort ?? null
  }

  function handleModelClick(value: string): void {
    if (useLiveConfig && modelConfigOption && onConfigChange) {
      onConfigChange(modelConfigOption, value)
      setOpen(false)
      return
    }
    const nextModelId = value || null
    const nextEffort = resolveEffortForModel(value)
    if (sessionAgentId && onSwitchSessionAgent) {
      if (sessionLocked) return
      onSwitchSessionAgent(browsingAgentId, nextModelId, nextEffort)
      onSetFeatureAgent?.({
        agentId: browsingAgentId,
        modelId: nextModelId,
        effort: nextEffort
      })
      setOpen(false)
      return
    }
    if (onSetFeatureAgent) {
      onSetFeatureAgent({
        agentId: browsingAgentId,
        modelId: nextModelId,
        effort: nextEffort
      })
    } else {
      onSelectAgent(browsingAgentId)
    }
    setOpen(false)
  }

  function handleEffortSlider(index: number): void {
    const step = effortSteps[index]
    if (!step) return
    if (useLiveConfig && effortConfigOption && onConfigChange) {
      onConfigChange(effortConfigOption, step.value)
      return
    }
    if (sessionAgentId && browsingAgentId === sessionAgentId && onSwitchSessionAgent) {
      if (sessionLocked) return
      onSwitchSessionAgent(
        browsingAgentId,
        effectiveSelectedModel || null,
        step.value || null
      )
      onSetFeatureAgent?.({
        agentId: browsingAgentId,
        modelId: effectiveSelectedModel || null,
        effort: step.value || null
      })
      return
    }
    if (!sessionAgentId) {
      onSetFeatureAgent?.({
        agentId: featureAgentConfig?.agentId ?? browsingAgentId,
        modelId: effectiveSelectedModel || null,
        effort: step.value || null
      })
      return
    }
    setPendingEffortByAgent((prev) => ({
      ...prev,
      [browsingAgentId]: step.value
    }))
  }

  return (
    <div className="chat-model-wrap" ref={wrapRef}>
      {open ? (
        <div
          className={`chat-model-popover ${
            align === 'left' ? 'chat-model-popover--left' : ''
          }`}
          role="dialog"
          aria-label="Select agent and model"
          data-testid="composer-model-popover"
        >
          <div className="chat-model-popover__search">
            <Icon name="search" size={14} className="chat-model-popover__search-icon" />
            <input
              ref={searchRef}
              type="text"
              className="chat-model-popover__search-input"
              data-testid="model-picker-search"
              placeholder="Search all models and agents..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              type="button"
              className={`icon-btn chat-model-popover__refresh ${browsingLoading ? 'is-loading' : ''}`}
              aria-label="Refresh models"
              title="Refresh available models"
              disabled={browsingLoading || !browsingAgentId}
              onClick={refreshBrowsing}
            >
              <Icon name="refresh" size={13} />
            </button>
          </div>

          <div className="chat-model-popover__body">
            <div className="chat-model-popover__rail" role="group" aria-label="Agents">
              {agents.map((candidate) => {
                const isSelected = candidate.id === browsingAgentId
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    className={`chat-model-popover__rail-btn ${isSelected ? 'is-active' : ''}`}
                    data-testid={`model-picker-agent-${candidate.id}`}
                    aria-label={candidate.name}
                    aria-pressed={isSelected}
                    title={`${candidate.name}${candidate.status === 'ready' ? '' : ' (not ready)'}`}
                    onClick={() => handleRailClick(candidate.id)}
                  >
                    <AgentBrandIcon
                      agentId={candidate.id}
                      name={candidate.name}
                      size={20}
                    />
                    {candidate.status !== 'ready' ? (
                      <span
                        className="chat-model-popover__ready-dot is-missing"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                )
              })}
            </div>

            <div className="chat-model-popover__list" role="listbox" aria-label="Models">
              {browsingAgent && browsingAgent.status !== 'ready' ? (
                <div className="chat-model-popover__notice">
                  {browsingAgent.name} is not ready — configure in Settings.
                </div>
              ) : null}

              {switchingBlocked ? (
                <div className="chat-model-popover__notice">
                  Wait for the current turn to finish to switch agents.
                </div>
              ) : null}

              {matchingAgents.length > 0 ? (
                <div className="chat-model-popover__group">
                  <div className="chat-model-popover__group-label">Agents</div>
                  {matchingAgents.map((candidate) => (
                    <button
                      key={`agent:${candidate.id}`}
                      type="button"
                      className={`chat-model-popover__item ${
                        candidate.id === browsingAgentId ? 'is-active' : ''
                      }`}
                      onClick={() => handleRailClick(candidate.id)}
                    >
                      <AgentBrandIcon
                        agentId={candidate.id}
                        name={candidate.name}
                        size={15}
                      />
                      <span className="chat-model-popover__item-label">{candidate.name}</span>
                      {candidate.id === browsingAgentId ? (
                        <Icon name="check" size={13} className="chat-model-popover__check" />
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}

              {browsingLoading && modelChoices.length === 0 ? (
                <div className="chat-model-popover__empty">Loading models…</div>
              ) : browsingResult?.error && modelChoices.length === 0 ? (
                <div className="chat-model-popover__error" role="alert">
                  {browsingResult.error}
                </div>
              ) : modelChoices.length > 0 ? (
                modelChoices.map((choice) => (
                  <button
                    key={choice.value || '__default__'}
                    type="button"
                    role="option"
                    aria-selected={choice.selected}
                    disabled={
                      switchingBlocked || Boolean(useLiveConfig && configBusyId !== null)
                    }
                    className={`chat-model-popover__item ${choice.selected ? 'is-active' : ''}`}
                    onClick={() => handleModelClick(choice.value)}
                  >
                    <span className="chat-model-popover__item-label">{choice.name}</span>
                    {choice.selected ? (
                      <Icon name="check" size={13} className="chat-model-popover__check" />
                    ) : null}
                  </button>
                ))
              ) : (
                <div className="chat-model-popover__empty">No matching models</div>
              )}
            </div>
          </div>

          {effortSteps.length > 1 ? (
            <div className="chat-model-popover__footer">
              <span className="chat-model-popover__effort-label" title="Reasoning effort">
                {currentEffortLabel}
              </span>
              <div className="chat-model-popover__slider-wrap">
                <div className="chat-model-popover__slider-dots" aria-hidden="true">
                  {effortSteps.map((step) => (
                    <span key={step.value} className="chat-model-popover__slider-dot" />
                  ))}
                </div>
                <input
                  type="range"
                  className="chat-model-popover__slider"
                  data-testid="model-picker-effort-slider"
                  aria-label="Reasoning effort"
                  min={0}
                  max={effortSteps.length - 1}
                  step={1}
                  value={currentEffortIdx}
                  disabled={
                    switchingBlocked || Boolean(useLiveConfig && configBusyId !== null)
                  }
                  onChange={(event) => handleEffortSlider(Number(event.target.value))}
                />
              </div>
            </div>
          ) : null}

          {useLiveConfig && extraConfigOptions.length > 0 && onConfigChange ? (
            <div className="chat-model-popover__extras">
              {extraConfigOptions.map((option) => (
                <label key={option.id} className="chat-model-popover__extra-row">
                  <span>{option.name}</span>
                  <select
                    className="chat-composer__select"
                    aria-label={option.name}
                    value={option.currentValue}
                    disabled={configBusyId !== null}
                    onChange={(event) => onConfigChange(option, event.target.value)}
                  >
                    {option.options.some((choice) => choice.value === option.currentValue) ? null : (
                      <option value={option.currentValue}>{option.currentValue}</option>
                    )}
                    {option.options.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        className={`chat-model-trigger ${open ? 'is-open' : ''}`}
        data-testid="composer-model-trigger"
        data-agent-id={activeAgentId}
        aria-label="Agent and model"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${activeAgent?.name ?? activeAgentId} · ${triggerLabel}`}
        onClick={() => setOpen((prev) => !prev)}
        disabled={agents.length === 0}
      >
        {activeAgent ? (
          <AgentBrandIcon
            agentId={activeAgent.id}
            name={activeAgent.name}
            size={15}
          />
        ) : null}
        <span className="chat-model-trigger__label">{triggerLabel}</span>
        <Icon name="chevronDown" size={11} className="chat-model-trigger__chevron" />
      </button>
    </div>
  )
})
