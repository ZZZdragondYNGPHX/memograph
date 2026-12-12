import {
  AlertTriangle,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Eye,
  FileCode2,
  KeyRound,
  Loader2,
  Orbit,
  Radar,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  isCovenantStageEnabledForChat,
  isSimulationEnabledForChat,
  type EpistemicGuardMode,
  type MemoGraphController,
  type MemoGraphRuntimeState,
  type SimulationModulesConfig,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import { SubViewFrame } from '../../components/SubViewFrame';
import {
  EPISTEMIC_GUARD_MODE_OPTIONS,
  SIM_INJECT_STYLE_OPTIONS,
  SIM_MODULE_ITEMS,
  SIM_SENSITIVITY_OPTIONS,
} from '../../components/labels';

type PolicySubView = 'covenant' | 'world';

interface SimulationPolicyViewProps {
  state: MemoGraphRuntimeState;
  controller: MemoGraphController;
  onGoModels: () => void;
}

const GUARD_MODES: readonly EpistemicGuardMode[] = ['off', 'advisory', 'strict'];

const COVENANT_MODULE_TOGGLES = [
  {
    key: 'stageBriefingEnabled',
    label: '本轮认知舞台简报注入',
    desc: '向正文主模型注入在场角色认知边界、到期伏笔与活跃默契契机（chronoweave_stage）。',
  },
  {
    key: 'proactiveInitiation',
    label: '允许角色无关键词主动发起默契',
    desc: '在场景语境契合且过冷却时，引导角色自然动用私人暗号并将回应权留给玩家。',
  },
  {
    key: 'autoExtractCovenants',
    label: '抽取记忆时顺带捕获私人默契',
    desc: '复用现有楼层抽取结果自动识别暗号、仪式与互动结果，零额外模型请求。',
  },
  {
    key: 'continuityAuditEnabled',
    label: '抽取后自动运行防吃书与穿帮哨兵',
    desc: '本地毫秒级检测认知越权穿帮、既成事实冲突、默契违约与时间线异常。',
  },
] as const;

export function SimulationPolicyView({
  state,
  controller,
  onGoModels,
}: SimulationPolicyViewProps) {
  const simSettings = state.settings.simulation;
  const covSettings = state.settings.covenant;
  const chatId = state.chatId;
  const chatSimEnabled = isSimulationEnabledForChat(simSettings, chatId);
  const chatCovEnabled = isCovenantStageEnabledForChat(covSettings, chatId);
  const snapshot =
    state.lastSimulationInjection && state.lastSimulationInjection.chatId === chatId
      ? state.lastSimulationInjection
      : null;

  const [activeSubView, setActiveSubView] = useState<PolicySubView | null>(null);
  const [previewDrawerOpen, setPreviewDrawerOpen] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [copied, setCopied] = useState(false);

  const previewSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    previewSeqRef.current += 1;
    setPreviewDrawerOpen(false);
    setPreviewing(false);
    setCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [chatId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeExtractPreset = useMemo(
    () =>
      state.settings.llmPresets.find((p) => p.id === state.settings.activeExtractPresetId) ?? null,
    [state.settings.llmPresets, state.settings.activeExtractPresetId],
  );

  const sensitivityOpt = useMemo(
    () =>
      SIM_SENSITIVITY_OPTIONS.find((opt) => opt.id === simSettings.sensitivity) ??
      SIM_SENSITIVITY_OPTIONS[1],
    [simSettings.sensitivity],
  );

  const injectStyleOpt = useMemo(
    () =>
      SIM_INJECT_STYLE_OPTIONS.find((opt) => opt.id === simSettings.injectStyle) ??
      SIM_INJECT_STYLE_OPTIONS[1],
    [simSettings.injectStyle],
  );

  const enabledSimModules = useMemo(
    () => Object.values(simSettings.modules).filter(Boolean).length,
    [simSettings.modules],
  );

  const updateSim = (
    updater: (
      prev: MemoGraphRuntimeState['settings']['simulation'],
    ) => MemoGraphRuntimeState['settings']['simulation'],
  ) =>
    controller.updateSettings((prev) => ({
      ...prev,
      simulation: updater(prev.simulation),
    }));

  const updateCovenant = (
    updater: (
      prev: MemoGraphRuntimeState['settings']['covenant'],
    ) => MemoGraphRuntimeState['settings']['covenant'],
  ) =>
    controller.updateSettings((prev) => ({
      ...prev,
      covenant: updater(prev.covenant),
    }));

  const toggleCovenantForCurrentChat = (enabled: boolean) => {
    if (!chatId) return;
    void updateCovenant((prev) => ({
      ...prev,
      disabledChatIds: enabled
        ? prev.disabledChatIds.filter((id) => id !== chatId)
        : [...new Set([...prev.disabledChatIds, chatId])],
    }));
  };

  const handleToggleModule = (key: keyof SimulationModulesConfig) => {
    void updateSim((prev) => ({
      ...prev,
      modules: { ...prev.modules, [key]: !prev.modules[key] },
    }));
  };

  const handleRunPreview = async () => {
    if (!chatId) return;
    const seq = ++previewSeqRef.current;
    setPreviewing(true);
    try {
      await controller.runSimulationInjectionPreview();
    } finally {
      if (previewSeqRef.current === seq) {
        setPreviewing(false);
      }
    }
  };

  const handleOpenPreviewDrawer = () => {
    setPreviewDrawerOpen(true);
    if (chatId && !snapshot && !previewing) {
      void handleRunPreview();
    }
  };

  const handleCopyPrompt = async () => {
    if (!snapshot?.promptText) return;
    const markCopied = () => {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    };
    try {
      await navigator.clipboard.writeText(snapshot.promptText);
      markCopied();
    } catch {
      const ta = document.createElement('textarea');
      ta.value = snapshot.promptText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      markCopied();
    }
  };

  const previewDrawer = (
    <FocusDrawer
      open={previewDrawerOpen}
      title="世界推演注入预览"
      subtitle="提前检验下一次发送消息时，实际送往主模型的 ChronoWeave World Live 文本与暗流拦截情况。"
      width="lg"
      headerBadge={
        snapshot ? (
          <span class="mg-badge mg-badge--entity mg-mono">
            {snapshot.estimatedTokens} / {simSettings.injectTokenBudget}t
          </span>
        ) : undefined
      }
      onClose={() => setPreviewDrawerOpen(false)}
      footer={
        <>
          <span class="mg-hint">仅「风声」与「浮现」条目的外部迹象会进入正文提示词</span>
          <div class="mg-row" style={{ gap: '8px' }}>
            {snapshot?.promptText && (
              <button type="button" class="mg-btn mg-btn--sm" onClick={() => void handleCopyPrompt()}>
                {copied ? <Check size={13} /> : <Copy size={13} />}
                {copied ? '已复制' : '一键复制'}
              </button>
            )}
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--accent"
              disabled={previewing || !chatId}
              onClick={() => void handleRunPreview()}
            >
              {previewing ? <Loader2 size={13} class="mg-spin" /> : <Radar size={13} />}
              {previewing ? '预览中…' : '刷新预览'}
            </button>
          </div>
        </>
      }
    >
      <div class="mg-col" style={{ gap: '12px' }}>
        {!chatId ? (
          <div class="mg-alert mg-alert--info">
            <span>请先在 SillyTavern 中打开一段对话后再预览世界推演注入文本。</span>
          </div>
        ) : !snapshot ? (
          <div class="mg-sim-empty-inline">
            {previewing ? (
              <>
                <Loader2 size={16} class="mg-spin" />
                <span>正在计算当前世界脉搏注入快照…</span>
              </>
            ) : (
              <>
                <Eye size={16} style={{ color: 'var(--mg-ink-faint)' }} />
                <span>点击下方「刷新预览」，即时查看实际送往主模型的世界脉搏文本。</span>
              </>
            )}
          </div>
        ) : (
          <>
            <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <span class="mg-badge mg-badge--entity mg-mono">
                占用 {snapshot.estimatedTokens} / {simSettings.injectTokenBudget} tokens
              </span>
              <span class="mg-badge mg-badge--success mg-mono">
                注入条目 {snapshot.injectedItemIds.length}
              </span>
              <span class="mg-badge mg-badge--tom mg-mono">
                已拦截暗流 {snapshot.suppressedLatentCount} 条
              </span>
            </div>

            {snapshot.promptText ? (
              <pre class="mg-wire-pre">{snapshot.promptText}</pre>
            ) : (
              <div class="mg-alert mg-alert--info">
                <span>
                  {!chatSimEnabled
                    ? '当前对话未开启世界推演，不会向主模型注入推演文本。'
                    : simSettings.injectStyle === 'silent'
                      ? '当前注入风格为「静默记录」，仅保留后台记录，不向主模型注入文本。'
                      : '当前没有符合条件的「风声 / 浮现」外部迹象，本次不产生注入。'}
                </span>
              </div>
            )}
          </>
        )}
      </div>
    </FocusDrawer>
  );

  /* ========================================================================
     SubView 1: Living Covenants & Cognitive Stage Policy
     ======================================================================== */
  if (activeSubView === 'covenant') {
    const covStatusBadge = !covSettings.enabled
      ? { label: '全局关闭', cls: 'mg-badge--muted' }
      : chatId
        ? chatCovEnabled
          ? { label: '当前对话已启用', cls: 'mg-badge--success' }
          : { label: '当前对话已暂停', cls: 'mg-badge--muted' }
        : { label: '全局开启', cls: 'mg-badge--entity' };

    return (
      <>
        <SubViewFrame
          parentLabel="推演策略"
          title="默契与认知舞台策略"
          subtitle="独立于离场世界推演运行，即使关闭 World Pulse 也可使用私人默契、认知防护与连续性哨兵。"
          badge={<span class={`mg-badge ${covStatusBadge.cls}`}>{covStatusBadge.label}</span>}
          actions={
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={() => controller.setSimulationTab('covenants')}
            >
              <KeyRound size={13} />
              前往默契与舞台
            </button>
          }
          onBack={() => setActiveSubView(null)}
        >
          <div class="mg-col" style={{ gap: '14px' }}>
            {/* Master & Per-chat toggles */}
            <div class="mg-card mg-section-card">
              <div class="mg-col" style={{ gap: '14px' }}>
                <div class="mg-row-between">
                  <div>
                    <div class="mg-label">启用默契与认知舞台（全局）</div>
                    <div class="mg-hint">
                      总开关；关闭后不再向正文注入认知舞台简报，也不触发自动默契捕获与连续性哨兵。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={covSettings.enabled}
                    class={`mg-switch ${covSettings.enabled ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateCovenant((prev) => ({ ...prev, enabled: !prev.enabled }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                <hr class="mg-divider" />

                <div class="mg-row-between">
                  <div>
                    <div class="mg-label">
                      <span>当前对话启用默契与舞台</span>
                      {chatId && (
                        <span
                          class={`mg-badge ${
                            chatCovEnabled ? 'mg-badge--success' : 'mg-badge--muted'
                          }`}
                        >
                          {chatCovEnabled ? '已启用' : '已暂停'}
                        </span>
                      )}
                    </div>
                    <div class="mg-hint">
                      {chatId
                        ? `仅控制「${state.characterName || '当前对话'}」是否启用默契注入与哨兵巡检。`
                        : '请先在 SillyTavern 中打开对话后再单独控制。'}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!chatId || !covSettings.enabled}
                    aria-checked={chatCovEnabled}
                    class={`mg-switch ${chatCovEnabled ? 'mg-switch--on' : ''}`}
                    onClick={() => toggleCovenantForCurrentChat(!chatCovEnabled)}
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>
              </div>
            </div>

            {/* 4 Capability Toggles */}
            <div class="mg-card mg-section-card">
              <h3 class="mg-section-heading" style={{ marginBottom: '10px', fontSize: '14.5px' }}>
                核心能力开关
              </h3>
              <div class="mg-sim-module-grid">
                {COVENANT_MODULE_TOGGLES.map((item) => {
                  const on = covSettings[item.key];
                  return (
                    <div
                      key={item.key}
                      class={`mg-sim-module-card ${on ? 'mg-sim-module-card--on' : ''}`}
                    >
                      <div class="mg-row-between" style={{ gap: '10px', alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0 }}>
                          <div class="mg-label" style={{ marginBottom: '2px' }}>
                            {item.label}
                          </div>
                          <div class="mg-hint">{item.desc}</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-label={item.label}
                          aria-checked={on}
                          class={`mg-switch ${on ? 'mg-switch--on' : ''}`}
                          onClick={() =>
                            void updateCovenant((prev) => ({
                              ...prev,
                              [item.key]: !prev[item.key],
                            }))
                          }
                        >
                          <span class="mg-switch-thumb" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Epistemic Guard + Budget */}
            <div class="mg-card mg-section-card">
              <div class="mg-col" style={{ gap: '16px' }}>
                <div>
                  <h3 class="mg-section-heading" style={{ marginBottom: '2px', fontSize: '14.5px' }}>
                    认知边界防护模式
                  </h3>
                  <p class="mg-hint" style={{ margin: '0 0 10px' }}>
                    控制角色信息隔离强度，防止正文角色说出尚未获知的秘密或偷听不到的信息。
                  </p>
                  <div class="mg-mode-cards">
                    {GUARD_MODES.map((mode) => {
                      const opt = EPISTEMIC_GUARD_MODE_OPTIONS[mode];
                      const active = covSettings.epistemicGuardMode === mode;
                      const tag =
                        mode === 'off' ? '无约束' : mode === 'advisory' ? '推荐' : '强隔离';
                      return (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={active}
                          class={`mg-mode-card ${active ? 'mg-mode-card--active' : ''}`}
                          onClick={() =>
                            void updateCovenant((prev) => ({
                              ...prev,
                              epistemicGuardMode: mode,
                            }))
                          }
                        >
                          <div class="mg-mode-card-head">
                            <span class="mg-mode-card-title">{opt.label}</span>
                            <span class={`mg-badge ${active ? 'mg-badge--success' : ''}`}>
                              {tag}
                            </span>
                          </div>
                          <div class="mg-mode-card-desc">{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <hr class="mg-divider" />

                <div class="mg-field">
                  <label class="mg-label">
                    <span>认知舞台独立 Token 预算</span>
                    <span class="mg-mono" style={{ fontWeight: 700 }}>
                      {covSettings.injectTokenBudget} tokens
                    </span>
                  </label>
                  <div class="mg-row">
                    <input
                      type="range"
                      class="mg-range"
                      min={120}
                      max={1600}
                      step={20}
                      value={Math.max(120, Math.min(1600, covSettings.injectTokenBudget))}
                      onInput={(e) =>
                        void updateCovenant((prev) => ({
                          ...prev,
                          injectTokenBudget: Number((e.target as HTMLInputElement).value),
                        }))
                      }
                    />
                    <input
                      type="number"
                      class="mg-input mg-mono"
                      style={{ width: '90px' }}
                      min={120}
                      max={1600}
                      step={20}
                      value={covSettings.injectTokenBudget}
                      onChange={(e) => {
                        const raw = Number((e.target as HTMLInputElement).value);
                        const clamped = Number.isFinite(raw)
                          ? Math.max(120, Math.min(1600, Math.round(raw)))
                          : 480;
                        void updateCovenant((prev) => ({ ...prev, injectTokenBudget: clamped }));
                      }}
                    />
                  </div>
                  <div class="mg-hint">
                    与记忆图谱和世界推演预算分开计算，互不挤占；推荐保持在 360 ~ 640 tokens（默认 480）。
                  </div>
                </div>
              </div>
            </div>
          </div>
        </SubViewFrame>
        {previewDrawer}
      </>
    );
  }

  /* ========================================================================
     SubView 2: World Simulation Policy (World Pulse)
     ======================================================================== */
  if (activeSubView === 'world') {
    const simStatusBadge = !simSettings.enabled
      ? { label: '全局关闭', cls: 'mg-badge--muted' }
      : chatId
        ? chatSimEnabled
          ? { label: '当前对话已启用', cls: 'mg-badge--success' }
          : { label: '当前对话已暂停', cls: 'mg-badge--muted' }
        : { label: '全局开启', cls: 'mg-badge--entity' };

    return (
      <>
        <SubViewFrame
          parentLabel="推演策略"
          title="世界推演策略（World Pulse）"
          subtitle="推演完全独立于记忆抽取；关闭全局或当前对话开关后零额外开销。"
          badge={<span class={`mg-badge ${simStatusBadge.cls}`}>{simStatusBadge.label}</span>}
          actions={
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={handleOpenPreviewDrawer}
            >
              <FileCode2 size={13} />
              预览世界注入
            </button>
          }
          onBack={() => setActiveSubView(null)}
        >
          <div class="mg-col" style={{ gap: '14px' }}>
            {/* Master Controls & API Channel */}
            <div class="mg-card mg-section-card">
              <h3 class="mg-section-heading" style={{ marginBottom: '12px', fontSize: '14.5px' }}>
                总控与推演渠道
              </h3>

              <div class="mg-col" style={{ gap: '14px' }}>
                <div class="mg-row-between">
                  <div>
                    <div class="mg-label">启用世界推演（全局）</div>
                    <div class="mg-hint">
                      关闭后不评估势能、不触发后台推演，也不向正文注入推演内容。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={simSettings.enabled}
                    class={`mg-switch ${simSettings.enabled ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateSim((prev) => ({ ...prev, enabled: !prev.enabled }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                <hr class="mg-divider" />

                <div class="mg-row-between">
                  <div>
                    <div class="mg-label">
                      <span>当前对话启用推演</span>
                      {chatId && (
                        <span
                          class={`mg-badge ${
                            chatSimEnabled ? 'mg-badge--success' : 'mg-badge--muted'
                          }`}
                        >
                          {chatSimEnabled ? '已启用' : '已暂停'}
                        </span>
                      )}
                    </div>
                    <div class="mg-hint">
                      {chatId
                        ? `仅控制「${state.characterName || '当前对话'}」是否运行推演，关闭后快捷按钮也会自动隐藏。`
                        : '请先在 SillyTavern 中打开对话后再单独控制。'}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    disabled={!chatId || !simSettings.enabled}
                    aria-checked={chatSimEnabled}
                    class={`mg-switch ${chatSimEnabled ? 'mg-switch--on' : ''}`}
                    onClick={() => void controller.toggleSimulationForCurrentChat(!chatSimEnabled)}
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                <hr class="mg-divider" />

                <div class="mg-row-between">
                  <div>
                    <div class="mg-label">自动世界脉搏</div>
                    <div class="mg-hint">
                      每次抽取楼层后自动累积势能，达到下方灵敏度阈值时自动后台推演；关闭后仅响应手动「推演一拍」。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={simSettings.autoEnabled}
                    class={`mg-switch ${simSettings.autoEnabled ? 'mg-switch--on' : ''}`}
                    onClick={() =>
                      void updateSim((prev) => ({ ...prev, autoEnabled: !prev.autoEnabled }))
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                </div>

                <hr class="mg-divider" />

                <div class="mg-field">
                  <label class="mg-label">
                    <span>推演专用副模型渠道</span>
                    <span class="mg-hint">默认跟随记忆抽取渠道</span>
                  </label>
                  <select
                    class="mg-select"
                    value={simSettings.presetId ?? ''}
                    onChange={(e) => {
                      const val = (e.target as HTMLSelectElement).value;
                      void updateSim((prev) => ({ ...prev, presetId: val ? val : null }));
                    }}
                  >
                    <option value="">
                      跟随记忆抽取渠道（默认
                      {activeExtractPreset ? ` · ${activeExtractPreset.name}` : ''}）
                    </option>
                    {state.settings.llmPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.model ? ` (${p.model})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {state.settings.llmPresets.length === 0 && (
                  <div class="mg-alert mg-alert--warning">
                    <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                    <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '8px' }}>
                      <span>还没有配置副模型渠道，推演需要至少一个副模型预设。</span>
                      <button
                        type="button"
                        class="mg-btn mg-btn--sm mg-btn--accent"
                        onClick={onGoModels}
                      >
                        <Cpu size={13} />
                        前往模型与渠道
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Sensitivity + Inject Style + Token Budget */}
            <div class="mg-card mg-section-card">
              <div class="mg-col" style={{ gap: '16px' }}>
                <div>
                  <h3 class="mg-section-heading" style={{ marginBottom: '2px', fontSize: '14.5px' }}>
                    推演节奏模式
                  </h3>
                  <p class="mg-hint" style={{ margin: '0 0 10px' }}>
                    势能满 100 自动推演，三档的触发机制与冷却不同。
                  </p>
                  <div class="mg-mode-cards">
                    {SIM_SENSITIVITY_OPTIONS.map((opt) => {
                      const active = simSettings.sensitivity === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          class={`mg-mode-card ${active ? 'mg-mode-card--active' : ''}`}
                          onClick={() =>
                            void updateSim((prev) => ({ ...prev, sensitivity: opt.id }))
                          }
                        >
                          <div class="mg-mode-card-head">
                            <span class="mg-mode-card-title">{opt.label}</span>
                            <span class={`mg-badge ${active ? 'mg-badge--success' : ''}`}>
                              {opt.tag}
                            </span>
                          </div>
                          <div class="mg-mode-card-desc">{opt.summary}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <hr class="mg-divider" />

                <div>
                  <h3 class="mg-section-heading" style={{ marginBottom: '2px', fontSize: '14.5px' }}>
                    正文注入风格
                  </h3>
                  <p class="mg-hint" style={{ margin: '0 0 10px' }}>
                    只允许「风声」和「浮现」条目的外部迹象进入正文模型，暗流永远留在幕后。
                  </p>
                  <div class="mg-mode-cards">
                    {SIM_INJECT_STYLE_OPTIONS.map((opt) => {
                      const active = simSettings.injectStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          class={`mg-mode-card ${active ? 'mg-mode-card--active' : ''}`}
                          onClick={() =>
                            void updateSim((prev) => ({ ...prev, injectStyle: opt.id }))
                          }
                        >
                          <div class="mg-mode-card-head">
                            <span class="mg-mode-card-title">{opt.label}</span>
                            <span class={`mg-badge ${active ? 'mg-badge--success' : ''}`}>
                              {opt.tag}
                            </span>
                          </div>
                          <div class="mg-mode-card-desc">{opt.summary}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <hr class="mg-divider" />

                <div class="mg-field">
                  <label class="mg-label">
                    <span>推演独立 Token 预算</span>
                    <span class="mg-mono" style={{ fontWeight: 700 }}>
                      {simSettings.injectTokenBudget} tokens
                    </span>
                  </label>
                  <div class="mg-row">
                    <input
                      type="range"
                      class="mg-range"
                      min={0}
                      max={2400}
                      step={50}
                      value={Math.min(2400, simSettings.injectTokenBudget)}
                      onInput={(e) =>
                        void updateSim((prev) => ({
                          ...prev,
                          injectTokenBudget: Number((e.target as HTMLInputElement).value),
                        }))
                      }
                    />
                    <input
                      type="number"
                      class="mg-input mg-mono"
                      style={{ width: '90px' }}
                      min={0}
                      max={8000}
                      step={50}
                      value={simSettings.injectTokenBudget}
                      onInput={(e) => {
                        const val = Math.max(
                          0,
                          Math.round(Number((e.target as HTMLInputElement).value) || 0),
                        );
                        void updateSim((prev) => ({ ...prev, injectTokenBudget: val }));
                      }}
                    />
                  </div>
                  <div class="mg-hint">
                    与记忆图谱预算分开计算，互不挤占；推荐保持在 400 ~ 800 tokens。
                  </div>
                </div>
              </div>
            </div>

            {/* Five Sub-Modules */}
            <div class="mg-card mg-section-card">
              <div
                class="mg-row-between"
                style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}
              >
                <div>
                  <h3 class="mg-section-heading" style={{ marginBottom: '2px', fontSize: '14.5px' }}>
                    子模块独立开关
                  </h3>
                  <p class="mg-hint" style={{ margin: 0 }}>
                    按需裁剪推演维度，关闭的模块不参与评估、不送入模型，关闭后零消耗。
                  </p>
                </div>
                <span class="mg-badge mg-mono">已启 {enabledSimModules} / 5</span>
              </div>

              <div class="mg-sim-module-grid">
                {SIM_MODULE_ITEMS.map((mod) => {
                  const on = simSettings.modules[mod.key];
                  return (
                    <div
                      key={mod.key}
                      class={`mg-sim-module-card ${on ? 'mg-sim-module-card--on' : ''}`}
                    >
                      <div class="mg-row-between" style={{ gap: '10px', alignItems: 'flex-start' }}>
                        <div style={{ minWidth: 0 }}>
                          <div class="mg-label" style={{ marginBottom: '2px' }}>
                            {mod.label}
                          </div>
                          <div class="mg-hint">{mod.desc}</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-label={mod.label}
                          aria-checked={on}
                          class={`mg-switch ${on ? 'mg-switch--on' : ''}`}
                          onClick={() => handleToggleModule(mod.key)}
                        >
                          <span class="mg-switch-thumb" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </SubViewFrame>
        {previewDrawer}
      </>
    );
  }

  /* ========================================================================
     Default Hub View: 2-Card Policy Hub + World Injection Preview Drawer
     ======================================================================== */
  const covHubBadge = !covSettings.enabled
    ? { label: '全局关闭', cls: 'mg-badge--muted' }
    : chatId
      ? chatCovEnabled
        ? { label: '本对话启用', cls: 'mg-badge--success' }
        : { label: '本对话暂停', cls: 'mg-badge--muted' }
      : { label: '全局开启', cls: 'mg-badge--entity' };

  const worldHubBadge = !simSettings.enabled
    ? { label: '全局关闭', cls: 'mg-badge--muted' }
    : chatId
      ? chatSimEnabled
        ? { label: '本对话启用', cls: 'mg-badge--success' }
        : { label: '本对话暂停', cls: 'mg-badge--muted' }
      : { label: '全局开启', cls: 'mg-badge--entity' };

  const covGuardLabel = EPISTEMIC_GUARD_MODE_OPTIONS[covSettings.epistemicGuardMode].label;

  return (
    <div class="mg-page mg-page--narrow">
      <div class="mg-hub-intro" style={{ flexWrap: 'wrap' }}>
        <div>
          <h2 class="mg-section-heading" style={{ marginBottom: '3px' }}>
            推演策略中枢
          </h2>
          <p class="mg-hint" style={{ margin: 0 }}>
            默契舞台与世界推演各自独立运行；点击任一策略卡片进入专注子界面细调。
          </p>
        </div>

        <button
          type="button"
          class="mg-btn mg-btn--sm mg-btn--accent"
          onClick={handleOpenPreviewDrawer}
        >
          <FileCode2 size={13} />
          预览世界注入
        </button>
      </div>

      <div class="mg-hub-grid" role="list" aria-label="推演策略模块">
        <button
          type="button"
          role="listitem"
          class="mg-hub-card"
          onClick={() => setActiveSubView('covenant')}
        >
          <span class="mg-hub-icon mg-hub-icon--loop" aria-hidden="true">
            <KeyRound size={18} />
          </span>

          <div class="mg-hub-card-main">
            <div class="mg-hub-card-top">
              <strong class="mg-hub-card-title">默契与认知舞台策略</strong>
              <span class={`mg-badge ${covHubBadge.cls}`}>{covHubBadge.label}</span>
            </div>
            <p class="mg-hub-card-summary">
              认知防护：{covGuardLabel} · 独立预算 {covSettings.injectTokenBudget} tokens ·
              舞台简报{covSettings.stageBriefingEnabled ? '开启' : '关闭'}
            </p>
          </div>

          <ChevronRight size={16} class="mg-hub-chevron" aria-hidden="true" />
        </button>

        <button
          type="button"
          role="listitem"
          class="mg-hub-card"
          onClick={() => setActiveSubView('world')}
        >
          <span class="mg-hub-icon mg-hub-icon--event" aria-hidden="true">
            <Orbit size={18} />
          </span>

          <div class="mg-hub-card-main">
            <div class="mg-hub-card-top">
              <strong class="mg-hub-card-title">世界推演策略（World Pulse）</strong>
              <span class={`mg-badge ${worldHubBadge.cls}`}>{worldHubBadge.label}</span>
            </div>
            <p class="mg-hub-card-summary">
              {simSettings.autoEnabled ? `自动脉搏（${sensitivityOpt.label}）` : '仅手动触发'} ·{' '}
              {injectStyleOpt.label} · {simSettings.injectTokenBudget}t · 已启 {enabledSimModules}/5
              模块
            </p>
          </div>

          <ChevronRight size={16} class="mg-hub-chevron" aria-hidden="true" />
        </button>
      </div>

      {previewDrawer}
    </div>
  );
}
