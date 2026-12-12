import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileCode2,
  GitBranch,
  Info,
  KeyRound,
  Loader2,
  Radar,
  Radio,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { detectMemoryMode, getMemoryModeLabel } from '../../core/memoryMode';
import type {
  ChapterSummaryNode,
  CognitiveStageSnapshot,
  MemoGraphController,
  MemoGraphSettings,
  ProjectedGraph,
  RecallChannelId,
  RecallIntentKind,
  RecallSnapshot,
  WireBudgetDiagnostics,
} from '../../types';
import { FocusDrawer } from './FocusDrawer';
import {
  COVENANT_OPPORTUNITY_MODE_LABELS,
  EDGE_KIND_LABELS,
  TOM_GAP_EDGE_KINDS,
} from './labels';

const INTENT_LABELS: Record<RecallIntentKind, string> = {
  continue: '续写推进',
  fact: '事实细节',
  state: '当前状态',
  history: '历史回溯',
  causal: '因果链路',
  epistemic: '认知视角',
  prospective: '伏笔触发',
  overview: '全局回顾',
  low_info: '轻信息/闲聊',
  unknown: '通用检索',
};

const CHANNEL_LABELS: Record<RecallChannelId, string> = {
  bm25f: 'BM25F',
  entity: '实体',
  concept: '线索',
  openLoop: '伏笔',
  vector: '向量',
  ppr: '图谱扩散',
  pmi: 'PMI',
  prf: 'PRF',
};

const BUDGET_REASON_LABELS: Record<WireBudgetDiagnostics['reason'], string> = {
  within_budget: '预算内完整注入',
  budget_limit: '触及预算上限裁剪',
  protected_over_budget: '保护项超预算降级',
  non_positive_gain: '低增益/冗余项自动过滤',
};

interface RecallXRayViewProps {
  chatId: string | null;
  lastRecall: RecallSnapshot | null;
  lastStageBriefing?: CognitiveStageSnapshot | null;
  graph: ProjectedGraph | null;
  chapters: ChapterSummaryNode[];
  settings?: MemoGraphSettings;
  controller: MemoGraphController;
  onInspectInAtlas: () => void;
  onOpenRetrievalSettings?: () => void;
}

type XRayDrawerMode = 'wire' | 'stage' | null;

