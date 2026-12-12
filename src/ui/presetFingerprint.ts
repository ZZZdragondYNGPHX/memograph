import type {
  EmbeddingApiPreset,
  LlmApiPreset,
  LlmGuardConfig,
  MemoGraphSettings,
  RerankApiPreset,
} from '../types';

export function buildLlmTestFingerprint(
  preset: LlmApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
    llmGuard: LlmGuardConfig;
  },
): string {
  return JSON.stringify({
    protocol: preset.protocol,
    stProfileId: preset.stProfileId ?? '',
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    model: preset.model,
    temperature: preset.temperature,
    maxTokens: preset.maxTokens,
    timeoutSec: preset.timeoutSec,
    thinkingEffort: preset.thinkingEffort,
    stream: preset.stream,
    excludedParams: preset.excludedParams,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
    llmGuard: settings.llmGuard,
  });
}

export function buildLlmModelsFingerprint(
  preset: LlmApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
  },
): string {
  return JSON.stringify({
    protocol: preset.protocol,
    stProfileId: preset.stProfileId ?? '',
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    timeoutSec: preset.timeoutSec,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
  });
}

export function buildEmbeddingTestFingerprint(
  preset: EmbeddingApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
  },
): string {
  return JSON.stringify({
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    model: preset.model,
    timeoutSec: preset.timeoutSec,
    dimensions: preset.dimensions ?? null,
    excludedParams: preset.excludedParams,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
  });
}

export function buildEmbeddingModelsFingerprint(
  preset: EmbeddingApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
  },
): string {
  return JSON.stringify({
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    timeoutSec: preset.timeoutSec,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
  });
}

export function buildRerankTestFingerprint(
  preset: RerankApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
  },
): string {
  return JSON.stringify({
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    model: preset.model,
    topN: preset.topN,
    timeoutSec: preset.timeoutSec,
    excludedParams: preset.excludedParams,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
  });
}

export function buildRerankModelsFingerprint(
  preset: RerankApiPreset,
  settings: {
    compatibility: Pick<MemoGraphSettings['compatibility'], 'bypassHostFetchHooks'>;
  },
): string {
  return JSON.stringify({
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    timeoutSec: preset.timeoutSec,
    bypassHostFetchHooks: settings.compatibility.bypassHostFetchHooks,
  });
}
