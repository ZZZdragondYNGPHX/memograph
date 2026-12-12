import { useMemo } from 'preact/hooks';
import type { MemoGraphController, MemoGraphSettings } from '../../../types';
import { LlmGuardSection } from '../../components/LlmGuardSection';

interface CompatGuardViewProps {
  settings: MemoGraphSettings;
  controller: MemoGraphController;
}

export function CompatGuardView({ settings, controller }: CompatGuardViewProps) {
  const activeExtractPreset = useMemo(
    () => settings.llmPresets.find((p) => p.id === settings.activeExtractPresetId) ?? null,
    [settings.llmPresets, settings.activeExtractPresetId],
  );

  return (
    <LlmGuardSection
      settings={settings}
      activeExtractPreset={activeExtractPreset}
      controller={controller}
    />
  );
}
