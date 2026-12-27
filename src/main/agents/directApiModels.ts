import type { AgentModelOption, DirectApiProviderId } from '@shared/contracts'

export interface DirectApiProviderPreset {
  id: DirectApiProviderId
  name: string
  protocol: 'openai' | 'anthropic'
  defaultBaseUrl: string
  defaultModel: string
  models: AgentModelOption[]
  effortOptions: AgentModelOption[]
}

const STANDARD_EFFORTS: AgentModelOption[] = [
  { value: 'off', name: 'Off' },
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'max', name: 'Max' }
]

export const DIRECT_API_PROVIDER_PRESETS: Record<
  DirectApiProviderId,
  DirectApiProviderPreset
> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: [
      { value: 'deepseek-chat', name: 'DeepSeek Chat (V3)', group: 'DeepSeek' },
      { value: 'deepseek-reasoner', name: 'DeepSeek Reasoner (R1)', group: 'DeepSeek' }
    ],
    effortOptions: STANDARD_EFFORTS
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'openai',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    models: [
      { value: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', group: 'Gemini' },
      { value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', group: 'Gemini' }
    ],
    effortOptions: STANDARD_EFFORTS
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: [
      { value: 'gpt-4.1', name: 'GPT-4.1', group: 'OpenAI' },
      { value: 'gpt-4.1-mini', name: 'GPT-4.1 Mini', group: 'OpenAI' },
      { value: 'o4-mini', name: 'o4-mini', group: 'OpenAI' },
      { value: 'o3', name: 'o3', group: 'OpenAI' }
    ],
    effortOptions: STANDARD_EFFORTS
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: [
      { value: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', group: 'Anthropic' },
      { value: 'claude-3-7-sonnet-latest', name: 'Claude 3.7 Sonnet', group: 'Anthropic' },
      { value: 'claude-3-5-haiku-latest', name: 'Claude 3.5 Haiku', group: 'Anthropic' }
    ],
    effortOptions: STANDARD_EFFORTS
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: [
      { value: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', group: 'OpenRouter' },
      { value: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', group: 'OpenRouter' },
      { value: 'openai/gpt-4.1', name: 'GPT-4.1', group: 'OpenRouter' },
      { value: 'deepseek/deepseek-r1', name: 'DeepSeek R1', group: 'OpenRouter' }
    ],
    effortOptions: STANDARD_EFFORTS
  },
  custom: {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    protocol: 'openai',
    defaultBaseUrl: '',
    defaultModel: '',
    models: [],
    effortOptions: STANDARD_EFFORTS
  }
}

export async function discoverDirectApiModels(
  provider: DirectApiProviderId,
  apiKey: string,
  baseUrlOverride?: string,
  customModel?: string,
  fetchFn: typeof fetch = fetch
): Promise<{ models: AgentModelOption[]; defaultModel: string | null }> {
  const preset = DIRECT_API_PROVIDER_PRESETS[provider]
  const baseUrl = (baseUrlOverride?.trim() || preset.defaultBaseUrl).replace(/\/+$/, '')
  const fallbackModels = [...preset.models]
  if (customModel?.trim() && !fallbackModels.some((m) => m.value === customModel.trim())) {
    fallbackModels.unshift({
      value: customModel.trim(),
      name: customModel.trim(),
      group: preset.name
    })
  }
  const defaultModel = customModel?.trim() || preset.defaultModel || fallbackModels[0]?.value || null
  if (!baseUrl || !apiKey || preset.protocol === 'anthropic') {
    return { models: fallbackModels, defaultModel }
  }
  try {
    const response = await fetchFn(`${baseUrl}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) {
      return { models: fallbackModels, defaultModel }
    }
    const json = (await response.json().catch(() => null)) as { data?: unknown } | null
    if (!json || !Array.isArray(json.data)) {
      return { models: fallbackModels, defaultModel }
    }
    const discovered: AgentModelOption[] = []
    for (const item of json.data.slice(0, 80)) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue
      discovered.push({
        value: rec.id,
        name:
          typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : rec.id,
        group: preset.name
      })
    }
    if (discovered.length === 0) {
      return { models: fallbackModels, defaultModel }
    }
    if (customModel?.trim() && !discovered.some((m) => m.value === customModel.trim())) {
      discovered.unshift({
        value: customModel.trim(),
        name: customModel.trim(),
        group: preset.name
      })
    }
    return {
      models: discovered,
      defaultModel:
        customModel?.trim() ||
        (discovered.some((m) => m.value === preset.defaultModel)
          ? preset.defaultModel
          : discovered[0].value)
    }
  } catch {
    return { models: fallbackModels, defaultModel }
  }
}
