import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  Cpu,
  Database,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  MEMORY_MODE_DESCRIPTORS,
  applyMemoryMode,
  detectMemoryMode,
  getMemoryModeLabel,
  type SelectableMemoryRecallMode,
} from '../../../core/memoryMode';
import {
  createDefaultEmbeddingPreset,
  createDefaultRerankPreset,
  type EmbeddingApiPreset,
  type MemoGraphController,
  type MemoGraphSettings,
  type PresetTestResult,
  type RerankApiPreset,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import { THINKING_EFFORT_LABELS } from '../../components/labels';
import {
  buildEmbeddingModelsFingerprint,
  buildEmbeddingTestFingerprint,
  buildRerankModelsFingerprint,
  buildRerankTestFingerprint,
} from '../../presetFingerprint';

interface RetrievalRulesSectionProps {
  settings: MemoGraphSettings;
  controller: MemoGraphController;
  onGoModels: () => void;
}

type RetrievalDrawerKind = 'embedding' | 'rerank' | 'rewrite' | 'decision' | null;

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function RetrievalRulesSection({
  settings,
  controller,
  onGoModels,
}: RetrievalRulesSectionProps) {
  const [activeDrawer, setActiveDrawer] = useState<RetrievalDrawerKind>(null);
  const [decisionMaxCandidatesInput, setDecisionMaxCandidatesInput] = useState(() =>
    String(settings.retrieval.decisionMaxCandidates),
  );

  // Embedding preset editor state
  const [selectedEmbId, setSelectedEmbId] = useState<string | null>(
    settings.activeEmbeddingPresetId ?? settings.embeddingPresets[0]?.id ?? null,
  );
  const [embDraft, setEmbDraft] = useState<EmbeddingApiPreset | null>(null);
  const [showEmbKey, setShowEmbKey] = useState(false);
  const [embModels, setEmbModels] = useState<string[]>([]);
  const [fetchingEmbModels, setFetchingEmbModels] = useState(false);
  const [embFetchError, setEmbFetchError] = useState<string | null>(null);
  const [testingEmb, setTestingEmb] = useState(false);
  const [embTestResult, setEmbTestResult] = useState<PresetTestResult | null>(null);

  // Rerank preset editor state
  const [selectedRerankId, setSelectedRerankId] = useState<string | null>(
    settings.activeRerankPresetId ?? settings.rerankPresets[0]?.id ?? null,
  );
  const [rerankDraft, setRerankDraft] = useState<RerankApiPreset | null>(null);
  const [showRerankKey, setShowRerankKey] = useState(false);
  const [rerankModels, setRerankModels] = useState<string[]>([]);
  const [fetchingRerankModels, setFetchingRerankModels] = useState(false);
  const [rerankFetchError, setRerankFetchError] = useState<string | null>(null);
  const [testingRerank, setTestingRerank] = useState(false);
  const [rerankTestResult, setRerankTestResult] = useState<PresetTestResult | null>(null);

  const mountedRef = useRef(true);
  const embFetchSeqRef = useRef(0);
  const embTestSeqRef = useRef(0);
  const rerankFetchSeqRef = useRef(0);
  const rerankTestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setDecisionMaxCandidatesInput(String(settings.retrieval.decisionMaxCandidates));
  }, [settings.retrieval.decisionMaxCandidates]);

  const resolvedEmbPreset =
    settings.embeddingPresets.find((p) => p.id === selectedEmbId) ??
    settings.embeddingPresets[0] ??
    null;
  const resolvedEmbId = resolvedEmbPreset?.id ?? null;
  const resolvedEmbPresetRef = useRef<EmbeddingApiPreset | null>(resolvedEmbPreset);
  resolvedEmbPresetRef.current = resolvedEmbPreset;
  const currentEmbIdRef = useRef<string | null>(resolvedEmbId);
  currentEmbIdRef.current = resolvedEmbId;
  const isEmbDrawerOpen = activeDrawer === 'embedding';

  useEffect(() => {
    if (selectedEmbId !== resolvedEmbId) {
      setSelectedEmbId(resolvedEmbId);
    }
  }, [selectedEmbId, resolvedEmbId]);

  // Sync draft & reset key visibility ONLY when opening/closing drawer or switching preset ID
  useEffect(() => {
    const target = resolvedEmbPresetRef.current;
    setEmbDraft(isEmbDrawerOpen && target ? { ...target } : null);
    embFetchSeqRef.current += 1;
    embTestSeqRef.current += 1;
    setFetchingEmbModels(false);
    setTestingEmb(false);
    setEmbFetchError(null);
    setEmbTestResult(null);
    setEmbModels([]);
    setShowEmbKey(false);
  }, [isEmbDrawerOpen, resolvedEmbId]);

  const currentEmbTestFp = useMemo(
    () => (embDraft ? buildEmbeddingTestFingerprint(embDraft, settings) : ''),
    [embDraft, settings.compatibility.bypassHostFetchHooks],
  );
  const currentEmbModelsFp = useMemo(
    () => (embDraft ? buildEmbeddingModelsFingerprint(embDraft, settings) : ''),
    [embDraft, settings.compatibility.bypassHostFetchHooks],
  );
  const currentEmbTestFpRef = useRef(currentEmbTestFp);
  currentEmbTestFpRef.current = currentEmbTestFp;
  const currentEmbModelsFpRef = useRef(currentEmbModelsFp);
  currentEmbModelsFpRef.current = currentEmbModelsFp;

  useEffect(() => {
    embTestSeqRef.current += 1;
    setTestingEmb(false);
    setEmbTestResult(null);
  }, [currentEmbTestFp]);

  useEffect(() => {
    embFetchSeqRef.current += 1;
    setFetchingEmbModels(false);
    setEmbFetchError(null);
    setEmbModels([]);
  }, [currentEmbModelsFp]);

  const resolvedRerankPreset =
    settings.rerankPresets.find((p) => p.id === selectedRerankId) ??
    settings.rerankPresets[0] ??
    null;
  const resolvedRerankId = resolvedRerankPreset?.id ?? null;
  const resolvedRerankPresetRef = useRef<RerankApiPreset | null>(resolvedRerankPreset);
  resolvedRerankPresetRef.current = resolvedRerankPreset;
  const currentRerankIdRef = useRef<string | null>(resolvedRerankId);
  currentRerankIdRef.current = resolvedRerankId;
  const rerankDrawerSessionRef = useRef(0);
  const rerankDraftRef = useRef<RerankApiPreset | null>(rerankDraft);
  rerankDraftRef.current = rerankDraft;
  const isRerankDrawerOpen = activeDrawer === 'rerank';

  useEffect(() => {
    if (selectedRerankId !== resolvedRerankId) {
      setSelectedRerankId(resolvedRerankId);
    }
  }, [selectedRerankId, resolvedRerankId]);

  // Sync draft & reset key visibility ONLY when opening/closing drawer or switching preset ID
  useEffect(() => {
    rerankDrawerSessionRef.current += 1;
    const target = resolvedRerankPresetRef.current;
    setRerankDraft(isRerankDrawerOpen && target ? { ...target } : null);
    rerankFetchSeqRef.current += 1;
    rerankTestSeqRef.current += 1;
    setFetchingRerankModels(false);
    setTestingRerank(false);
    setRerankFetchError(null);
    setRerankTestResult(null);
    setRerankModels([]);
    setShowRerankKey(false);
  }, [isRerankDrawerOpen, resolvedRerankId]);

  const currentRerankTestFp = useMemo(
    () => (rerankDraft ? buildRerankTestFingerprint(rerankDraft, settings) : ''),
    [rerankDraft, settings.compatibility.bypassHostFetchHooks],
  );
  const currentRerankModelsFp = useMemo(
    () => (rerankDraft ? buildRerankModelsFingerprint(rerankDraft, settings) : ''),
    [rerankDraft, settings.compatibility.bypassHostFetchHooks],
  );
  const currentRerankTestFpRef = useRef(currentRerankTestFp);
  currentRerankTestFpRef.current = currentRerankTestFp;
  const currentRerankModelsFpRef = useRef(currentRerankModelsFp);
  currentRerankModelsFpRef.current = currentRerankModelsFp;

  useEffect(() => {
    rerankTestSeqRef.current += 1;
    setTestingRerank(false);
    setRerankTestResult(null);
  }, [currentRerankTestFp]);

  useEffect(() => {
    rerankFetchSeqRef.current += 1;
    setFetchingRerankModels(false);
    setRerankFetchError(null);
    setRerankModels([]);
  }, [currentRerankModelsFp]);

  const activeExtractPreset = useMemo(
    () => settings.llmPresets.find((p) => p.id === settings.activeExtractPresetId) ?? null,
    [settings.llmPresets, settings.activeExtractPresetId],
  );
  const activeEmbPreset = useMemo(
    () =>
      settings.embeddingPresets.find((p) => p.id === settings.activeEmbeddingPresetId) ?? null,
    [settings.embeddingPresets, settings.activeEmbeddingPresetId],
  );
  const activeRerankPreset = useMemo(
    () => settings.rerankPresets.find((p) => p.id === settings.activeRerankPresetId) ?? null,
    [settings.rerankPresets, settings.activeRerankPresetId],
  );
  const hasActiveEmbedding = Boolean(activeEmbPreset);
  const hasActiveRerankPreset = Boolean(activeRerankPreset);

  const effectiveRewritePreset = useMemo(() => {
    const targetId = settings.retrieval.queryRewritePresetId ?? settings.activeExtractPresetId;
    if (!targetId) return null;
    return settings.llmPresets.find((p) => p.id === targetId) ?? null;
  }, [
    settings.retrieval.queryRewritePresetId,
    settings.activeExtractPresetId,
    settings.llmPresets,
  ]);
  const effectiveDecisionPreset = useMemo(() => {
    const targetId = settings.retrieval.decisionPresetId ?? settings.activeExtractPresetId;
    if (!targetId) return null;
    return settings.llmPresets.find((p) => p.id === targetId) ?? null;
  }, [
    settings.retrieval.decisionPresetId,
    settings.activeExtractPresetId,
    settings.llmPresets,
  ]);
  const hasHeavyDecisionThinking = Boolean(
    effectiveDecisionPreset &&
      (effectiveDecisionPreset.thinkingEffort === 'medium' ||
        effectiveDecisionPreset.thinkingEffort === 'high' ||
        effectiveDecisionPreset.thinkingEffort === 'xhigh' ||
        effectiveDecisionPreset.thinkingEffort === 'max'),
  );

  const currentMemoryMode = useMemo(() => detectMemoryMode(settings), [settings]);
  const [memoryModeNotice, setMemoryModeNotice] = useState<{
    text: string;
    focusTab?: 'embedding' | 'rerank' | 'rewrite' | 'decision' | 'llm';
  } | null>(null);
  const suppressModeNoticeClearRef = useRef(false);

  useEffect(() => {
    if (suppressModeNoticeClearRef.current) {
      suppressModeNoticeClearRef.current = false;
      return;
    }
    setMemoryModeNotice(null);
  }, [currentMemoryMode]);

  useEffect(() => {
    if (!memoryModeNotice?.focusTab) return;
    if (memoryModeNotice.focusTab === 'rerank') {
      if (hasActiveRerankPreset) setMemoryModeNotice(null);
      return;
    }
    if (currentMemoryMode === 'custom') return;
    const latest = applyMemoryMode(settings, currentMemoryMode);
    if (!latest.notice) {
      setMemoryModeNotice(null);
    } else if (
      latest.notice !== memoryModeNotice.text ||
      latest.focusTab !== memoryModeNotice.focusTab
    ) {
      setMemoryModeNotice({ text: latest.notice, focusTab: latest.focusTab });
    }
  }, [
    memoryModeNotice,
    currentMemoryMode,
    hasActiveRerankPreset,
    effectiveDecisionPreset,
    effectiveRewritePreset,
    settings,
  ]);

  const handleSelectMemoryMode = (mode: SelectableMemoryRecallMode) => {
    const result = applyMemoryMode(settings, mode);
    const nextMode = detectMemoryMode(result.settings);
    const changed =
      result.settings.retrieval.queryRewriteEnabled !== settings.retrieval.queryRewriteEnabled ||
      result.settings.retrieval.decisionEnabled !== settings.retrieval.decisionEnabled ||
      result.settings.activeRerankPresetId !== settings.activeRerankPresetId;
    if (changed) {
      void controller.updateSettings((prev) => applyMemoryMode(prev, mode).settings);
    }
    if (result.notice) {
      if (nextMode !== currentMemoryMode) {
        suppressModeNoticeClearRef.current = true;
      }
      setMemoryModeNotice({ text: result.notice, focusTab: result.focusTab });
    } else {
      suppressModeNoticeClearRef.current = false;
      setMemoryModeNotice(null);
    }
  };

  // Embedding handlers
  const handleAddEmbPreset = async () => {
    const next = createDefaultEmbeddingPreset(createId('emb'));
    next.name = `Embedding 渠道 ${settings.embeddingPresets.length + 1}`;
    await controller.saveEmbeddingPreset(next);
    if (!settings.activeEmbeddingPresetId) {
      await controller.updateSettings((prev) => ({
        ...prev,
        activeEmbeddingPresetId: next.id,
      }));
    }
    setSelectedEmbId(next.id);
  };

  const handleSaveEmbDraft = async () => {
    if (!embDraft) return;
    await controller.saveEmbeddingPreset(embDraft);
  };

  const handleFetchEmbModels = async () => {
    if (!embDraft) return;
    const targetPresetId = embDraft.id;
    const requestFp = currentEmbModelsFp;
    const seq = ++embFetchSeqRef.current;
    setFetchingEmbModels(true);
    setEmbFetchError(null);
    try {
      const models = await controller.fetchModelsForEmbeddingPreset(embDraft);
      if (
        !mountedRef.current ||
        embFetchSeqRef.current !== seq ||
        currentEmbIdRef.current !== targetPresetId ||
        currentEmbModelsFpRef.current !== requestFp
      ) {
        return;
      }
      setEmbModels(models);
    } catch (err) {
      if (
        !mountedRef.current ||
        embFetchSeqRef.current !== seq ||
        currentEmbIdRef.current !== targetPresetId ||
        currentEmbModelsFpRef.current !== requestFp
      ) {
        return;
      }
      setEmbFetchError(`拉取模型失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (
        mountedRef.current &&
        embFetchSeqRef.current === seq &&
        currentEmbIdRef.current === targetPresetId &&
        currentEmbModelsFpRef.current === requestFp
      ) {
        setFetchingEmbModels(false);
      }
    }
  };

  const handleTestEmb = async () => {
    if (!embDraft) return;
    const targetPresetId = embDraft.id;
    const requestFp = currentEmbTestFp;
    const seq = ++embTestSeqRef.current;
    setTestingEmb(true);
    setEmbTestResult(null);
    try {
      const res = await controller.testEmbeddingPreset(embDraft);
      if (
        !mountedRef.current ||
        embTestSeqRef.current !== seq ||
        currentEmbIdRef.current !== targetPresetId ||
        currentEmbTestFpRef.current !== requestFp
      ) {
        return;
      }
      setEmbTestResult(res);
    } catch (err) {
      if (
        !mountedRef.current ||
        embTestSeqRef.current !== seq ||
        currentEmbIdRef.current !== targetPresetId ||
        currentEmbTestFpRef.current !== requestFp
      ) {
        return;
      }
      setEmbTestResult({
        ok: false,
        latencyMs: 0,
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (
        mountedRef.current &&
        embTestSeqRef.current === seq &&
        currentEmbIdRef.current === targetPresetId &&
        currentEmbTestFpRef.current === requestFp
      ) {
        setTestingEmb(false);
      }
    }
  };

  // Rerank handlers
  const handleAddRerankPreset = async () => {
    const next = createDefaultRerankPreset(createId('rerank'));
    next.name = `Rerank 渠道 ${settings.rerankPresets.length + 1}`;
    await controller.saveRerankPreset(next);
    setSelectedRerankId(next.id);
  };

  const handleSaveRerankDraft = async () => {
    if (!rerankDraft) return;
    const submittedDraft = rerankDraft;
    const startedSession = rerankDrawerSessionRef.current;
    const normalized: RerankApiPreset = {
      ...submittedDraft,
      topN: Math.max(1, Math.round(Number.isFinite(submittedDraft.topN) ? submittedDraft.topN : 20)),
      scoreThreshold: Math.min(
        1,
        Math.max(
          0,
          Number.isFinite(submittedDraft.scoreThreshold) ? submittedDraft.scoreThreshold : 0.15,
        ),
      ),
      timeoutSec: Math.max(
        5,
        Math.round(Number.isFinite(submittedDraft.timeoutSec) ? submittedDraft.timeoutSec : 30),
      ),
    };
    await controller.saveRerankPreset(normalized);
    if (
      mountedRef.current &&
      rerankDrawerSessionRef.current === startedSession &&
      currentRerankIdRef.current === normalized.id &&
      rerankDraftRef.current === submittedDraft
    ) {
      setRerankDraft(normalized);
    }
  };

  const handleFetchRerankModels = async () => {
    if (!rerankDraft) return;
    const targetPresetId = rerankDraft.id;
    const requestFp = currentRerankModelsFp;
    const seq = ++rerankFetchSeqRef.current;
    setFetchingRerankModels(true);
    setRerankFetchError(null);
    try {
      const models = await controller.fetchModelsForRerankPreset(rerankDraft);
      if (
        !mountedRef.current ||
        rerankFetchSeqRef.current !== seq ||
        currentRerankIdRef.current !== targetPresetId ||
        currentRerankModelsFpRef.current !== requestFp
      ) {
        return;
      }
      setRerankModels(models);
    } catch (err) {
      if (
        !mountedRef.current ||
        rerankFetchSeqRef.current !== seq ||
        currentRerankIdRef.current !== targetPresetId ||
        currentRerankModelsFpRef.current !== requestFp
      ) {
        return;
      }
      setRerankFetchError(`拉取模型失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (
        mountedRef.current &&
        rerankFetchSeqRef.current === seq &&
        currentRerankIdRef.current === targetPresetId &&
        currentRerankModelsFpRef.current === requestFp
      ) {
        setFetchingRerankModels(false);
      }
    }
  };

  const handleTestRerank = async () => {
    if (!rerankDraft) return;
    const targetPresetId = rerankDraft.id;
    const requestFp = currentRerankTestFp;
    const seq = ++rerankTestSeqRef.current;
    setTestingRerank(true);
    setRerankTestResult(null);
    try {
      const res = await controller.testRerankPreset(rerankDraft);
      if (
        !mountedRef.current ||
        rerankTestSeqRef.current !== seq ||
        currentRerankIdRef.current !== targetPresetId ||
        currentRerankTestFpRef.current !== requestFp
      ) {
        return;
      }
      setRerankTestResult(res);
    } catch (err) {
      if (
        !mountedRef.current ||
        rerankTestSeqRef.current !== seq ||
        currentRerankIdRef.current !== targetPresetId ||
        currentRerankTestFpRef.current !== requestFp
      ) {
        return;
      }
      setRerankTestResult({
        ok: false,
        latencyMs: 0,
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (
        mountedRef.current &&
        rerankTestSeqRef.current === seq &&
        currentRerankIdRef.current === targetPresetId &&
        currentRerankTestFpRef.current === requestFp
      ) {
        setTestingRerank(false);
      }
    }
  };

  const focusTabActionLabel: Record<
    'embedding' | 'rerank' | 'rewrite' | 'decision',
    string
  > = {
    embedding: '配置 Embedding',
    rerank: '配置 Rerank',
    rewrite: '配置 Query 重写',
    decision: '配置 Decision',
  };

  return (
    <div class="mg-col" style={{ gap: '16px' }}>
      {/* Memory Mode Quick Switcher */}
      <div class="mg-card mg-mode-panel">
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h3 class="mg-section-heading" style={{ marginBottom: '2px' }}>
              记忆模式
            </h3>
            <p class="mg-hint" style={{ margin: 0 }}>
              一键切换常用召回组合，下方增强模块可按需在抽屉中细调。
            </p>
          </div>
          <span
            class={`mg-badge ${
              currentMemoryMode === 'custom' ? 'mg-badge--loop' : 'mg-badge--entity'
            }`}
          >
            当前：{getMemoryModeLabel(currentMemoryMode)}
          </span>
        </div>

        <div class="mg-mode-grid" role="group" aria-label="记忆模式选择">
          {MEMORY_MODE_DESCRIPTORS.map((descriptor) => {
            const isSelected = currentMemoryMode === descriptor.id;
            return (
              <button
                key={descriptor.id}
                type="button"
                aria-pressed={isSelected}
                class={`mg-mode-card ${isSelected ? 'mg-mode-card--active' : ''}`}
                onClick={() => handleSelectMemoryMode(descriptor.id)}
              >
                <div class="mg-mode-card-head">
                  <span class="mg-mode-card-title">{descriptor.label}</span>
                  <span
                    class={`mg-badge ${
                      isSelected ? 'mg-badge--success' : 'mg-mode-card-tag'
                    }`}
                  >
                    {descriptor.tag}
                  </span>
                </div>
                <div class="mg-mode-card-desc">{descriptor.summary}</div>
                <div class="mg-mode-card-meta mg-mono">{descriptor.latencyHint}</div>
              </button>
            );
          })}
        </div>

        {memoryModeNotice && (
          <div
            class={`mg-alert ${
              memoryModeNotice.focusTab ? 'mg-alert--warning' : 'mg-alert--info'
            }`}
            style={{
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
            }}
          >
            <div class="mg-row" style={{ gap: '8px', flex: 1, minWidth: '200px' }}>
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>{memoryModeNotice.text}</span>
            </div>
            {memoryModeNotice.focusTab === 'llm' ? (
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => {
                  setMemoryModeNotice(null);
                  onGoModels();
                }}
              >
                前往模型与渠道
                <ArrowRight size={13} />
              </button>
            ) : memoryModeNotice.focusTab ? (
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => {
                  const target = memoryModeNotice.focusTab;
                  if (target && target !== 'llm') {
                    setActiveDrawer(target);
                  }
                }}
              >
                <SlidersHorizontal size={13} />
                {focusTabActionLabel[memoryModeNotice.focusTab]}
              </button>
            ) : null}
          </div>
        )}

        <p class="mg-hint mg-mode-footnote">
          已激活的 Embedding 渠道在所有模式下都会自动参与检索；切换模式不会删除已保存预设。
        </p>
      </div>

      {/* 4 Lightweight Retrieval Enhancement Module Cards */}
      <div class="mg-col" style={{ gap: '10px' }}>
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h3 class="mg-section-heading" style={{ marginBottom: '2px' }}>
              检索增强模块
            </h3>
            <p class="mg-hint" style={{ margin: 0 }}>
              点击「管理 / 配置」在抽屉中编辑渠道预设、模型列表与参数。
            </p>
          </div>
        </div>

        <div class="mg-module-grid">
          {/* 1. Embedding */}
          <div class="mg-card mg-module-card">
            <div class="mg-module-card-head">
              <div class="mg-row" style={{ gap: '8px', minWidth: 0 }}>
                <span class="mg-hub-icon mg-hub-icon--entity mg-hub-icon--sm">
                  <Database size={15} />
                </span>
                <strong class="mg-module-title">Embedding 向量</strong>
              </div>
              <span class={`mg-badge ${hasActiveEmbedding ? 'mg-badge--success' : 'mg-badge--muted'}`}>
                {hasActiveEmbedding ? '已激活' : '未启用'}
              </span>
            </div>

            <div class="mg-module-channel mg-mono">
              {activeEmbPreset
                ? `${activeEmbPreset.name} · ${activeEmbPreset.model || '未填模型'}`
                : settings.embeddingPresets.length > 0
                  ? `已保存 ${settings.embeddingPresets.length} 个渠道（未激活）`
                  : '未配置渠道 · 当前使用纯本地检索'}
            </div>

            <p class="mg-hint mg-module-desc">
              为实体、事件与原句生成语义向量，配合图谱扩散提升远期同义召回。
            </p>

            <div class="mg-module-footer">
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setActiveDrawer('embedding')}
              >
                <SlidersHorizontal size={13} />
                管理 / 配置
              </button>
            </div>
          </div>

          {/* 2. Rerank */}
          <div class="mg-card mg-module-card">
            <div class="mg-module-card-head">
              <div class="mg-row" style={{ gap: '8px', minWidth: 0 }}>
                <span class="mg-hub-icon mg-hub-icon--event mg-hub-icon--sm">
                  <ArrowUpDown size={15} />
                </span>
                <strong class="mg-module-title">Rerank 重排</strong>
              </div>
              <span
                class={`mg-badge ${hasActiveRerankPreset ? 'mg-badge--success' : 'mg-badge--muted'}`}
              >
                {hasActiveRerankPreset ? '已激活' : '未启用'}
              </span>
            </div>

            <div class="mg-module-channel mg-mono">
              {activeRerankPreset
                ? `${activeRerankPreset.name} · Top ${activeRerankPreset.topN} / 阈值 ${activeRerankPreset.scoreThreshold.toFixed(2)}`
                : settings.rerankPresets.length > 0
                  ? `已保存 ${settings.rerankPresets.length} 个渠道（未激活）`
                  : '未配置渠道（可选）'}
            </div>

            <p class="mg-hint mg-module-desc">
              兼容标准 /rerank 接口，对远期候选精排滤噪，不影响连续桥与关键认知关系。
            </p>

            <div class="mg-module-footer">
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setActiveDrawer('rerank')}
              >
                <SlidersHorizontal size={13} />
                管理 / 配置
              </button>
            </div>
          </div>

          {/* 3. Query Rewrite */}
          <div class="mg-card mg-module-card">
            <div class="mg-module-card-head">
              <div class="mg-row" style={{ gap: '8px', minWidth: 0 }}>
                <span class="mg-hub-icon mg-hub-icon--tom mg-hub-icon--sm">
                  <Sparkles size={15} />
                </span>
                <strong class="mg-module-title">Query 重写</strong>
              </div>
              <div class="mg-row" style={{ gap: '8px' }}>
                <span
                  class={`mg-badge ${
                    settings.retrieval.queryRewriteEnabled
                      ? effectiveRewritePreset
                        ? 'mg-badge--success'
                        : 'mg-badge--warning'
                      : 'mg-badge--muted'
                  }`}
                >
                  {settings.retrieval.queryRewriteEnabled
                    ? effectiveRewritePreset
                      ? '生效中'
                      : '缺渠道'
                    : '未启用'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="启用 Query 重写"
                  aria-checked={settings.retrieval.queryRewriteEnabled}
                  class={`mg-switch mg-switch--sm ${
                    settings.retrieval.queryRewriteEnabled ? 'mg-switch--on' : ''
                  }`}
                  onClick={() =>
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      retrieval: {
                        ...prev.retrieval,
                        queryRewriteEnabled: !prev.retrieval.queryRewriteEnabled,
                      },
                    }))
                  }
                >
                  <span class="mg-switch-thumb" />
                </button>
              </div>
            </div>

            <div class="mg-module-channel mg-mono">
              {effectiveRewritePreset
                ? `${settings.retrieval.queryRewritePresetId ? '专属渠道' : '跟随抽取'}：${effectiveRewritePreset.name}`
                : '未指定可用副模型渠道'}
            </div>

            <p class="mg-hint mg-module-desc">
              召回前扩展检索词与目标实体，遇「继续」等短指令时参考上轮悬念。
            </p>

            <div class="mg-module-footer">
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setActiveDrawer('rewrite')}
              >
                <SlidersHorizontal size={13} />
                管理 / 配置
              </button>
            </div>
          </div>

          {/* 4. Decision Referee */}
          <div class="mg-card mg-module-card">
            <div class="mg-module-card-head">
              <div class="mg-row" style={{ gap: '8px', minWidth: 0 }}>
                <span class="mg-hub-icon mg-hub-icon--loop mg-hub-icon--sm">
                  <Zap size={15} />
                </span>
                <strong class="mg-module-title">Decision 裁判</strong>
              </div>
              <div class="mg-row" style={{ gap: '8px' }}>
                <span
                  class={`mg-badge ${
                    settings.retrieval.decisionEnabled
                      ? effectiveDecisionPreset
                        ? 'mg-badge--success'
                        : 'mg-badge--warning'
                      : 'mg-badge--muted'
                  }`}
                >
                  {settings.retrieval.decisionEnabled
                    ? effectiveDecisionPreset
                      ? '生效中'
                      : '缺渠道'
                    : '未启用'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="启用 Decision 裁判"
                  aria-checked={settings.retrieval.decisionEnabled}
                  class={`mg-switch mg-switch--sm ${
                    settings.retrieval.decisionEnabled ? 'mg-switch--on' : ''
                  }`}
                  onClick={() =>
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      retrieval: {
                        ...prev.retrieval,
                        decisionEnabled: !prev.retrieval.decisionEnabled,
                      },
                    }))
                  }
                >
                  <span class="mg-switch-thumb" />
                </button>
              </div>
            </div>

            <div class="mg-module-channel mg-mono">
              {effectiveDecisionPreset
                ? `${settings.retrieval.decisionPresetId ? '专属渠道' : '跟随抽取'}：${effectiveDecisionPreset.name} · 上限 ${settings.retrieval.decisionMaxCandidates}`
                : `未指定可用副模型渠道 · 上限 ${settings.retrieval.decisionMaxCandidates}`}
            </div>

            <p class="mg-hint mg-module-desc">
              由快模型从粗召回候选中筛选贴合当下剧情的远期记忆与伏笔，失败自动降级。
            </p>

            <div class="mg-module-footer">
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setActiveDrawer('decision')}
              >
                <SlidersHorizontal size={13} />
                管理 / 配置
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Drawer 1: Embedding */}
      <FocusDrawer
        open={activeDrawer === 'embedding'}
        title="Embedding 向量渠道"
        subtitle="为实体、事件与原句生成语义向量；未配置时自动使用纯本地检索。"
        headerBadge={
          hasActiveEmbedding ? (
            <span class="mg-badge mg-badge--success">已激活</span>
          ) : (
            <span class="mg-badge mg-badge--muted">未激活</span>
          )
        }
        width="lg"
        onClose={() => setActiveDrawer(null)}
        footer={
          embDraft ? (
            <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn"
                disabled={testingEmb}
                onClick={handleTestEmb}
              >
                {testingEmb ? <Loader2 size={14} class="mg-spin" /> : <Wifi size={14} />}
                测试连通性
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--primary"
                onClick={handleSaveEmbDraft}
              >
                <Save size={14} />
                保存 Embedding 预设
              </button>
            </div>
          ) : undefined
        }
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          {/* Preset Switcher Strip */}
          <div class="mg-drawer-preset-strip">
            {settings.embeddingPresets.map((preset) => {
              const isActive = settings.activeEmbeddingPresetId === preset.id;
              const isSelected = selectedEmbId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  class={`mg-drawer-preset-pill ${isSelected ? 'mg-drawer-preset-pill--selected' : ''}`}
                  onClick={() => setSelectedEmbId(preset.id)}
                >
                  <span>{preset.name}</span>
                  {isActive && <span class="mg-badge mg-badge--entity">激活</span>}
                </button>
              );
            })}
            <button
              type="button"
              class="mg-btn mg-btn--xs mg-btn--accent"
              onClick={handleAddEmbPreset}
            >
              <Plus size={12} />
              新增渠道
            </button>
          </div>

          {embDraft ? (
            <div class="mg-col" style={{ gap: '14px' }}>
              <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <button
                  type="button"
                  class={`mg-btn mg-btn--xs ${
                    settings.activeEmbeddingPresetId === embDraft.id ? 'mg-btn--primary' : ''
                  }`}
                  onClick={() =>
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      activeEmbeddingPresetId:
                        prev.activeEmbeddingPresetId === embDraft.id ? null : embDraft.id,
                    }))
                  }
                >
                  <Zap size={12} />
                  {settings.activeEmbeddingPresetId === embDraft.id
                    ? '已激活（点击停用）'
                    : '设为当前 Embedding 渠道'}
                </button>

                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--danger"
                  onClick={() => void controller.deleteEmbeddingPreset(embDraft.id)}
                >
                  <Trash2 size={12} />
                  删除预设
                </button>
              </div>

              <div class="mg-form-grid mg-form-grid--mobile-2col">
                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">渠道名</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={embDraft.name}
                    onInput={(e) =>
                      setEmbDraft({ ...embDraft, name: (e.target as HTMLInputElement).value })
                    }
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">API 地址（Base URL）</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="https://api.openai.com/v1"
                    value={embDraft.baseUrl}
                    onInput={(e) =>
                      setEmbDraft({ ...embDraft, baseUrl: (e.target as HTMLInputElement).value })
                    }
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">API 密钥</label>
                  <div class="mg-row">
                    <input
                      type={showEmbKey ? 'text' : 'password'}
                      class="mg-input mg-mono"
                      placeholder="sk-..."
                      value={embDraft.apiKey}
                      onInput={(e) =>
                        setEmbDraft({ ...embDraft, apiKey: (e.target as HTMLInputElement).value })
                      }
                    />
                    <button
                      type="button"
                      class="mg-icon-btn"
                      title={showEmbKey ? '隐藏密钥' : '显示密钥'}
                      onClick={() => setShowEmbKey((v) => !v)}
                    >
                      {showEmbKey ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">Embedding 模型</label>
                  <div class="mg-row">
                    <input
                      type="text"
                      class="mg-input mg-mono"
                      placeholder="text-embedding-3-small / BAAI/bge-m3"
                      value={embDraft.model}
                      onInput={(e) =>
                        setEmbDraft({ ...embDraft, model: (e.target as HTMLInputElement).value })
                      }
                    />
                    <button
                      type="button"
                      class="mg-btn mg-btn--sm"
                      disabled={fetchingEmbModels}
                      onClick={handleFetchEmbModels}
                    >
                      <RefreshCw size={13} class={fetchingEmbModels ? 'mg-spin' : ''} />
                      拉取模型
                    </button>
                  </div>
                  {embFetchError && (
                    <div
                      class="mg-hint"
                      role="alert"
                      style={{ color: 'var(--mg-danger)', marginTop: '6px' }}
                    >
                      {embFetchError}
                    </div>
                  )}
                  {embModels.length > 0 && (
                    <select
                      class="mg-select mg-mono"
                      style={{ marginTop: '6px' }}
                      value={embDraft.model}
                      onChange={(e) =>
                        setEmbDraft({
                          ...embDraft,
                          model: (e.target as HTMLSelectElement).value,
                        })
                      }
                    >
                      <option value="">选择拉取到的模型…</option>
                      {embModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div class="mg-field">
                  <label class="mg-label">超时（秒）</label>
                  <input
                    type="number"
                    min="5"
                    max="300"
                    class="mg-input mg-mono"
                    value={embDraft.timeoutSec}
                    onInput={(e) =>
                      setEmbDraft({
                        ...embDraft,
                        timeoutSec: Math.max(
                          5,
                          Number((e.target as HTMLInputElement).value) || 30,
                        ),
                      })
                    }
                  />
                </div>

                <div class="mg-field">
                  <label class="mg-label">
                    <span>可选维度（Dimensions）</span>
                    <span class="mg-hint">留空默认</span>
                  </label>
                  <input
                    type="number"
                    min="64"
                    step="64"
                    class="mg-input mg-mono"
                    placeholder="如 1024 / 1536"
                    value={embDraft.dimensions ?? ''}
                    onInput={(e) => {
                      const raw = (e.target as HTMLInputElement).value.trim();
                      setEmbDraft({
                        ...embDraft,
                        dimensions: raw === '' ? null : Number(raw),
                      });
                    }}
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">排除参数（逗号分隔）</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="dimensions, encoding_format"
                    value={embDraft.excludedParams}
                    onInput={(e) =>
                      setEmbDraft({
                        ...embDraft,
                        excludedParams: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </div>
              </div>

              {embTestResult && (
                <div
                  class={`mg-alert ${embTestResult.ok ? 'mg-alert--success' : 'mg-alert--danger'}`}
                >
                  {embTestResult.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                  <div>
                    <strong>
                      {embTestResult.ok ? '向量连通正常' : '连通失败'} ·{' '}
                      <span class="mg-mono">{embTestResult.latencyMs}ms</span>
                      {embTestResult.dimensions ? (
                        <span class="mg-badge mg-badge--entity mg-mono" style={{ marginLeft: '8px' }}>
                          维度 {embTestResult.dimensions}
                        </span>
                      ) : null}
                    </strong>
                    <div>{embTestResult.detail}</div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div class="mg-card" style={{ padding: '24px 18px', textAlign: 'center' }}>
              <div class="mg-serif" style={{ fontWeight: 700, marginBottom: '6px' }}>
                尚未配置向量渠道
              </div>
              <p class="mg-hint" style={{ margin: '0 0 12px' }}>
                可选配置，适合提升长对话中跨表述的语义回忆。
              </p>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                onClick={handleAddEmbPreset}
              >
                <Plus size={13} />
                新增向量渠道
              </button>
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 2: Rerank */}
      <FocusDrawer
        open={activeDrawer === 'rerank'}
        title="Rerank 重排渠道"
        subtitle="兼容标准 /rerank 接口，对远期候选精排滤噪。"
        headerBadge={
          hasActiveRerankPreset ? (
            <span class="mg-badge mg-badge--success">已激活</span>
          ) : (
            <span class="mg-badge mg-badge--muted">未激活</span>
          )
        }
        width="lg"
        onClose={() => setActiveDrawer(null)}
        footer={
          rerankDraft ? (
            <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn"
                disabled={testingRerank}
                onClick={handleTestRerank}
              >
                {testingRerank ? <Loader2 size={14} class="mg-spin" /> : <Wifi size={14} />}
                测试连通性
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--primary"
                onClick={handleSaveRerankDraft}
              >
                <Save size={14} />
                保存 Rerank 预设
              </button>
            </div>
          ) : undefined
        }
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          {/* Preset Switcher Strip */}
          <div class="mg-drawer-preset-strip">
            {settings.rerankPresets.map((preset) => {
              const isActive = settings.activeRerankPresetId === preset.id;
              const isSelected = selectedRerankId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  class={`mg-drawer-preset-pill ${isSelected ? 'mg-drawer-preset-pill--selected' : ''}`}
                  onClick={() => setSelectedRerankId(preset.id)}
                >
                  <span>{preset.name}</span>
                  {isActive && <span class="mg-badge mg-badge--entity">激活</span>}
                </button>
              );
            })}
            <button
              type="button"
              class="mg-btn mg-btn--xs mg-btn--accent"
              onClick={handleAddRerankPreset}
            >
              <Plus size={12} />
              新增渠道
            </button>
          </div>

          {rerankDraft ? (
            <div class="mg-col" style={{ gap: '14px' }}>
              <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <button
                  type="button"
                  class={`mg-btn mg-btn--xs ${
                    settings.activeRerankPresetId === rerankDraft.id ? 'mg-btn--primary' : ''
                  }`}
                  onClick={() =>
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      activeRerankPresetId:
                        prev.activeRerankPresetId === rerankDraft.id ? null : rerankDraft.id,
                    }))
                  }
                >
                  <Zap size={12} />
                  {settings.activeRerankPresetId === rerankDraft.id
                    ? '已激活（点击停用）'
                    : '设为当前 Rerank 渠道'}
                </button>

                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--danger"
                  onClick={() => void controller.deleteRerankPreset(rerankDraft.id)}
                >
                  <Trash2 size={12} />
                  删除预设
                </button>
              </div>

              <div class="mg-form-grid mg-form-grid--mobile-2col">
                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">渠道名</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={rerankDraft.name}
                    onInput={(e) =>
                      setRerankDraft({
                        ...rerankDraft,
                        name: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">API 地址（Base URL）</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="https://api.siliconflow.cn/v1"
                    value={rerankDraft.baseUrl}
                    onInput={(e) =>
                      setRerankDraft({
                        ...rerankDraft,
                        baseUrl: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">API 密钥</label>
                  <div class="mg-row">
                    <input
                      type={showRerankKey ? 'text' : 'password'}
                      class="mg-input mg-mono"
                      placeholder="sk-..."
                      value={rerankDraft.apiKey}
                      onInput={(e) =>
                        setRerankDraft({
                          ...rerankDraft,
                          apiKey: (e.target as HTMLInputElement).value,
                        })
                      }
                    />
                    <button
                      type="button"
                      class="mg-icon-btn"
                      title={showRerankKey ? '隐藏密钥' : '显示密钥'}
                      onClick={() => setShowRerankKey((v) => !v)}
                    >
                      {showRerankKey ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">Rerank 模型</label>
                  <div class="mg-row">
                    <input
                      type="text"
                      class="mg-input mg-mono"
                      placeholder="BAAI/bge-reranker-v2-m3"
                      value={rerankDraft.model}
                      onInput={(e) =>
                        setRerankDraft({
                          ...rerankDraft,
                          model: (e.target as HTMLInputElement).value,
                        })
                      }
                    />
                    <button
                      type="button"
                      class="mg-btn mg-btn--sm"
                      disabled={fetchingRerankModels}
                      onClick={handleFetchRerankModels}
                    >
                      <RefreshCw size={13} class={fetchingRerankModels ? 'mg-spin' : ''} />
                      拉取模型
                    </button>
                  </div>
                  {rerankFetchError && (
                    <div
                      class="mg-hint"
                      role="alert"
                      style={{ color: 'var(--mg-danger)', marginTop: '6px' }}
                    >
                      {rerankFetchError}
                    </div>
                  )}
                  {rerankModels.length > 0 && (
                    <select
                      class="mg-select mg-mono"
                      style={{ marginTop: '6px' }}
                      value={rerankDraft.model}
                      onChange={(e) =>
                        setRerankDraft({
                          ...rerankDraft,
                          model: (e.target as HTMLSelectElement).value,
                        })
                      }
                    >
                      <option value="">选择拉取到的模型…</option>
                      {rerankModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div class="mg-field">
                  <label class="mg-label">
                    <span>最大返回数（Top N）</span>
                    <span class="mg-hint">≥ 1</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="200"
                    step="1"
                    class="mg-input mg-mono"
                    value={rerankDraft.topN}
                    onInput={(e) => {
                      const raw = Number((e.target as HTMLInputElement).value);
                      setRerankDraft({
                        ...rerankDraft,
                        topN: Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : 20,
                      });
                    }}
                  />
                </div>

                <div class="mg-field">
                  <label class="mg-label">超时（秒）</label>
                  <input
                    type="number"
                    min="5"
                    max="300"
                    class="mg-input mg-mono"
                    value={rerankDraft.timeoutSec}
                    onInput={(e) =>
                      setRerankDraft({
                        ...rerankDraft,
                        timeoutSec: Math.max(
                          5,
                          Number((e.target as HTMLInputElement).value) || 30,
                        ),
                      })
                    }
                  />
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">
                    <span>相关性阈值（Score Threshold）</span>
                    <span class="mg-mono" style={{ fontWeight: 700 }}>
                      {rerankDraft.scoreThreshold.toFixed(2)}
                    </span>
                  </label>
                  <div class="mg-row">
                    <input
                      type="range"
                      class="mg-range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={rerankDraft.scoreThreshold}
                      onInput={(e) => {
                        const raw = Number((e.target as HTMLInputElement).value);
                        setRerankDraft({
                          ...rerankDraft,
                          scoreThreshold: Number.isFinite(raw)
                            ? Math.min(1, Math.max(0, raw))
                            : 0.15,
                        });
                      }}
                    />
                    <input
                      type="number"
                      class="mg-input mg-mono"
                      style={{ width: '88px' }}
                      min={0}
                      max={1}
                      step={0.01}
                      value={rerankDraft.scoreThreshold}
                      onInput={(e) => {
                        const str = (e.target as HTMLInputElement).value.trim();
                        if (str === '') return;
                        const raw = Number(str);
                        if (!Number.isFinite(raw)) return;
                        setRerankDraft({
                          ...rerankDraft,
                          scoreThreshold: Math.min(1, Math.max(0, raw)),
                        });
                      }}
                    />
                  </div>
                </div>

                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">排除参数（逗号分隔）</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="return_documents, top_n"
                    value={rerankDraft.excludedParams}
                    onInput={(e) =>
                      setRerankDraft({
                        ...rerankDraft,
                        excludedParams: (e.target as HTMLInputElement).value,
                      })
                    }
                  />
                </div>
              </div>

              {rerankTestResult && (
                <div
                  class={`mg-alert ${rerankTestResult.ok ? 'mg-alert--success' : 'mg-alert--danger'}`}
                >
                  {rerankTestResult.ok ? (
                    <CheckCircle2 size={15} />
                  ) : (
                    <AlertTriangle size={15} />
                  )}
                  <div>
                    <strong>
                      {rerankTestResult.ok ? 'Rerank 连通正常' : '连通失败'} ·{' '}
                      <span class="mg-mono">{rerankTestResult.latencyMs}ms</span>
                    </strong>
                    <div>{rerankTestResult.detail}</div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div class="mg-card" style={{ padding: '24px 18px', textAlign: 'center' }}>
              <div class="mg-serif" style={{ fontWeight: 700, marginBottom: '6px' }}>
                尚未配置 Rerank 渠道
              </div>
              <p class="mg-hint" style={{ margin: '0 0 12px' }}>
                配置后可对远期候选记忆做交叉精排与阈值滤噪。
              </p>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                onClick={handleAddRerankPreset}
              >
                <Plus size={13} />
                新增 Rerank 渠道
              </button>
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 3: Query Rewrite */}
      <FocusDrawer
        open={activeDrawer === 'rewrite'}
        title="Query 重写"
        subtitle="召回前由副模型扩展检索词与目标实体，无远期截断或超时时自动跳过。"
        headerBadge={
          settings.retrieval.queryRewriteEnabled && effectiveRewritePreset ? (
            <span class="mg-badge mg-badge--success">生效中</span>
          ) : (
            <span class="mg-badge mg-badge--muted">
              {settings.retrieval.queryRewriteEnabled ? '缺渠道' : '未启用'}
            </span>
          )
        }
        width="md"
        onClose={() => setActiveDrawer(null)}
      >
        <div class="mg-col" style={{ gap: '16px' }}>
          <div class="mg-row-between">
            <div>
              <div class="mg-label">启用图谱感知 Query 重写</div>
              <div class="mg-hint">
                遇「继续」等短指令时自动参考上轮悬念，扩展召回查询词。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.retrieval.queryRewriteEnabled}
              class={`mg-switch ${
                settings.retrieval.queryRewriteEnabled ? 'mg-switch--on' : ''
              }`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    queryRewriteEnabled: !prev.retrieval.queryRewriteEnabled,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          <hr class="mg-divider" />

          <div class="mg-field">
            <label class="mg-label">
              <span>重写所用副模型渠道</span>
              <span class="mg-hint">推荐低延迟快模型</span>
            </label>
            <select
              class="mg-select"
              value={settings.retrieval.queryRewritePresetId ?? ''}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                void controller.updateSettings((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    queryRewritePresetId: val ? val : null,
                  },
                }));
              }}
            >
              <option value="">
                跟随记忆抽取渠道（默认
                {activeExtractPreset ? ` · ${activeExtractPreset.name}` : ''}）
              </option>
              {settings.llmPresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.model ? ` (${p.model})` : ''}
                </option>
              ))}
            </select>
          </div>

          {settings.llmPresets.length === 0 && (
            <div class="mg-alert mg-alert--warning">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '10px' }}>
                <span>尚未配置任何副模型渠道，Query 重写需要复用「模型与渠道」中的预设。</span>
                <button
                  type="button"
                  class="mg-btn mg-btn--sm mg-btn--accent"
                  onClick={() => {
                    setActiveDrawer(null);
                    onGoModels();
                  }}
                >
                  <Cpu size={13} />
                  前往模型与渠道
                </button>
              </div>
            </div>
          )}

          {settings.llmPresets.length > 0 &&
            !settings.retrieval.queryRewritePresetId &&
            !activeExtractPreset && (
              <div class="mg-alert mg-alert--info">
                <Info size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '10px' }}>
                  <span>当前选择跟随抽取模型，但尚未指定抽取渠道；可在上方直接选择，或前往模型页指派。</span>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm"
                    onClick={() => {
                      setActiveDrawer(null);
                      onGoModels();
                    }}
                  >
                    <Cpu size={13} />
                    查看模型与渠道
                  </button>
                </div>
              </div>
            )}
        </div>
      </FocusDrawer>

      {/* Drawer 4: Decision Referee */}
      <FocusDrawer
        open={activeDrawer === 'decision'}
        title="Decision 记忆决策裁判"
        subtitle="由快速模型从粗召回候选中挑出最贴合当下剧情的远期记忆与伏笔。"
        headerBadge={
          settings.retrieval.decisionEnabled && effectiveDecisionPreset ? (
            <span class="mg-badge mg-badge--success">生效中</span>
          ) : (
            <span class="mg-badge mg-badge--muted">
              {settings.retrieval.decisionEnabled ? '缺渠道' : '未启用'}
            </span>
          )
        }
        width="md"
        onClose={() => setActiveDrawer(null)}
      >
        <div class="mg-col" style={{ gap: '16px' }}>
          <div class="mg-row-between">
            <div>
              <div class="mg-label">启用 Decision 记忆决策裁判</div>
              <div class="mg-hint">不改写原文，超时或异常时自动降级回本地排序。</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="启用 Decision 记忆决策裁判"
              aria-checked={settings.retrieval.decisionEnabled}
              class={`mg-switch ${
                settings.retrieval.decisionEnabled ? 'mg-switch--on' : ''
              }`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    decisionEnabled: !prev.retrieval.decisionEnabled,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          <hr class="mg-divider" />

          <div class="mg-field">
            <label class="mg-label">
              <span>裁判所用副模型渠道</span>
              <span class="mg-hint">建议选用低思考强度的快模型</span>
            </label>
            <select
              class="mg-select"
              value={settings.retrieval.decisionPresetId ?? ''}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                void controller.updateSettings((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    decisionPresetId: val ? val : null,
                  },
                }));
              }}
            >
              <option value="">
                跟随记忆抽取渠道（默认
                {activeExtractPreset ? ` · ${activeExtractPreset.name}` : ''}）
              </option>
              {settings.llmPresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.model ? ` (${p.model})` : ''}
                </option>
              ))}
            </select>
          </div>

          {settings.llmPresets.length === 0 && (
            <div class="mg-alert mg-alert--warning">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '10px' }}>
                <span>尚未配置副模型渠道，Decision 裁判需要复用「模型与渠道」中的预设。</span>
                <button
                  type="button"
                  class="mg-btn mg-btn--sm mg-btn--accent"
                  onClick={() => {
                    setActiveDrawer(null);
                    onGoModels();
                  }}
                >
                  <Cpu size={13} />
                  前往模型与渠道
                </button>
              </div>
            </div>
          )}

          {settings.llmPresets.length > 0 && !effectiveDecisionPreset && (
            <div class="mg-alert mg-alert--info">
              <Info size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '10px' }}>
                <span>
                  {settings.retrieval.decisionPresetId
                    ? '当前绑定的副模型渠道已不存在，请重新选择或切回跟随抽取渠道。'
                    : '当前选择跟随抽取模型，但尚未指定抽取渠道；请直接选择或前往模型页激活。'}
                </span>
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => {
                    setActiveDrawer(null);
                    onGoModels();
                  }}
                >
                  <Cpu size={13} />
                  查看模型与渠道
                </button>
              </div>
            </div>
          )}

          <hr class="mg-divider" />

          <div class="mg-field">
            <label class="mg-label">
              <span>候选记忆池上限</span>
              <span class="mg-hint">
                推荐 24~32 · 当前{' '}
                <strong class="mg-mono">{settings.retrieval.decisionMaxCandidates}</strong> 条
              </span>
            </label>
            <div class="mg-row">
              <input
                type="range"
                class="mg-range"
                min={10}
                max={48}
                step={1}
                value={settings.retrieval.decisionMaxCandidates}
                onInput={(e) => {
                  const next = Math.max(
                    10,
                    Math.min(48, Math.round(Number((e.target as HTMLInputElement).value) || 30)),
                  );
                  setDecisionMaxCandidatesInput(String(next));
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    retrieval: {
                      ...prev.retrieval,
                      decisionMaxCandidates: next,
                    },
                  }));
                }}
              />
              <input
                type="number"
                class="mg-input mg-mono"
                style={{ width: '80px' }}
                min={10}
                max={48}
                step={1}
                value={decisionMaxCandidatesInput}
                onInput={(e) => {
                  const raw = (e.target as HTMLInputElement).value;
                  setDecisionMaxCandidatesInput(raw);
                  const trimmed = raw.trim();
                  if (trimmed === '') return;
                  const parsed = Number(trimmed);
                  if (Number.isInteger(parsed) && parsed >= 10 && parsed <= 48) {
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      retrieval: {
                        ...prev.retrieval,
                        decisionMaxCandidates: parsed,
                      },
                    }));
                  }
                }}
                onBlur={() => {
                  const parsed = Number(decisionMaxCandidatesInput.trim());
                  const clamped = Number.isFinite(parsed)
                    ? Math.min(48, Math.max(10, Math.round(parsed)))
                    : 30;
                  setDecisionMaxCandidatesInput(String(clamped));
                  if (clamped !== settings.retrieval.decisionMaxCandidates) {
                    void controller.updateSettings((prev) => ({
                      ...prev,
                      retrieval: {
                        ...prev.retrieval,
                        decisionMaxCandidates: clamped,
                      },
                    }));
                  }
                }}
              />
            </div>
          </div>

          <div class="mg-row-between">
            <div>
              <div class="mg-label">允许跳过远期记忆</div>
              <div class="mg-hint">
                裁判判定当前只需近期上下文时，可跳过远期记忆，仍保留连续桥。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="允许跳过远期记忆"
              aria-checked={settings.retrieval.decisionAllowSkipRecall}
              class={`mg-switch ${
                settings.retrieval.decisionAllowSkipRecall ? 'mg-switch--on' : ''
              }`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  retrieval: {
                    ...prev.retrieval,
                    decisionAllowSkipRecall: !prev.retrieval.decisionAllowSkipRecall,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          {(hasActiveRerankPreset || hasHeavyDecisionThinking) && (
            <div class="mg-alert mg-alert--info">
              <Info
                size={15}
                style={{ flexShrink: 0, marginTop: '2px', color: 'var(--mg-entity)' }}
              />
              <div>
                <div style={{ fontWeight: 600, marginBottom: '2px' }}>延迟提醒</div>
                <div>
                  {hasActiveRerankPreset && hasHeavyDecisionThinking && effectiveDecisionPreset
                    ? `当前同时开启了独立 Rerank，且所选渠道「${effectiveDecisionPreset.name}」的思考强度为「${THINKING_EFFORT_LABELS[effectiveDecisionPreset.thinkingEffort]}」，会拉长发消息前的等待；日常建议关闭独立 Rerank，改用低思考强度的快模型。`
                    : hasActiveRerankPreset
                      ? '当前同时激活了独立 Rerank 渠道，与 Decision 叠加会增加发消息前耗时；日常通常只需开启 Decision。'
                      : effectiveDecisionPreset
                        ? `所选渠道「${effectiveDecisionPreset.name}」思考强度较高（${THINKING_EFFORT_LABELS[effectiveDecisionPreset.thinkingEffort]}），建议改用快模型并将思考强度调至 auto / minimal / low。`
                        : ''}
                </div>
              </div>
            </div>
          )}
        </div>
      </FocusDrawer>
    </div>
  );
}
