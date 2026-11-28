/**
 * Catalogue of supported AI providers and models.
 * Single source for the Settings dropdowns, defaults, and API routing.
 */

import type { AppSettings, LLMProvider, SummaryModel, TranscriptionModel } from "@/types";

type ApiKeyField = "openaiApiKey" | "anthropicApiKey" | "xaiApiKey" | "moonshotApiKey";

export interface ProviderInfo {
  id: LLMProvider;
  label: string;
  keyField: ApiKeyField;
  defaultModel: SummaryModel;
  models: { value: SummaryModel; label: string }[];
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    keyField: "anthropicApiKey",
    defaultModel: "claude-sonnet-5-5",
    models: [
      { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { value: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    keyField: "openaiApiKey",
    defaultModel: "gpt-6.2-sol",
    models: [
      { value: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
      { value: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
      { value: "gpt-6-luna", label: "GPT-6 Luna" },
    ],
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    keyField: "xaiApiKey",
    defaultModel: "grok-4.7",
    models: [
      { value: "grok-4.7", label: "Grok 4.7" },
      { value: "grok-4.3", label: "Grok 4.3" },
    ],
  },
  {
    id: "moonshot",
    label: "Moonshot (Kimi)",
    keyField: "moonshotApiKey",
    defaultModel: "kimi-k3.1-pro",
    models: [
      { value: "kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
      { value: "kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro High-speed" },
      { value: "kimi-k3", label: "Kimi K3" },
    ],
  },
];

export const TRANSCRIPTION_MODELS: { value: TranscriptionModel; label: string }[] = [
  { value: "whisper-1", label: "Whisper 1 (timestamps)" },
  { value: "gpt-transcribe", label: "GPT Transcribe (no timestamps)" },
];

export function getProvider(id: LLMProvider): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

/** The given model if the provider offers it, otherwise the provider's default. */
export function resolveModel(provider: LLMProvider, model: string): SummaryModel {
  const info = getProvider(provider);
  return info.models.find((m) => m.value === model)?.value ?? info.defaultModel;
}

export function getProviderApiKey(settings: AppSettings, provider: LLMProvider): string {
  return settings[getProvider(provider).keyField];
}

// Retired model IDs from earlier versions, mapped to their current equivalent.
const LEGACY_SUMMARY_MODELS: Record<string, SummaryModel> = {
  "claude-sonnet-4-5": "claude-sonnet-5-5",
  "claude-opus-4": "claude-opus-5-5",
  "gpt-4o": "gpt-6.2-sol",
  "gpt-4o-mini": "gpt-6-luna",
};

/** Bring saved settings in line with the current catalogue. */
export function normalizeSettings(settings: AppSettings): AppSettings {
  const provider = getProvider(settings.defaultSummaryProvider).id;
  const model = LEGACY_SUMMARY_MODELS[settings.defaultSummaryModel] ?? settings.defaultSummaryModel;
  const transcriptionModel = TRANSCRIPTION_MODELS.some((m) => m.value === settings.transcriptionModel)
    ? settings.transcriptionModel
    : "whisper-1";
  return {
    ...settings,
    defaultSummaryProvider: provider,
    defaultSummaryModel: resolveModel(provider, model),
    transcriptionModel,
  };
}
