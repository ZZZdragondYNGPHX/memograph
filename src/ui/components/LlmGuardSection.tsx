import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Info,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Wifi,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  DEFAULT_LLM_GUARD_BOTTOM_PROMPT,
  DEFAULT_LLM_GUARD_TOP_PROMPT,
  createDefaultLlmPreset,
  type ApiProtocol,
  type LlmApiPreset,
  type LlmGuardConfig,
  type LlmGuardPresetMode,
  type LlmGuardRole,
  type MemoGraphController,
  type MemoGraphSettings,
  type NeutralPaddingSize,
  type PresetTestResult,
} from '../../types';
import {
  LLM_GUARD_PRESETS,
  applyLlmGuardPreset,
  detectLlmGuardPreset,
  previewGuardedLlmRequest,
  resolveEffectiveLlmGuard,
} from '../../core/llmGuard';
import { buildLlmTestFingerprint } from '../presetFingerprint';
import { FocusDrawer } from './FocusDrawer';
import { SubViewFrame } from './SubViewFrame';

interface LlmGuardSectionProps {
  settings: MemoGraphSettings;
  activeExtractPreset: LlmApiPreset | null;
  controller: MemoGraphController;
}

const PRESET_MODE_LABELS: Record<LlmGuardPresetMode, string> = {
  off: '已关闭',
  light: '轻量护航',
  tool_standard: '标准工具',
  tool_strong: '强化工具',
  custom: '自定义',
};

const PRESET_SHORT_TAGS: Record<Exclude<LlmGuardPresetMode, 'custom'>, string> = {
  off: '直出',
  light: '推荐默认',
  tool_standard: 'JSON 工具',
  tool_strong: '强封装',
};

const PROTOCOL_OPTIONS: ReadonlyArray<{ id: ApiProtocol; label: string }> = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'st_profile', label: 'ST Profile' },
];

const NEUTRAL_PADDING_OPTIONS: ReadonlyArray<{ id: NeutralPaddingSize; label: string }> = [
  { id: 'off', label: '关闭' },
  { id: 'short', label: '短（1 段）' },
  { id: 'medium', label: '中（3 段）' },
  { id: 'long', label: '长（6 段）' },
];

const LAYER_LABELS: Record<string, string> = {
  topPrompt: '顶部提示词',
  neutralPadding: '中性垫片',
  sessionSalt: '会话随机盐',
  bottomPrompt: '底部提示词',
  toolOutput: '工具输出载体',
  toolForceCall: '强制 tool_choice',
  toolOuterCover: '外壳掩护',
  demoteSystem: 'System 降级',
  toolInputTransport: '工具搬运输入',
  prefill: 'Prefill 引导',
  wireUnicodeEscape: 'Wire Unicode 转义',
  geminiDisableSafety: 'Gemini 安全阈值关闭',
};