export function RecallXRayView({
  chatId,
  lastRecall,
  lastStageBriefing,
  graph,
  chapters,
  settings,
  controller,
  onInspectInAtlas,
  onOpenRetrievalSettings,
}: RecallXRayViewProps) {
  const [queryInput, setQueryInput] = useState('');
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<XRayDrawerMode>(null);
  const [queryExpanded, setQueryExpanded] = useState(false);
  const [stageRefreshing, setStageRefreshing] = useState(false);
  const [stageCopied, setStageCopied] = useState(false);

  useEffect(() => {
    setQueryInput('');
    setQueryExpanded(false);
    setActiveDrawer(null);
  }, [chatId]);

  useEffect(() => {
    setQueryExpanded(false);
  }, [lastRecall?.id]);

  const handleRunPreview = async () => {
    setRunning(true);
    try {
      const trimmed = queryInput.trim();
      await controller.runRecallPreview(trimmed || undefined);
    } finally {
      setRunning(false);
    }
  };

  const handleCopyWire = async () => {
    if (!lastRecall?.wireText) return;
    try {
      await navigator.clipboard.writeText(lastRecall.wireText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = lastRecall.wireText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleRefreshStage = async () => {
    if (!controller.previewCognitiveStage || stageRefreshing) return;
    setStageRefreshing(true);
    try {
      const trimmed = queryInput.trim();
      await controller.previewCognitiveStage(trimmed || undefined);
    } finally {
      setStageRefreshing(false);
    }
  };

  const handleCopyStage = async () => {
    if (!lastStageBriefing?.promptText) return;
    try {
      await navigator.clipboard.writeText(lastStageBriefing.promptText);
      setStageCopied(true);
      setTimeout(() => setStageCopied(false), 1600);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = lastStageBriefing.promptText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setStageCopied(true);
      setTimeout(() => setStageCopied(false), 1600);
    }
  };

  const handleGoCovenantStage = () => {
    setActiveDrawer(null);
    controller.setActiveDomain('simulation');
    controller.setSimulationTab('covenants');
  };

  const chapterById = useMemo(() => {
    const map = new Map<string, ChapterSummaryNode>();
    for (const ch of chapters) {
      map.set(ch.id, ch);
    }
    return map;
  }, [chapters]);

  const memoryModeLabel = useMemo(
    () => (settings ? getMemoryModeLabel(detectMemoryMode(settings)) : null),
    [settings],
  );

  const resolveName = (id: string): string => {
    const ch = chapterById.get(id);
    if (ch) return `[章节] f${ch.floorStart}-f${ch.floorEnd} ${ch.title}`;
    if (!graph) return id;
    const ent = graph.entities.get(id);
    if (ent) return ent.name;
    const ev = graph.events.get(id);
    if (ev) return `#${ev.floorId} ${ev.atom.slice(0, 22)}${ev.atom.length > 22 ? '…' : ''}`;
    const sp = graph.spans.get(id);
    if (sp) return `#${sp.floorId} 原文段 (${sp.speaker})`;
    return id;
  };

  const usage = lastRecall?.tokenUsage;
  const totalBudget = Math.max(1, usage?.totalBudget ?? 1);
  const headerPct = usage ? (usage.headerUsed / totalBudget) * 100 : 0;
  const bridgePct = usage ? (usage.bridgeUsed / totalBudget) * 100 : 0;
  const graphPct = usage ? (usage.graphUsed / totalBudget) * 100 : 0;
  const quotePct = usage ? (usage.quoteUsed / totalBudget) * 100 : 0;
  const remainingTokens = usage ? Math.max(0, usage.totalBudget - usage.totalUsed) : 0;

  const isNoTruncated =
    lastRecall !== null &&
    (lastRecall.skipReason === 'no_truncated_floors' ||
      lastRecall.truncationPlan.truncatedFloorIds.length === 0);
  const isBridgeOnly = !isNoTruncated && lastRecall?.skipReason === 'bridge_only';

  const rawQueryText = lastRecall?.queryText ?? '';
  const effectiveQueryText = lastRecall?.effectiveQueryText || rawQueryText;
  const hasEffectiveDiff = Boolean(
    lastRecall?.effectiveQueryText &&
      rawQueryText &&
      lastRecall.effectiveQueryText.trim() !== rawQueryText.trim(),
  );
  const isLongQuery =
    effectiveQueryText.length > 140 || effectiveQueryText.split('\n').length > 3;

  const rewrittenQueries = lastRecall?.rewrittenQueries ?? [];
  const activeAnchorIds = lastRecall?.activeAnchorEntityIds ?? [];
  const plannerEntityIds = lastRecall?.plannerEntityIds ?? [];
  const activatedChapterIds = lastRecall?.activatedChapterIds ?? [];
  const activeChannels = lastRecall?.activeChannels ?? [];
  const skippedChannels = lastRecall?.skippedChannels ?? [];
  const excludedItems = lastRecall?.excludedItems ?? [];
  const activeAnchorSet = new Set(activeAnchorIds);
  const plannerEntitySet = new Set(plannerEntityIds);
  const anchoredEntityIds = Array.from(new Set([...activeAnchorIds, ...plannerEntityIds]));

  const hasAnyEnhancement =
    activeAnchorIds.length > 0 ||
    Boolean(lastRecall?.usedQueryRewrite) ||
    Boolean(lastRecall?.usedEmbedding) ||
    Boolean(lastRecall?.usedRerank) ||
    Boolean(lastRecall?.usedDecision);

  const decisionLatencyLabel =
    typeof lastRecall?.decisionLatencyMs === 'number' &&
    Number.isFinite(lastRecall.decisionLatencyMs)
      ? ` · ${Math.round(lastRecall.decisionLatencyMs)}ms`
      : '';
  const decisionRationaleText = lastRecall?.decisionRationale?.trim() ?? '';
  const hasDecisionNotice = Boolean(
    lastRecall?.usedDecision && (decisionRationaleText || lastRecall.decisionSkippedFar),
  );

  const showAnchorCol = Boolean(
    lastRecall?.seedScores.some((row) => (row.anchorScore ?? 0) > 0),
  );
  const showFusionCol = Boolean(
    lastRecall?.seedScores.some(
      (row) =>
        row.fusionScore !== undefined ||
        (row.channelRanks !== undefined && Object.keys(row.channelRanks).length > 0),
    ),
  );
  const showRerankCol = Boolean(lastRecall?.usedRerank);
  const showDecisionCol = Boolean(
    lastRecall?.seedScores.some((row) => row.decisionRank !== undefined),
  );

  const renderWireLines = (wireText: string) => {
    return wireText.split('\n').map((line, i) => {
      if (/^@[A-Z0-9_]+/.test(line.trim())) {
        return (
          <div key={i} class="mg-wire-section-head">
            {line}
          </div>
        );
      }
      if (line.trim().startsWith('#') || line.trim().startsWith('//')) {
        return (
          <div key={i} class="mg-wire-comment">
            {line}
          </div>
        );
      }
      return <div key={i}>{line || '\u00A0'}</div>;
    });
  };

  return (
    <div class="mg-page">
      {/* Query Test Bar + Drawer Triggers */}
      <div class="mg-toolbar mg-xray-toolbar">
        <div class="mg-row mg-xray-query-row" style={{ flex: 1, minWidth: '240px' }}>
          <input
            type="text"
            class="mg-input"
            placeholder="输入测试查询（留空则使用当前对话语境）…"
            value={queryInput}
            onInput={(e) => setQueryInput((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleRunPreview();
              }
            }}
          />
          <button
            type="button"
            class="mg-btn mg-btn--accent mg-xray-run-btn"
            disabled={running}
            onClick={handleRunPreview}
          >
            {running ? <Loader2 size={14} class="mg-spin" /> : <Radar size={14} />}
            {running ? '检索中…' : '执行召回'}
          </button>
        </div>

        <div class="mg-toolbar-group mg-xray-actions">
          {memoryModeLabel && (
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-xray-mode-pill"
              disabled={!onOpenRetrievalSettings}
              title={
                onOpenRetrievalSettings
                  ? '点击前往「记忆 → 记忆规则」切换记忆模式'
                  : `当前记忆模式：${memoryModeLabel}`
              }
              onClick={onOpenRetrievalSettings}
            >
              <SlidersHorizontal size={13} />
              <span>{memoryModeLabel}</span>
            </button>
          )}
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            disabled={!lastRecall}
            title="在抽屉中查看注入给模型的 Wire Format v1 原始编码"
            onClick={() => setActiveDrawer('wire')}
          >
            <FileCode2 size={13} />
            Wire 源码
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            title="在抽屉中预览本轮认知舞台与默契简报"
            onClick={() => setActiveDrawer('stage')}
          >
            <KeyRound size={13} />
            认知舞台
            {lastStageBriefing && (
              <span class="mg-badge mg-mono" style={{ padding: '0 5px', fontSize: '10px' }}>
                {lastStageBriefing.estimatedTokens}t
              </span>
            )}
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm mg-btn--xray mg-xray-atlas-btn"
            disabled={!lastRecall}
            onClick={onInspectInAtlas}
          >
            <Zap size={13} />
            星图 X 光
          </button>
        </div>
      </div>

      {!lastRecall ? (
        <div class="mg-card" style={{ padding: '48px 28px', textAlign: 'center' }}>
          <div class="mg-empty-emblem" style={{ marginBottom: '12px' }}>
            <Sparkles size={24} />
          </div>
          <h3 class="mg-empty-title" style={{ fontSize: '17px' }}>
            尚无召回透视快照
          </h3>
          <p class="mg-empty-desc" style={{ maxWidth: '440px', margin: '0 auto 18px' }}>
            点击上方「执行召回」，可在不发送正文的情况下预览连续桥、本地多通道检索与图谱关联扩散结果，并在抽屉中查看 Wire 源码与认知舞台简报。
          </p>
          <button
            type="button"
            class="mg-btn mg-btn--accent"
            disabled={running}
            onClick={handleRunPreview}
          >
            <Radar size={14} />
            立即预览一次召回
          </button>
        </div>
      ) : (
        <>
          {/* Compact Token Budget Breakdown */}
          {usage && (
            <div class="mg-budget-bar-wrap">
              <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  <span class="mg-serif" style={{ fontWeight: 700, fontSize: '14px' }}>
                    Token 预算分布
                  </span>
                  <span class="mg-badge mg-mono">
                    {usage.totalUsed} / {usage.totalBudget}t (
                    {Math.round((usage.totalUsed / totalBudget) * 100)}%)
                  </span>
                  {lastRecall.intent && (
                    <span
                      class="mg-badge mg-badge--tom"
                      title={`查询意图：${lastRecall.intent.kinds
                        .map((k) => INTENT_LABELS[k] ?? k)
                        .join(' / ')}（信号强度 ${Math.round(lastRecall.intent.confidence * 100)}%）`}
                    >
                      意图：{INTENT_LABELS[lastRecall.intent.primary] ?? lastRecall.intent.primary}{' '}
                      ({Math.round(lastRecall.intent.confidence * 100)}%)
                    </span>
                  )}
                  {lastRecall.diagnostics?.totalMs !== undefined && (
                    <span
                      class="mg-badge mg-mono"
                      title={`准备 ${lastRecall.diagnostics.prepareMs?.toFixed(1) ?? '—'}ms · 编码 ${lastRecall.diagnostics.encodeMs?.toFixed(1) ?? '—'}ms · 总计 ${lastRecall.diagnostics.totalMs.toFixed(1)}ms`}
                    >
                      {lastRecall.diagnostics.totalMs.toFixed(1)}ms
                      {lastRecall.diagnostics.indexCacheHit !== undefined
                        ? ` · ${lastRecall.diagnostics.indexCacheHit ? '缓存命中' : '冷建'}`
                        : ''}
                    </span>
                  )}
                  {lastRecall.usedQueryRewrite && (
                    <span class="mg-badge mg-badge--tom">Query 重写</span>
                  )}
                  {lastRecall.usedEmbedding && (
                    <span class="mg-badge mg-badge--entity">Embedding</span>
                  )}
                  {lastRecall.usedRerank && (
                    <span class="mg-badge mg-badge--event">Rerank</span>
                  )}
                  {lastRecall.usedDecision && (
                    <span
                      class={`mg-badge ${
                        lastRecall.decisionSkippedFar ? 'mg-badge--loop' : 'mg-badge--success'
                      }`}
                    >
                      {lastRecall.decisionSkippedFar ? 'Decision · 跳过远期' : 'Decision'}
                      {decisionLatencyLabel}
                    </span>
                  )}
                  {!hasAnyEnhancement && !isNoTruncated && !lastRecall.diagnostics && (
                    <span class="mg-badge">本地多通道 + 图谱扩散</span>
                  )}
                  {isNoTruncated && (
                    <span class="mg-badge mg-badge--loop">未触发截断 · 跳过注入</span>
                  )}
                </div>
                <span class="mg-hint mg-mono">
                  剩余 {remainingTokens}t · 截断 {lastRecall.truncationPlan.truncatedFloorIds.length}{' '}
                  楼 · {new Date(lastRecall.timestamp).toLocaleTimeString()}
                </span>
              </div>

              <div class="mg-stacked-bar">
                <div
                  class="mg-seg--header"
                  style={{ width: `${Math.min(100, headerPct)}%` }}
                  title={`协议头 Header: ${usage.headerUsed} tokens`}
                />
                <div
                  class="mg-seg--bridge"
                  style={{ width: `${Math.min(100, bridgePct)}%` }}
                  title={`截断连续桥 Bridge: ${usage.bridgeUsed} tokens`}
                />
                <div
                  class="mg-seg--graph"
                  style={{ width: `${Math.min(100, graphPct)}%` }}
                  title={`远期图谱 Graph: ${usage.graphUsed} tokens`}
                />
                <div
                  class="mg-seg--quote"
                  style={{ width: `${Math.min(100, quotePct)}%` }}
                  title={`原句锚点 Quotes: ${usage.quoteUsed} tokens`}
                />
              </div>

              <div class="mg-row" style={{ gap: '14px', flexWrap: 'wrap', fontSize: '12px' }}>
                <span class="mg-legend-item">
                  <span class="mg-legend-dot" style={{ background: 'var(--mg-ink-muted)' }} />
                  Header <strong class="mg-mono">{usage.headerUsed}</strong>
                </span>
                <span class="mg-legend-item">
                  <span class="mg-legend-dot" style={{ background: 'var(--mg-loop)' }} />
                  截断桥 <strong class="mg-mono">{usage.bridgeUsed}</strong>
                </span>
                <span class="mg-legend-item">
                  <span class="mg-legend-dot" style={{ background: 'var(--mg-entity)' }} />
                  远期图谱 <strong class="mg-mono">{usage.graphUsed}</strong>
                </span>
                <span class="mg-legend-item">
                  <span class="mg-legend-dot" style={{ background: 'var(--mg-event)' }} />
                  原句锚点 <strong class="mg-mono">{usage.quoteUsed}</strong>
                </span>
                <span class="mg-legend-item" style={{ color: 'var(--mg-ink-muted)' }}>
                  剩余可用 <strong class="mg-mono">{remainingTokens}</strong>
                </span>
              </div>
            </div>
          )}

          {/* Main Single-Column Recall Hit List & Diagnostics */}
          <div class="mg-panel">
            <div class="mg-panel-header">
              <h3 class="mg-panel-title">
                <GitBranch size={15} />
                召回命中清单与关联路径
              </h3>
              <div class="mg-row" style={{ gap: '6px' }}>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs"
                  onClick={() => setActiveDrawer('wire')}
                >
                  <FileCode2 size={12} />
                  查看 Wire 源码
                </button>
              </div>
            </div>

            <div class="mg-panel-body">
              {isNoTruncated && (
                <div class="mg-alert mg-alert--warning">
                  <Info
                    size={15}
                    style={{ flexShrink: 0, marginTop: '2px', color: 'var(--mg-warning)' }}
                  />
                  <div>
                    当前共{' '}
                    <strong class="mg-mono">{lastRecall.truncationPlan.totalFloors}</strong>{' '}
                    楼均在活跃发送窗内，未触发截断，无需注入历史记忆（可在「记忆规则」调整保留楼层数）。
                  </div>
                </div>
              )}

              {isBridgeOnly && (
                <div class="mg-alert mg-alert--info">
                  <Info
                    size={15}
                    style={{ flexShrink: 0, marginTop: '2px', color: 'var(--mg-entity)' }}
                  />
                  <div>已截断楼层均在连续桥范围内，仅注入连续桥并自动跳过远期增强。</div>
                </div>
              )}

              {(effectiveQueryText ||
                rewrittenQueries.length > 0 ||
                anchoredEntityIds.length > 0 ||
                activatedChapterIds.length > 0 ||
                activeChannels.length > 0 ||
                skippedChannels.length > 0 ||
                Boolean(lastRecall.budgetDiagnostics) ||
                excludedItems.length > 0 ||
                hasDecisionNotice) && (
                <div class="mg-alert mg-alert--info mg-xray-query-context">
                  {effectiveQueryText && (
                    <>
                      <div class="mg-xray-query-context-head">
                        <span class="mg-hint">
                          {hasEffectiveDiff ? '有效查询语境' : '查询语境'}
                        </span>
                        {isLongQuery && (
                          <div class="mg-xray-query-context-actions">
                            <span class="mg-hint mg-mono">{effectiveQueryText.length} 字</span>
                            <button
                              type="button"
                              class="mg-btn mg-btn--xs mg-btn--ghost mg-xray-query-toggle"
                              aria-expanded={queryExpanded}
                              onClick={() => setQueryExpanded((prev) => !prev)}
                            >
                              {queryExpanded ? (
                                <>
                                  <ChevronUp size={12} />
                                  收起
                                </>
                              ) : (
                                <>
                                  <ChevronDown size={12} />
                                  展开全文
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                      <div
                        class={`mg-serif mg-xray-query-text ${
                          isLongQuery && !queryExpanded ? 'mg-xray-query-text--clamped' : ''
                        }`}
                      >
                        {effectiveQueryText}
                      </div>
                    </>
                  )}

                  {hasEffectiveDiff && (
                    <div class="mg-xray-query-sub">
                      <span class="mg-hint">原始输入：{rawQueryText}</span>
                    </div>
                  )}

                  {rewrittenQueries.length > 0 && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        Query 重写子查询（{rewrittenQueries.length}）
                      </div>
                      <div class="mg-xray-subqueries">
                        {rewrittenQueries.map((q, idx) => (
                          <span key={`${idx}-${q}`} class="mg-xray-subquery-pill">
                            <span class="mg-mono mg-hint">{idx + 1}.</span>
                            <span>{q}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {anchoredEntityIds.length > 0 && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        锚定实体（{anchoredEntityIds.length}）
                      </div>
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                        {anchoredEntityIds.map((id) => {
                          const fromActive = activeAnchorSet.has(id);
                          const fromPlanner = plannerEntitySet.has(id);
                          const sourceHint =
                            fromActive && fromPlanner
                              ? '活跃窗 + 图谱规划锚定'
                              : fromPlanner
                                ? '图谱规划锚定'
                                : '活跃窗锚定';
                          return (
                            <span
                              key={id}
                              class={`mg-badge ${
                                fromPlanner && !fromActive
                                  ? 'mg-badge--tom'
                                  : 'mg-badge--entity'
                              }`}
                              title={`${resolveName(id)} (${id}) · ${sourceHint}`}
                            >
                              {resolveName(id)}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activatedChapterIds.length > 0 && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        命中章节弧（{activatedChapterIds.length}）
                      </div>
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                        {activatedChapterIds.map((id) => {
                          const ch = chapterById.get(id);
                          return (
                            <span
                              key={id}
                              class="mg-badge mg-badge--loop"
                              title={
                                ch
                                  ? `${ch.title} (f${ch.floorStart}-f${ch.floorEnd})${
                                      ch.storyTimeSpan ? ` · ${ch.storyTimeSpan}` : ''
                                    }`
                                  : id
                              }
                            >
                              {resolveName(id)}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {hasDecisionNotice && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '2px' }}>
                        {lastRecall.decisionSkippedFar ? 'Decision 裁决结果' : 'Decision 裁决理由'}
                      </div>
                      <div>
                        {lastRecall.decisionSkippedFar
                          ? decisionRationaleText
                            ? `模型判定本轮无需远期记忆，已仅保留连续桥（${decisionRationaleText}）`
                            : '模型判定本轮无需远期记忆，已仅保留连续桥'
                          : decisionRationaleText}
                      </div>
                    </div>
                  )}

                  {(activeChannels.length > 0 || skippedChannels.length > 0) && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        多通道证据（激活 {activeChannels.length} / 跳过 {skippedChannels.length}）
                      </div>
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                        {activeChannels.map((ch) => (
                          <span key={`active-${ch}`} class="mg-badge mg-badge--entity">
                            {CHANNEL_LABELS[ch] ?? ch}
                          </span>
                        ))}
                        {skippedChannels.map((item) => (
                          <span
                            key={`skip-${item.channel}`}
                            class="mg-badge"
                            style={{ opacity: 0.72 }}
                            title={`跳过原因：${item.reason}`}
                          >
                            跳过:{CHANNEL_LABELS[item.channel] ?? item.channel} ({item.reason})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {lastRecall.budgetDiagnostics && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        预算裁剪诊断
                      </div>
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span
                          class={`mg-badge ${
                            lastRecall.budgetDiagnostics.reason === 'protected_over_budget'
                              ? 'mg-badge--loop'
                              : lastRecall.budgetDiagnostics.reason === 'within_budget'
                                ? 'mg-badge--success'
                                : ''
                          }`}
                        >
                          {BUDGET_REASON_LABELS[lastRecall.budgetDiagnostics.reason] ??
                            lastRecall.budgetDiagnostics.reason}
                        </span>
                        <span class="mg-hint mg-mono">
                          裁剪候选：{lastRecall.budgetDiagnostics.trimmedCount}
                          {lastRecall.budgetDiagnostics.protectedTrimmedIds.length > 0
                            ? ` · 保护项受限：${lastRecall.budgetDiagnostics.protectedTrimmedIds.length}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  )}

                  {excludedItems.length > 0 && (
                    <div class="mg-xray-query-sub">
                      <div class="mg-hint" style={{ marginBottom: '4px' }}>
                        时序 / 视角排除项（{excludedItems.length}）
                      </div>
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                        {excludedItems.slice(0, 8).map((item) => (
                          <span
                            key={`${item.nodeType}:${item.id}`}
                            class="mg-badge mg-badge--loop"
                            title={`${resolveName(item.id)} (${item.nodeType}:${item.id}) · ${item.reason}`}
                          >
                            {resolveName(item.id)} · {item.reason}
                          </span>
                        ))}
                        {excludedItems.length > 8 && (
                          <span class="mg-hint mg-mono">+{excludedItems.length - 8} 项</span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Seed Scores Table */}
              {!isNoTruncated && (
                <div>
                  <div class="mg-label" style={{ marginBottom: '6px' }}>
                    <span>
                      候选节点评分（Top {Math.min(14, lastRecall.seedScores.length)}）
                    </span>
                    <span class="mg-hint mg-mono">
                      BM25 / 向量{showAnchorCol ? ' / 锚点' : ''} / 融合 / PPR
                      {showFusionCol ? ' / RRF排位' : ''}
                      {showRerankCol ? ' / 重排' : ''}
                      {showDecisionCol ? ' / 决策顺位' : ''}
                    </span>
                  </div>
                  {lastRecall.seedScores.length === 0 ? (
                    <div class="mg-hint">
                      {isBridgeOnly
                        ? '已截断楼层均由连续桥覆盖，未触发远期检索'
                        : '暂无高于阈值的候选节点'}
                    </div>
                  ) : (
                    <div class="mg-xray-table-wrap">
                      <table class="mg-table">
                        <thead>
                          <tr>
                            <th>节点</th>
                            <th>类型</th>
                            <th>BM25</th>
                            <th>向量</th>
                            {showAnchorCol && <th>锚点</th>}
                            <th>融合</th>
                            <th>PPR</th>
                            {showFusionCol && <th>RRF / 通道排位</th>}
                            {showRerankCol && <th>重排</th>}
                            {showDecisionCol && <th>决策顺位</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {lastRecall.seedScores.slice(0, 14).map((row) => (
                            <tr key={row.nodeId}>
                              <td style={{ maxWidth: '210px' }}>
                                <div style={{ fontWeight: 500 }}>{resolveName(row.nodeId)}</div>
                                <div class="mg-mono mg-hint" style={{ fontSize: '10.5px' }}>
                                  {row.nodeId}
                                </div>
                              </td>
                              <td>
                                <span
                                  class={`mg-badge ${
                                    row.nodeType === 'entity'
                                      ? 'mg-badge--entity'
                                      : row.nodeType === 'event'
                                        ? 'mg-badge--event'
                                        : row.nodeType === 'chapter'
                                          ? 'mg-badge--loop'
                                          : ''
                                  }`}
                                >
                                  {row.nodeType}
                                </span>
                              </td>
                              <td class="mg-mono">{row.lexicalScore.toFixed(2)}</td>
                              <td class="mg-mono">
                                {lastRecall.usedEmbedding ? row.vectorScore.toFixed(2) : '—'}
                              </td>
                              {showAnchorCol && (
                                <td class="mg-mono" style={{ color: 'var(--mg-entity)' }}>
                                  {row.anchorScore !== undefined && row.anchorScore > 0
                                    ? row.anchorScore.toFixed(2)
                                    : '—'}
                                </td>
                              )}
                              <td class="mg-mono" style={{ fontWeight: 600 }}>
                                {row.fusedSeedScore.toFixed(2)}
                              </td>
                              <td
                                class="mg-mono"
                                style={{ color: 'var(--mg-event)', fontWeight: 600 }}
                              >
                                {row.pprScore.toFixed(3)}
                              </td>
                              {showFusionCol && (
                                <td class="mg-mono">
                                  <div>
                                    {row.fusionScore !== undefined
                                      ? row.fusionScore.toFixed(3)
                                      : '—'}
                                  </div>
                                  {row.channelRanks &&
                                    Object.keys(row.channelRanks).length > 0 && (
                                      <div class="mg-hint" style={{ fontSize: '10px' }}>
                                        {(
                                          Object.entries(row.channelRanks) as Array<
                                            [RecallChannelId, number]
                                          >
                                        )
                                          .sort((a, b) => a[1] - b[1])
                                          .slice(0, 3)
                                          .map(([ch, rank]) => `${CHANNEL_LABELS[ch] ?? ch}#${rank}`)
                                          .join(' · ')}
                                      </div>
                                    )}
                                </td>
                              )}
                              {showRerankCol && (
                                <td
                                  class="mg-mono"
                                  style={{ color: 'var(--mg-tom)', fontWeight: 600 }}
                                >
                                  {row.rerankScore !== undefined
                                    ? row.rerankScore.toFixed(3)
                                    : '—'}
                                </td>
                              )}
                              {showDecisionCol && (
                                <td
                                  class="mg-mono"
                                  style={{ color: 'var(--mg-success)', fontWeight: 600 }}
                                >
                                  {row.decisionRank !== undefined ? `#${row.decisionRank}` : '—'}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Highlighted Diffusion Paths */}
              {!isNoTruncated && (
                <div>
                  <div class="mg-label" style={{ marginBottom: '6px' }}>
                    <span>图谱关联与认知关联路径 ({lastRecall.highlightedPaths.length})</span>
                  </div>
                  {lastRecall.highlightedPaths.length === 0 ? (
                    <div class="mg-hint">本次召回未展开关联边</div>
                  ) : (
                    <div class="mg-col" style={{ gap: '6px' }}>
                      {lastRecall.highlightedPaths.slice(0, 16).map((p) => (
                        <div
                          key={p.edgeId}
                          class="mg-card"
                          style={{
                            padding: '7px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            flexWrap: 'wrap',
                            fontSize: '12px',
                          }}
                        >
                          <strong>{resolveName(p.fromId)}</strong>
                          <ArrowRight size={12} style={{ color: 'var(--mg-ink-muted)' }} />
                          <span
                            class={`mg-badge ${
                              TOM_GAP_EDGE_KINDS.has(p.kind) ? 'mg-badge--tom' : ''
                            }`}
                          >
                            {EDGE_KIND_LABELS[p.kind]}: {p.label}
                          </span>
                          <ArrowRight size={12} style={{ color: 'var(--mg-ink-muted)' }} />
                          <strong>{resolveName(p.toId)}</strong>
                          <span class="mg-mono mg-hint" style={{ marginLeft: 'auto' }}>
                            {p.score.toFixed(3)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Human Readable Interpretation */}
              {(!isNoTruncated || lastRecall.humanReadableSummary) && (
                <div>
                  <div class="mg-label" style={{ marginBottom: '6px' }}>
                    <span>可读摘要</span>
                  </div>
                  <div
                    class="mg-quote-block"
                    style={{
                      borderLeftColor: 'var(--mg-entity)',
                      whiteSpace: 'pre-wrap',
                      fontSize: '12.5px',
                    }}
                  >
                    {lastRecall.humanReadableSummary || '（暂无可读摘要）'}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Drawer 1: Wire Format v1 Raw Output */}
      <FocusDrawer
        open={activeDrawer === 'wire'}
        title="Wire Format v1 原始编码"
        subtitle="将实际注入正文 AI 上下文的精简结构化记忆文本。"
        headerBadge={
          usage ? (
            <span class="mg-badge mg-badge--entity mg-mono">
              {usage.totalUsed} / {usage.totalBudget} tokens
            </span>
          ) : undefined
        }
        width="lg"
        onClose={() => setActiveDrawer(null)}
        footer={
          <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--xray"
              disabled={!lastRecall}
              onClick={() => {
                setActiveDrawer(null);
                onInspectInAtlas();
              }}
            >
              <Zap size={13} />
              去星图 X 光高亮
            </button>
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--primary"
              disabled={!lastRecall?.wireText}
              onClick={handleCopyWire}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? '已复制 Wire' : '一键复制 Wire'}
            </button>
          </div>
        }
      >
        {!lastRecall ? (
          <div class="mg-hint">请先执行一次召回透视。</div>
        ) : isNoTruncated && !lastRecall.wireText ? (
          <div class="mg-alert mg-alert--warning">
            <Info
              size={15}
              style={{ flexShrink: 0, marginTop: '2px', color: 'var(--mg-warning)' }}
            />
            <div>
              当前共 <strong class="mg-mono">{lastRecall.truncationPlan.totalFloors}</strong>{' '}
              楼均在活跃发送窗内，未触发截断，无需注入历史记忆（可在「记忆规则」调整保留楼层数）。
            </div>
          </div>
        ) : (
          <pre class="mg-wire-pre">
            {lastRecall.wireText
              ? renderWireLines(lastRecall.wireText)
              : '（当前截断区间内无可注入的记忆编码）'}
          </pre>
        )}
      </FocusDrawer>

      {/* Drawer 2: Cognitive Stage & Living Covenants Briefing */}
      <FocusDrawer
        open={activeDrawer === 'stage'}
        title="本轮认知舞台与默契简报"
        subtitle="与召回并行的 chronoweave_stage 认知边界与默契契机简报。"
        headerBadge={
          lastStageBriefing ? (
            <span class="mg-badge mg-badge--entity mg-mono">
              {lastStageBriefing.estimatedTokens} / {settings?.covenant.injectTokenBudget ?? 480}t
            </span>
          ) : undefined
        }
        width="lg"
        onClose={() => setActiveDrawer(null)}
        footer={
          <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
            <div class="mg-row" style={{ gap: '6px' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={stageRefreshing || !chatId || !controller.previewCognitiveStage}
                onClick={() => void handleRefreshStage()}
              >
                {stageRefreshing ? <Loader2 size={13} class="mg-spin" /> : <Radio size={13} />}
                {stageRefreshing ? '刷新中…' : '刷新舞台预览'}
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={handleGoCovenantStage}
              >
                前往默契与舞台
                <ArrowRight size={13} />
              </button>
            </div>

            {lastStageBriefing?.promptText && (
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--primary"
                onClick={() => void handleCopyStage()}
              >
                {stageCopied ? <Check size={13} /> : <Copy size={13} />}
                {stageCopied ? '已复制' : '复制舞台原文'}
              </button>
            )}
          </div>
        }
      >
        {!lastStageBriefing ? (
          <div class="mg-card" style={{ padding: '24px 18px', textAlign: 'center' }}>
            <div class="mg-hint" style={{ marginBottom: '12px' }}>
              尚未生成本轮认知舞台快照。点击下方按钮即可预览与召回并行的{' '}
              <code>chronoweave_stage</code> 认知边界与默契契机简报。
            </div>
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--accent"
              disabled={stageRefreshing || !chatId || !controller.previewCognitiveStage}
              onClick={() => void handleRefreshStage()}
            >
              {stageRefreshing ? <Loader2 size={13} class="mg-spin" /> : <Radio size={13} />}
              {stageRefreshing ? '刷新中…' : '立即刷新舞台预览'}
            </button>
          </div>
        ) : (
          <div class="mg-col" style={{ gap: '12px' }}>
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <span class="mg-badge mg-mono">基准 #{lastStageBriefing.floorId}</span>
              <span class="mg-badge mg-badge--event">
                发言者：
                {lastStageBriefing.speakerEntityId
                  ? resolveName(lastStageBriefing.speakerEntityId)
                  : '自动推断'}
              </span>
              <span
                class={`mg-badge ${
                  lastStageBriefing.perspective.mode === 'character'
                    ? 'mg-badge--tom'
                    : 'mg-badge--entity'
                }`}
              >
                {lastStageBriefing.perspective.mode === 'character' ? '角色受限视角' : '全知视野'}
              </span>
              <span class="mg-badge">在场角色 {lastStageBriefing.onstageEntityIds.length}</span>
              <span class="mg-badge">认知边界 {lastStageBriefing.lanes.length}</span>
              <span class="mg-badge">结案校正 {lastStageBriefing.reconciledFacts.length}</span>
              <span class="mg-badge">到期伏笔 {lastStageBriefing.actionableLoops.length}</span>
              <span class="mg-badge">关系脉络 {lastStageBriefing.trajectories.length}</span>
            </div>

            {lastStageBriefing.opportunity && (
              <div class="mg-stage-opportunity-inline">
                <span class="mg-badge mg-badge--loop">
                  {COVENANT_OPPORTUNITY_MODE_LABELS[lastStageBriefing.opportunity.mode]}
                </span>
                <span style={{ fontSize: '12.5px' }}>
                  {lastStageBriefing.opportunity.directiveText}
                </span>
              </div>
            )}

            <div>
              <div class="mg-label" style={{ marginBottom: '6px' }}>
                <span>注入原文（chronoweave_stage）</span>
              </div>
              {lastStageBriefing.promptText ? (
                <pre class="mg-wire-pre">{renderWireLines(lastStageBriefing.promptText)}</pre>
              ) : (
                <div class="mg-hint">本轮认知舞台未产生需注入的文本。</div>
              )}
            </div>
          </div>
        )}
      </FocusDrawer>
    </div>
  );
}