export function LlmGuardSection({
  settings,
  activeExtractPreset,
  controller,
}: LlmGuardSectionProps) {
  const guard = settings.llmGuard;
  const resolved = resolveEffectiveLlmGuard(guard);
  const currentPresetMode = detectLlmGuardPreset(guard);

  // Exclusive SubView for advanced guard fine-tuning + Drawer for payload preview
  const [advancedViewOpen, setAdvancedViewOpen] = useState(false);
  const [previewDrawerOpen, setPreviewDrawerOpen] = useState(false);

  // Local drafts for text inputs/textareas to avoid interrupting IME
  const [topPromptDraft, setTopPromptDraft] = useState(guard.topPrompt.content);
  const [bottomPromptDraft, setBottomPromptDraft] = useState(guard.bottomPrompt.content);
  const [prefillDraft, setPrefillDraft] = useState(guard.prefillText);
  const [toolOutputNameDraft, setToolOutputNameDraft] = useState(guard.toolOutputName);
  const [customPaddingDraft, setCustomPaddingDraft] = useState(guard.customPaddingText);

  useEffect(() => {
    setTopPromptDraft(guard.topPrompt.content);
  }, [guard.topPrompt.content]);

  useEffect(() => {
    setBottomPromptDraft(guard.bottomPrompt.content);
  }, [guard.bottomPrompt.content]);

  useEffect(() => {
    setPrefillDraft(guard.prefillText);
  }, [guard.prefillText]);

  useEffect(() => {
    setToolOutputNameDraft(guard.toolOutputName);
  }, [guard.toolOutputName]);

  useEffect(() => {
    setCustomPaddingDraft(guard.customPaddingText);
  }, [guard.customPaddingText]);

  // Preview & connectivity test state
  const [previewProtocolOverride, setPreviewProtocolOverride] = useState<ApiProtocol | null>(null);
  const [previewFormat, setPreviewFormat] = useState<'json' | 'wire'>('json');
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [testingGuard, setTestingGuard] = useState(false);
  const [guardTestResult, setGuardTestResult] = useState<{
    result: PresetTestResult;
    fingerprint: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const guardTestSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const previewProtocol: ApiProtocol =
    previewProtocolOverride ?? activeExtractPreset?.protocol ?? 'openai';

  const previewGuardConfig = useMemo<LlmGuardConfig>(
    () => ({
      ...guard,
      topPrompt: { ...guard.topPrompt, content: topPromptDraft },
      bottomPrompt: { ...guard.bottomPrompt, content: bottomPromptDraft },
      prefillText: prefillDraft,
      toolOutputName: toolOutputNameDraft.trim() || 'submit_memory_payload',
      customPaddingText: customPaddingDraft,
    }),
    [guard, topPromptDraft, bottomPromptDraft, prefillDraft, toolOutputNameDraft, customPaddingDraft],
  );

  const currentGuardTestFp = useMemo(
    () =>
      activeExtractPreset
        ? buildLlmTestFingerprint(activeExtractPreset, {
            compatibility: settings.compatibility,
            llmGuard: previewGuardConfig,
          })
        : '',
    [activeExtractPreset, settings.compatibility.bypassHostFetchHooks, previewGuardConfig],
  );
  const currentGuardTestFpRef = useRef(currentGuardTestFp);
  currentGuardTestFpRef.current = currentGuardTestFp;

  // Clear stale test result immediately whenever preset or guard config changes
  useEffect(() => {
    guardTestSeqRef.current += 1;
    setTestingGuard(false);
    setGuardTestResult(null);
  }, [currentGuardTestFp]);

  const updateGuard = (updater: (prev: LlmGuardConfig) => LlmGuardConfig) =>
    controller.updateSettings((prev) => ({
      ...prev,
      llmGuard: updater(prev.llmGuard),
    }));

  const topDirty = topPromptDraft !== guard.topPrompt.content;
  const bottomDirty = bottomPromptDraft !== guard.bottomPrompt.content;
  const prefillDirty = prefillDraft !== guard.prefillText;
  const toolNameDirty = toolOutputNameDraft !== guard.toolOutputName;
  const customPaddingDirty = customPaddingDraft !== guard.customPaddingText;

  const commitTopPrompt = () => {
    if (!topDirty) return;
    void updateGuard((prev) => ({
      ...prev,
      topPrompt: { ...prev.topPrompt, content: topPromptDraft },
    }));
  };

  const commitBottomPrompt = () => {
    if (!bottomDirty) return;
    void updateGuard((prev) => ({
      ...prev,
      bottomPrompt: { ...prev.bottomPrompt, content: bottomPromptDraft },
    }));
  };

  const commitPrefill = () => {
    if (!prefillDirty) return;
    void updateGuard((prev) => ({ ...prev, prefillText: prefillDraft }));
  };

  const commitToolOutputName = () => {
    const normalized = toolOutputNameDraft.trim() || 'submit_memory_payload';
    if (normalized !== toolOutputNameDraft) setToolOutputNameDraft(normalized);
    if (normalized === guard.toolOutputName) return;
    void updateGuard((prev) => ({ ...prev, toolOutputName: normalized }));
  };

  const commitCustomPadding = () => {
    if (!customPaddingDirty) return;
    void updateGuard((prev) => ({ ...prev, customPaddingText: customPaddingDraft }));
  };

  const flushAllDrafts = async () => {
    const normalizedToolName = toolOutputNameDraft.trim() || 'submit_memory_payload';
    if (normalizedToolName !== toolOutputNameDraft) setToolOutputNameDraft(normalizedToolName);
    if (
      !topDirty &&
      !bottomDirty &&
      !prefillDirty &&
      normalizedToolName === guard.toolOutputName &&
      !customPaddingDirty
    ) {
      return;
    }
    await updateGuard((prev) => ({
      ...prev,
      topPrompt: { ...prev.topPrompt, content: topPromptDraft },
      bottomPrompt: { ...prev.bottomPrompt, content: bottomPromptDraft },
      prefillText: prefillDraft,
      toolOutputName: normalizedToolName,
      customPaddingText: customPaddingDraft,
    }));
  };

  const handleTestWithGuard = async () => {
    if (!activeExtractPreset) return;
    const requestFp = currentGuardTestFp;
    const seq = ++guardTestSeqRef.current;
    setTestingGuard(true);
    setGuardTestResult(null);
    try {
      await flushAllDrafts();
      if (
        !mountedRef.current ||
        guardTestSeqRef.current !== seq ||
        currentGuardTestFpRef.current !== requestFp
      ) {
        return;
      }
      const res = await controller.testLlmPreset(activeExtractPreset, { useGuard: true });
      if (
        !mountedRef.current ||
        guardTestSeqRef.current !== seq ||
        currentGuardTestFpRef.current !== requestFp
      ) {
        return;
      }
      setGuardTestResult({ result: res, fingerprint: requestFp });
    } catch (err) {
      if (
        !mountedRef.current ||
        guardTestSeqRef.current !== seq ||
        currentGuardTestFpRef.current !== requestFp
      ) {
        return;
      }
      setGuardTestResult({
        result: {
          ok: false,
          latencyMs: 0,
          detail: err instanceof Error ? err.message : String(err),
        },
        fingerprint: requestFp,
      });
    } finally {
      if (
        mountedRef.current &&
        guardTestSeqRef.current === seq &&
        currentGuardTestFpRef.current === requestFp
      ) {
        setTestingGuard(false);
      }
    }
  };

  const previewResult = useMemo(() => {
    if (!previewDrawerOpen) return null;
    const basePreset: LlmApiPreset =
      activeExtractPreset && activeExtractPreset.protocol === previewProtocol
        ? activeExtractPreset
        : {
            ...createDefaultLlmPreset('preview-guard'),
            protocol: previewProtocol,
            model:
              previewProtocol === 'gemini'
                ? 'gemini-2.5-flash'
                : previewProtocol === 'anthropic'
                  ? 'claude-3-5-sonnet-latest'
                  : 'gpt-4o-mini',
          };
    return previewGuardedLlmRequest(basePreset, previewGuardConfig);
  }, [previewDrawerOpen, activeExtractPreset, previewProtocol, previewGuardConfig]);

  const previewText = useMemo(() => {
    if (!previewResult) return '';
    if (previewFormat === 'wire') return previewResult.serializedPayload;
    return JSON.stringify(previewResult.payload, null, 2);
  }, [previewResult, previewFormat]);

  const handleCopyPreview = async () => {
    if (!previewText) return;
    try {
      await navigator.clipboard?.writeText(previewText);
      setCopiedPreview(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedPreview(false);
        copyTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  // Count active advanced tuning options for the top-right badge
  const advancedEnabledCount = useMemo(() => {
    let count = 0;
    if (guard.topPrompt.enabled) count += 1;
    if (guard.bottomPrompt.enabled) count += 1;
    if (guard.prefillEnabled) count += 1;
    if (guard.toolOutputEnabled) count += 1;
    if (guard.toolOutputEnabled && guard.toolForceCall) count += 1;
    if (guard.toolInputTransport) count += 1;
    if (guard.toolOutputEnabled && guard.toolOuterCover && !guard.toolForceCall) count += 1;
    if (guard.geminiDisableSafety) count += 1;
    if (guard.wireUnicodeEscape) count += 1;
    if (guard.demoteSystem) count += 1;
    if (guard.sessionSalt) count += 1;
    if (guard.refusalAutoRetry) count += 1;
    if (guard.neutralPaddingSize !== 'off') count += 1;
    return count;
  }, [guard]);

  const statusBadge = resolved.pausedByExternalGuard
    ? { label: '外部插件避让暂停', cls: 'mg-badge--warning' }
    : !resolved.active
      ? { label: '已关闭', cls: 'mg-badge--muted' }
      : {
          label: PRESET_MODE_LABELS[currentPresetMode],
          cls:
            currentPresetMode === 'tool_strong'
              ? 'mg-badge--event'
              : currentPresetMode === 'tool_standard'
                ? 'mg-badge--success'
                : currentPresetMode === 'custom'
                  ? 'mg-badge--loop'
                  : 'mg-badge--entity',
        };

  const renderRoleSwitch = (
    role: LlmGuardRole,
    onChange: (next: LlmGuardRole) => void,
    labelPrefix: string,
  ) => (
    <div class="mg-guard-role-toggle" role="group" aria-label={`${labelPrefix}角色`}>
      {(['system', 'user'] as const).map((item) => (
        <button
          key={item}
          type="button"
          class={`mg-guard-role-btn mg-mono ${role === item ? 'mg-guard-role-btn--active' : ''}`}
          aria-pressed={role === item}
          onClick={() => {
            if (role !== item) onChange(item);
          }}
        >
          {item}
        </button>
      ))}
    </div>
  );

  const previewDrawerNode = (
    <FocusDrawer
      open={previewDrawerOpen}
      title="发包结构本地预览"
      subtitle="按当前防护模板与高级调优参数模拟构造请求载荷，不消耗任何 API 额度。"
      headerBadge={<span class={`mg-badge ${statusBadge.cls}`}>{statusBadge.label}</span>}
      width="lg"
      onClose={() => setPreviewDrawerOpen(false)}
      footer={
        <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            disabled={!activeExtractPreset || testingGuard}
            onClick={handleTestWithGuard}
          >
            {testingGuard ? <Loader2 size={13} class="mg-spin" /> : <Wifi size={13} />}
            {testingGuard ? '测试中…' : '用当前策略实测'}
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm mg-btn--primary"
            disabled={!previewText}
            onClick={handleCopyPreview}
          >
            {copiedPreview ? <Check size={13} /> : <Copy size={13} />}
            {copiedPreview ? '已复制载荷' : '复制预览'}
          </button>
        </div>
      }
    >
      {previewResult && (
        <div class="mg-col" style={{ gap: '12px' }}>
          <div class="mg-guard-preview-toolbar">
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <span class="mg-hint" style={{ fontWeight: 600 }}>
                预览协议
              </span>
              <div class="mg-guard-role-toggle" role="group" aria-label="预览协议选择">
                {PROTOCOL_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class={`mg-guard-role-btn ${
                      previewProtocol === item.id ? 'mg-guard-role-btn--active' : ''
                    }`}
                    aria-pressed={previewProtocol === item.id}
                    onClick={() => setPreviewProtocolOverride(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div class="mg-guard-role-toggle" role="group" aria-label="预览格式">
              <button
                type="button"
                class={`mg-guard-role-btn ${
                  previewFormat === 'json' ? 'mg-guard-role-btn--active' : ''
                }`}
                onClick={() => setPreviewFormat('json')}
              >
                格式化 JSON
              </button>
              <button
                type="button"
                class={`mg-guard-role-btn ${
                  previewFormat === 'wire' ? 'mg-guard-role-btn--active' : ''
                }`}
                onClick={() => setPreviewFormat('wire')}
              >
                Wire 原文{previewResult.metadata.wireUnicodeEscape ? ' (\\uXXXX)' : ''}
              </button>
            </div>
          </div>

          <div class="mg-guard-preview-layers">
            <span class="mg-hint">生效层：</span>
            {previewResult.layers.length > 0 ? (
              previewResult.layers.map((layer) => (
                <span key={layer} class="mg-badge mg-badge--entity">
                  {LAYER_LABELS[layer] ?? layer}
                </span>
              ))
            ) : (
              <span class="mg-badge mg-badge--muted">
                {previewResult.pausedByExternalGuard
                  ? '外部插件避让暂停（直出原始消息）'
                  : '无封装层（直出原始消息）'}
              </span>
            )}
          </div>

          <pre class="mg-guard-preview-pre" style={{ maxHeight: 'none' }}>
            {previewText}
          </pre>
        </div>
      )}
    </FocusDrawer>
  );

  // ============================================================
  // Exclusive SubView: Advanced Guard & Gemini Special Tuning
  // ============================================================
  if (advancedViewOpen) {
    return (
      <>
        <SubViewFrame
          parentLabel="防护与兼容"
          title="高级调优"
          subtitle="集中配置顶/底自定义提示词、Prefill、工具通道封装、系统降级、垫片、防拒答重试与 Gemini 专项兼容。"
          badge={<span class={`mg-badge ${statusBadge.cls}`}>{statusBadge.label}</span>}
          actions={
            <div class="mg-row" style={{ gap: '6px' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setPreviewDrawerOpen(true)}
              >
                <FileCode2 size={13} />
                预览发包
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--primary"
                disabled={!activeExtractPreset || testingGuard}
                onClick={handleTestWithGuard}
              >
                {testingGuard ? <Loader2 size={13} class="mg-spin" /> : <Wifi size={13} />}
                {testingGuard ? '测试中…' : '实测策略'}
              </button>
            </div>
          }
          onBack={() => {
            void flushAllDrafts();
            setAdvancedViewOpen(false);
          }}
        >
          <div class="mg-col" style={{ gap: '16px' }}>
            {!resolved.active && (
              <div class="mg-alert mg-alert--info" style={{ padding: '8px 12px', fontSize: '12px' }}>
                <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>当前防护未生效，以下修改仍会保存，回到主面选择防护模板后即生效。</span>
              </div>
            )}

            {guardTestResult && guardTestResult.fingerprint === currentGuardTestFp && (
              <div
                class={`mg-alert ${
                  guardTestResult.result.ok ? 'mg-alert--success' : 'mg-alert--danger'
                }`}
              >
                {guardTestResult.result.ok ? (
                  <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                ) : (
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                )}
                <div>
                  <strong>
                    {guardTestResult.result.ok ? '防护策略连通测试通过' : '防护策略连通测试失败'} ·{' '}
                    <span class="mg-mono">{guardTestResult.result.latencyMs}ms</span>
                  </strong>
                  <div>{guardTestResult.result.detail}</div>
                </div>
              </div>
            )}

            {/* Section 1: Top / Bottom Custom Prompts & Prefill */}
            <div class="mg-card mg-section-card">
              <div class="mg-row" style={{ gap: '7px', marginBottom: '12px' }}>
                <MessageSquareText size={15} style={{ color: 'var(--mg-entity)' }} />
                <h3 class="mg-section-heading" style={{ margin: 0 }}>
                  顶 / 底自定义提示词与 Prefill
                </h3>
              </div>

              <div class="mg-col" style={{ gap: '14px' }}>
                {/* 顶部提示词 */}
                <div class="mg-guard-prompt-block">
                  <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                    <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                      <span class="mg-label">顶部提示词（前置声明）</span>
                      {renderRoleSwitch(
                        guard.topPrompt.role,
                        (role) =>
                          void updateGuard((prev) => ({
                            ...prev,
                            topPrompt: { ...prev.topPrompt, role },
                          })),
                        '顶部提示词',
                      )}
                    </div>
                    <div class="mg-row" style={{ gap: '8px' }}>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => {
                          setTopPromptDraft(DEFAULT_LLM_GUARD_TOP_PROMPT);
                          void updateGuard((prev) => ({
                            ...prev,
                            topPrompt: {
                              ...prev.topPrompt,
                              content: DEFAULT_LLM_GUARD_TOP_PROMPT,
                            },
                          }));
                        }}
                      >
                        <RotateCcw size={12} />
                        恢复默认
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-label="启用顶部提示词"
                        aria-checked={guard.topPrompt.enabled}
                        class={`mg-switch ${guard.topPrompt.enabled ? 'mg-switch--on' : ''}`}
                        onClick={() =>
                          void updateGuard((prev) => ({
                            ...prev,
                            topPrompt: {
                              ...prev.topPrompt,
                              enabled: !prev.topPrompt.enabled,
                            },
                          }))
                        }
                      >
                        <span class="mg-switch-thumb" />
                      </button>
                    </div>
                  </div>
                  <textarea
                    class="mg-textarea"
                    rows={3}
                    placeholder="输入前置安全声明与任务定位提示词…"
                    value={topPromptDraft}
                    onInput={(e) => setTopPromptDraft((e.target as HTMLTextAreaElement).value)}
                    onBlur={commitTopPrompt}
                  />
                  <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <span class="mg-hint">失焦自动保存。</span>
                    <button
                      type="button"
                      class={`mg-btn mg-btn--xs ${topDirty ? 'mg-btn--primary' : ''}`}
                      disabled={!topDirty}
                      onClick={commitTopPrompt}
                    >
                      <Check size={12} />
                      {topDirty ? '应用更改' : '已同步'}
                    </button>
                  </div>
                </div>

                {/* 底部提示词 */}
                <div class="mg-guard-prompt-block">
                  <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                    <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                      <span class="mg-label">底部提示词（末尾约束）</span>
                      {renderRoleSwitch(
                        guard.bottomPrompt.role,
                        (role) =>
                          void updateGuard((prev) => ({
                            ...prev,
                            bottomPrompt: { ...prev.bottomPrompt, role },
                          })),
                        '底部提示词',
                      )}
                    </div>
                    <div class="mg-row" style={{ gap: '8px' }}>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => {
                          setBottomPromptDraft(DEFAULT_LLM_GUARD_BOTTOM_PROMPT);
                          void updateGuard((prev) => ({
                            ...prev,
                            bottomPrompt: {
                              ...prev.bottomPrompt,
                              content: DEFAULT_LLM_GUARD_BOTTOM_PROMPT,
                            },
                          }));
                        }}
                      >
                        <RotateCcw size={12} />
                        恢复默认
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-label="启用底部提示词"
                        aria-checked={guard.bottomPrompt.enabled}
                        class={`mg-switch ${guard.bottomPrompt.enabled ? 'mg-switch--on' : ''}`}
                        onClick={() =>
                          void updateGuard((prev) => ({
                            ...prev,
                            bottomPrompt: {
                              ...prev.bottomPrompt,
                              enabled: !prev.bottomPrompt.enabled,
                            },
                          }))
                        }
                      >
                        <span class="mg-switch-thumb" />
                      </button>
                    </div>
                  </div>
                  <textarea
                    class="mg-textarea"
                    rows={3}
                    placeholder="输入末尾 JSON 格式与逐字引文约束提示词…"
                    value={bottomPromptDraft}
                    onInput={(e) => setBottomPromptDraft((e.target as HTMLTextAreaElement).value)}
                    onBlur={commitBottomPrompt}
                  />
                  <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <span class="mg-hint">失焦自动保存。</span>
                    <button
                      type="button"
                      class={`mg-btn mg-btn--xs ${bottomDirty ? 'mg-btn--primary' : ''}`}
                      disabled={!bottomDirty}
                      onClick={commitBottomPrompt}
                    >
                      <Check size={12} />
                      {bottomDirty ? '应用更改' : '已同步'}
                    </button>
                  </div>
                </div>

                {/* 末尾 Prefill 引导 */}
                <div class="mg-guard-prompt-block">
                  <div class="mg-row-between" style={{ gap: '10px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span class="mg-label">末尾 Assistant Prefill 引导</span>
                        {guard.toolOutputEnabled && (
                          <span class="mg-badge mg-badge--warning">启用工具输出时自动互斥跳过</span>
                        )}
                      </div>
                      <div class="mg-hint">
                        在末尾追加 assistant 前缀（如 <code class="mg-mono">{'{'}</code>）引导输出 JSON，回包后自动补齐。
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="启用末尾 Prefill 引导"
                      aria-checked={guard.prefillEnabled}
                      class={`mg-switch ${guard.prefillEnabled ? 'mg-switch--on' : ''}`}
                      onClick={() =>
                        void updateGuard((prev) => ({
                          ...prev,
                          prefillEnabled: !prev.prefillEnabled,
                        }))
                      }
                    >
                      <span class="mg-switch-thumb" />
                    </button>
                  </div>
                  <div class="mg-row" style={{ gap: '8px' }}>
                    <input
                      type="text"
                      class="mg-input mg-mono"
                      style={{ flex: 1, minWidth: 0 }}
                      placeholder="{"
                      value={prefillDraft}
                      onInput={(e) => setPrefillDraft((e.target as HTMLInputElement).value)}
                      onBlur={commitPrefill}
                    />
                    <button
                      type="button"
                      class={`mg-btn mg-btn--sm ${prefillDirty ? 'mg-btn--primary' : ''}`}
                      disabled={!prefillDirty}
                      onClick={commitPrefill}
                    >
                      {prefillDirty ? '应用' : '已同步'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Section 2: Tool Channel Wrapping, System Demotion, Padding & Refusal Retry */}
            <div class="mg-card mg-section-card">
              <div class="mg-row" style={{ gap: '7px', marginBottom: '12px' }}>
                <SlidersHorizontal size={15} style={{ color: 'var(--mg-event)' }} />
                <h3 class="mg-section-heading" style={{ margin: 0 }}>
                  工具通道封装、系统降级与防拒答重试
                </h3>
              </div>

              <div class="mg-form-grid">
                {/* 1. 输出载体工具 + 工具名 */}
                <div
                  class="mg-guard-toggle-item mg-form-span-2"
                  style={{ flexDirection: 'column', gap: '10px' }}
                >
                  <div class="mg-row-between" style={{ width: '100%' }}>
                    <div style={{ minWidth: 0 }}>
                      <div class="mg-label">输出载体工具（Function Calling 交付 JSON）</div>
                      <div class="mg-hint">
                        通过工具调用参数 <code class="mg-mono">payload</code> 返回 JSON，降低纯文本输出被拒答的概率。
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={guard.toolOutputEnabled}
                      class={`mg-switch ${guard.toolOutputEnabled ? 'mg-switch--on' : ''}`}
                      onClick={() =>
                        void updateGuard((prev) => ({
                          ...prev,
                          toolOutputEnabled: !prev.toolOutputEnabled,
                        }))
                      }
                    >
                      <span class="mg-switch-thumb" />
                    </button>
                  </div>

                  <div class="mg-row" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
                    <span class="mg-hint" style={{ whiteSpace: 'nowrap' }}>
                      工具名称
                    </span>
                    <input
                      type="text"
                      class="mg-input mg-mono"
                      style={{ flex: 1, minWidth: '160px' }}
                      placeholder="submit_memory_payload"
                      value={toolOutputNameDraft}
                      onInput={(e) => setToolOutputNameDraft((e.target as HTMLInputElement).value)}
                      onBlur={commitToolOutputName}
                    />
                    <button
                      type="button"
                      class={`mg-btn mg-btn--sm ${toolNameDirty ? 'mg-btn--primary' : ''}`}
                      disabled={!toolNameDirty}
                      onClick={commitToolOutputName}
                    >
                      {toolNameDirty ? '应用' : '已同步'}
                    </button>
                  </div>
                </div>

                {/* 2. 强制指名 tool_choice */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">强制指名 tool_choice</div>
                    <div class="mg-hint">强制模型调用输出工具，避免退回纯文本拒答。</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.toolForceCall}
                    class={`mg-switch ${guard.toolForceCall ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        toolForceCall: !prev.toolForceCall,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 3. 输入搬运工具 */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">输入搬运工具（fetch_task_payload）</div>
                    <div class="mg-hint">
                      将楼层原文放进只读工具结果中传递，降低正文敏感词触发风控的概率。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.toolInputTransport}
                    class={`mg-switch ${guard.toolInputTransport ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        toolInputTransport: !prev.toolInputTransport,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 4. 外壳掩护 */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                      <span class="mg-label">外壳掩护（先短文后工具）</span>
                      {guard.toolForceCall && (
                        <span class="mg-badge mg-badge--warning">与强制调用互斥</span>
                      )}
                    </div>
                    <div class="mg-hint">
                      让模型先输出简短中性文本再调用工具；开启「强制指名 tool_choice」时自动跳过。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.toolOuterCover}
                    class={`mg-switch ${guard.toolOuterCover ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        toolOuterCover: !prev.toolOuterCover,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 5. Wire 层 \uXXXX 无损转义 */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">Wire 层 \uXXXX 无损转义</div>
                    <div class="mg-hint">
                      将非 ASCII 字符转为 JSON Unicode 编码，用于绕过明文关键词拦截。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.wireUnicodeEscape}
                    class={`mg-switch ${guard.wireUnicodeEscape ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        wireUnicodeEscape: !prev.wireUnicodeEscape,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 6. System 降级为 user */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">System 降级为 user</div>
                    <div class="mg-hint">
                      将 system 消息改为 user 角色发送，适用于限制 system 段的反代渠道。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.demoteSystem}
                    class={`mg-switch ${guard.demoteSystem ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        demoteSystem: !prev.demoteSystem,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 7. 会话随机盐 */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">会话随机盐（Session-ID）</div>
                    <div class="mg-hint">每次请求附带随机 UUID，避免触发上游缓存或风控指纹。</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.sessionSalt}
                    class={`mg-switch ${guard.sessionSalt ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        sessionSalt: !prev.sessionSalt,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 8. 拒答检测与自动升级重试 */}
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">拒答检测与自动升级重试</div>
                    <div class="mg-hint">
                      遇到空回复、安全截断或拒答时，自动提高防护档位重试一次。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.refusalAutoRetry}
                    class={`mg-switch ${guard.refusalAutoRetry ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        refusalAutoRetry: !prev.refusalAutoRetry,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                {/* 9. 中性垫片长度档位 + 自定义垫片文本 */}
                <div
                  class="mg-guard-toggle-item mg-form-span-2"
                  style={{ flexDirection: 'column', gap: '10px' }}
                >
                  <div class="mg-row-between" style={{ width: '100%', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div class="mg-label">中性垫片长度档位</div>
                      <div class="mg-hint">
                        前置无害文本稀释敏感片段密度，模型会自动忽略垫片内容。
                      </div>
                    </div>
                    <div class="mg-guard-role-toggle" role="group" aria-label="中性垫片长度档位">
                      {NEUTRAL_PADDING_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          class={`mg-guard-role-btn ${
                            guard.neutralPaddingSize === opt.id ? 'mg-guard-role-btn--active' : ''
                          }`}
                          aria-pressed={guard.neutralPaddingSize === opt.id}
                          onClick={() =>
                            void updateGuard((prev) => ({
                              ...prev,
                              neutralPaddingSize: opt.id,
                            }))
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {guard.neutralPaddingSize !== 'off' && (
                    <div class="mg-col" style={{ width: '100%', gap: '6px' }}>
                      <textarea
                        class="mg-textarea"
                        rows={2}
                        placeholder="可选：追加自定义中性垫片文本（留空则仅使用内置排版段落）…"
                        value={customPaddingDraft}
                        onInput={(e) =>
                          setCustomPaddingDraft((e.target as HTMLTextAreaElement).value)
                        }
                        onBlur={commitCustomPadding}
                      />
                      <div class="mg-row-between" style={{ gap: '8px' }}>
                        <span class="mg-hint">附加在内置中性垫片末尾，失焦自动保存。</span>
                        <button
                          type="button"
                          class={`mg-btn mg-btn--xs ${customPaddingDirty ? 'mg-btn--primary' : ''}`}
                          disabled={!customPaddingDirty}
                          onClick={commitCustomPadding}
                        >
                          <Check size={12} />
                          {customPaddingDirty ? '应用更改' : '已同步'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div
                class="mg-alert mg-alert--info"
                style={{ padding: '7px 10px', fontSize: '12px', marginTop: '12px' }}
              >
                <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  <code class="mg-mono">st_profile</code> 仅生效消息层防护（提示词、垫片、随机盐、System 降级、Prefill），不支持工具封装与 Wire 转义。
                </span>
              </div>
            </div>

            {/* Section 3: Gemini Special Compatibility */}
            <div class="mg-card mg-section-card">
              <div class="mg-row-between" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                <div class="mg-row" style={{ gap: '7px' }}>
                  <Shield size={15} style={{ color: 'var(--mg-loop)' }} />
                  <h3 class="mg-section-heading" style={{ margin: 0 }}>
                    Gemini 插件专项兼容
                  </h3>
                </div>
                <span class={`mg-badge ${resolved.detected.any ? 'mg-badge--success' : ''}`}>
                  {resolved.detected.any
                    ? `已检测到 ${resolved.detected.names.join(' / ')}`
                    : '未检测到双马尾 / 卢克之光'}
                </span>
              </div>

              <div class="mg-col" style={{ gap: '12px' }}>
                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">Gemini 原生安全阈值关闭</div>
                    <div class="mg-hint">
                      仅对 Gemini 协议生效，将 5 类安全阈值设为 <code class="mg-mono">BLOCK_NONE</code>。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.geminiDisableSafety}
                    class={`mg-switch ${guard.geminiDisableSafety ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        geminiDisableSafety: !prev.geminiDisableSafety,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                <div class="mg-guard-toggle-item">
                  <div style={{ minWidth: 0 }}>
                    <div class="mg-label">检测到外部 Gemini 插件时自动避让内置防护</div>
                    <div class="mg-hint">
                      与卢克之光、双马尾共用时避免双重封装；如需由 ChronoWeave 接管防护请关闭此项。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={guard.autoDisableOnExternalGuard}
                    class={`mg-switch ${guard.autoDisableOnExternalGuard ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateGuard((prev) => ({
                        ...prev,
                        autoDisableOnExternalGuard: !prev.autoDisableOnExternalGuard,
                      }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </SubViewFrame>

        {previewDrawerNode}
      </>
    );
  }

  // ============================================================
  // Overview Main View: Guard Template + Basic Compatibility
  // ============================================================
  return (
    <div class="mg-page mg-page--narrow">
      {/* Card 1: Request Guard Templates */}
      <div class="mg-card mg-guard-card">
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 class="mg-section-heading mg-row" style={{ gap: '7px', marginBottom: '2px' }}>
              <Shield size={17} />
              <span>请求防护模板</span>
              <span class={`mg-badge ${statusBadge.cls}`}>{statusBadge.label}</span>
            </h2>
            <p class="mg-hint" style={{ margin: 0 }}>
              统一封装所有副模型请求，降低误拒答与格式错乱风险。
            </p>
          </div>

          <button
            type="button"
            class="mg-btn mg-btn--sm"
            onClick={() => setAdvancedViewOpen(true)}
          >
            <SlidersHorizontal size={13} />
            <span>高级调优</span>
            <span class="mg-badge mg-badge--entity mg-mono" style={{ padding: '0 6px', fontSize: '10.5px' }}>
              {advancedEnabledCount}
            </span>
          </button>
        </div>

        {/* External Plugin Avoidance Panel */}
        {resolved.detected.any && (
          <div class="mg-guard-ext-panel">
            <div class="mg-row-between" style={{ gap: '12px' }}>
              <div style={{ minWidth: 0 }}>
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  <span class="mg-label">检测到外部插件时自动关闭内置防护</span>
                  <span class="mg-badge mg-badge--success">
                    已检测：{resolved.detected.names.join(' / ')}
                  </span>
                </div>
                <div class="mg-hint">
                  检测到同类外部插件时默认暂停内置防护；想由 ChronoWeave 接管时可关闭，或直接选下方模板。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={guard.autoDisableOnExternalGuard}
                class={`mg-switch ${guard.autoDisableOnExternalGuard ? 'mg-switch--on' : ''}`}
                onClick={() =>
                  void updateGuard((prev) => ({
                    ...prev,
                    autoDisableOnExternalGuard: !prev.autoDisableOnExternalGuard,
                  }))
                }
              >
                <span class="mg-switch-thumb" />
              </button>
            </div>

            {settings.compatibility.bypassHostFetchHooks && resolved.pausedByExternalGuard ? (
              <div class="mg-alert mg-alert--warning" style={{ padding: '8px 11px', fontSize: '12px' }}>
                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  下方「免误劫持直连」已开启且内置防护已避让，请求将不经任何防护；可关闭直连，或选下方模板接管。
                </span>
              </div>
            ) : !settings.compatibility.bypassHostFetchHooks && resolved.pausedByExternalGuard ? (
              <div class="mg-alert mg-alert--info" style={{ padding: '8px 11px', fontSize: '12px' }}>
                <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  内置防护已避让，当前副模型请求交由 {resolved.detected.names.join(' / ')} 处理。
                </span>
              </div>
            ) : !settings.compatibility.bypassHostFetchHooks && resolved.active ? (
              <div class="mg-alert mg-alert--info" style={{ padding: '8px 11px', fontSize: '12px' }}>
                <Info size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  内置防护已开启且未开启直连，请求可能被外部插件二次改写；如格式异常请开启下方直连。
                </span>
              </div>
            ) : null}
          </div>
        )}

        {/* 4 Guard Template Cards */}
        <div class="mg-guard-preset-grid" role="group" aria-label="请求防护模板选择">
          {LLM_GUARD_PRESETS.map((preset) => {
            const isSelected = !resolved.pausedByExternalGuard && currentPresetMode === preset.id;
            const isPausedChoice =
              resolved.pausedByExternalGuard &&
              currentPresetMode === preset.id &&
              preset.id !== 'off';
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isSelected}
                class={`mg-guard-preset-card ${
                  isSelected ? 'mg-guard-preset-card--active' : ''
                }`}
                onClick={() =>
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    llmGuard: applyLlmGuardPreset(prev.llmGuard, preset.id),
                  }))
                }
              >
                <div class="mg-guard-preset-head">
                  <span class="mg-guard-preset-title">{preset.label}</span>
                  <span
                    class={`mg-badge ${
                      isSelected
                        ? 'mg-badge--success'
                        : isPausedChoice
                          ? 'mg-badge--warning'
                          : 'mg-mode-card-tag'
                    }`}
                  >
                    {isPausedChoice ? '已避让' : PRESET_SHORT_TAGS[preset.id]}
                  </span>
                </div>
                <div class="mg-guard-preset-desc">{preset.summary}</div>
              </button>
            );
          })}
        </div>

        <p class="mg-hint" style={{ margin: '-2px 0 0' }}>
          切换模板会保留自定义提示词、Prefill、工具名和垫片文本；细粒度开关请点右上角「高级调优」。
        </p>

        {/* Quick Actions: Preview in Drawer + Connectivity Test */}
        <div class="mg-guard-action-bar">
          <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={() => setPreviewDrawerOpen(true)}
            >
              <FileCode2 size={14} />
              预览发包结构
            </button>

            <button
              type="button"
              class="mg-btn mg-btn--sm"
              disabled={!activeExtractPreset || testingGuard}
              title={
                activeExtractPreset
                  ? `使用当前激活渠道「${activeExtractPreset.name}」按当前防护策略发包测试`
                  : '请先在「模型与渠道」激活一个副模型渠道'
              }
              onClick={handleTestWithGuard}
            >
              {testingGuard ? <Loader2 size={14} class="mg-spin" /> : <Wifi size={14} />}
              {testingGuard ? '测试中…' : '用当前防护策略测试'}
            </button>
          </div>

          <span class="mg-hint">
            {activeExtractPreset
              ? `当前测试渠道：${activeExtractPreset.name}（${activeExtractPreset.protocol}）`
              : '尚未激活副模型渠道，请在「模型与渠道」激活后测试'}
          </span>
        </div>

        {guardTestResult && guardTestResult.fingerprint === currentGuardTestFp && (
          <div
            class={`mg-alert ${
              guardTestResult.result.ok ? 'mg-alert--success' : 'mg-alert--danger'
            }`}
          >
            {guardTestResult.result.ok ? (
              <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
            ) : (
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
            )}
            <div>
              <strong>
                {guardTestResult.result.ok ? '防护策略连通测试通过' : '防护策略连通测试失败'} ·{' '}
                <span class="mg-mono">{guardTestResult.result.latencyMs}ms</span>
              </strong>
              <div>{guardTestResult.result.detail}</div>
            </div>
          </div>
        )}
      </div>

      {/* Card 2: Basic Compatibility Settings */}
      <div class="mg-card mg-section-card">
        <h2 class="mg-section-heading" style={{ marginBottom: '2px' }}>
          基础兼容性设置
        </h2>
        <p class="mg-hint" style={{ margin: '0 0 14px' }}>
          与其他扩展共存时的基础网络、文本与围栏兼容选项，不影响原聊天记录。
        </p>

        <div class="mg-form-grid">
          <div class="mg-col mg-form-span-2" style={{ gap: '8px' }}>
            <div class="mg-row-between">
              <div>
                <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                  <div class="mg-label">副 API / Embedding 免误劫持直连</div>
                  <span class={`mg-badge ${resolved.detected.any ? 'mg-badge--success' : ''}`}>
                    {resolved.detected.any
                      ? `已检测到 ${resolved.detected.names.join(' / ')}`
                      : '未检测到双马尾 / 卢克之光'}
                  </span>
                </div>
                <div class="mg-hint">
                  绕过双马尾/卢克之光的 fetch 拦截，防止抽取 JSON 被误改；想让双马尾代理副模型时关闭。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.compatibility.bypassHostFetchHooks}
                class={`mg-switch ${
                  settings.compatibility.bypassHostFetchHooks ? 'mg-switch--on' : ''
                }`}
                onClick={() =>
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    compatibility: {
                      ...prev.compatibility,
                      bypassHostFetchHooks: !prev.compatibility.bypassHostFetchHooks,
                    },
                  }))
                }
              >
                <span class="mg-switch-thumb" />
              </button>
            </div>

            <div
              class={`mg-alert ${
                settings.compatibility.bypassHostFetchHooks
                  ? resolved.detected.any
                    ? 'mg-alert--warning'
                    : 'mg-alert--info'
                  : resolved.detected.any
                    ? 'mg-alert--success'
                    : 'mg-alert--info'
              }`}
              style={{ padding: '8px 11px', fontSize: '12px' }}
            >
              {settings.compatibility.bypassHostFetchHooks ? (
                <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              ) : (
                <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              )}
              <span>
                {settings.compatibility.bypassHostFetchHooks
                  ? '已绕过双马尾/卢克之光拦截；若需由双马尾处理副模型请求，请关闭此项。'
                  : '当前经宿主 fetch 发送，副模型请求会经过双马尾/卢克之光处理。'}
              </span>
            </div>
          </div>

          <div class="mg-row-between mg-form-span-2">
            <div>
              <div class="mg-label">清洗零宽与盲文排版符</div>
              <div class="mg-hint">
                仅在清洗副本中移除零宽字符与盲文空格，防止指纹失配或实体重复。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.compatibility.stripInvisibleChars}
              class={`mg-switch ${
                settings.compatibility.stripInvisibleChars ? 'mg-switch--on' : ''
              }`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  compatibility: {
                    ...prev.compatibility,
                    stripInvisibleChars: !prev.compatibility.stripInvisibleChars,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          <div class="mg-field mg-form-span-2">
            <label class="mg-label">
              <span>自动抽取沉降延迟 (ms)</span>
              <span class="mg-mono" style={{ fontWeight: 700 }}>
                {settings.compatibility.settleDelayMs} ms
              </span>
            </label>
            <div class="mg-row">
              <input
                type="range"
                class="mg-range"
                min={0}
                max={3000}
                step={50}
                value={settings.compatibility.settleDelayMs}
                onInput={(e) => {
                  const raw = Number((e.target as HTMLInputElement).value);
                  const clamped = Number.isFinite(raw)
                    ? Math.min(3000, Math.max(0, Math.round(raw)))
                    : 350;
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    compatibility: {
                      ...prev.compatibility,
                      settleDelayMs: clamped,
                    },
                  }));
                }}
              />
              <input
                type="number"
                class="mg-input mg-mono"
                style={{ width: '92px' }}
                min={0}
                max={3000}
                step={50}
                value={settings.compatibility.settleDelayMs}
                onInput={(e) => {
                  const str = (e.target as HTMLInputElement).value.trim();
                  if (str === '') return;
                  const raw = Number(str);
                  if (!Number.isFinite(raw)) return;
                  const clamped = Math.min(3000, Math.max(0, Math.round(raw)));
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    compatibility: {
                      ...prev.compatibility,
                      settleDelayMs: clamped,
                    },
                  }));
                }}
              />
            </div>
            <div class="mg-hint">
              自动抽取前等待第三方脚本完成文本处理，默认 <code class="mg-mono">350ms</code>。
            </div>
          </div>

          <div class="mg-row-between mg-form-span-2">
            <div>
              <div class="mg-label">Wire 结构护栏包裹</div>
              <div class="mg-hint">
                用围栏代码块包裹注入的记忆与推演文本；默认关闭，仅在第三方转码破坏格式时开启。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.compatibility.fenceWireForGuards}
              class={`mg-switch ${
                settings.compatibility.fenceWireForGuards ? 'mg-switch--on' : ''
              }`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  compatibility: {
                    ...prev.compatibility,
                    fenceWireForGuards: !prev.compatibility.fenceWireForGuards,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>
        </div>
      </div>

      {previewDrawerNode}
    </div>
  );
}
