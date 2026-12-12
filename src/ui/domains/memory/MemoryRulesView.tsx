import {
  ChevronRight,
  Database,
  Filter,
  GitMerge,
  Scissors,
  Sparkles,
} from 'lucide-preact';
import { useMemo, useState } from 'preact/hooks';
import { detectMemoryMode, getMemoryModeLabel } from '../../../core/memoryMode';
import type {
  FloorChronicleItem,
  MemoGraphController,
  MemoGraphSettings,
  ProjectedGraph,
  TriggerMode,
  TruncationMode,
} from '../../../types';
import { SubViewFrame } from '../../components/SubViewFrame';
import { BudgetTriggerSection } from './BudgetTriggerSection';
import { ExtractionTriggerSection } from './ExtractionTriggerSection';
import { GovernanceSection } from './GovernanceSection';
import { RetrievalRulesSection } from './RetrievalRulesSection';
import { TagCleaningSection } from './TagCleaningSection';

export type MemoryRuleSegment = 'extraction' | 'budget' | 'retrieval' | 'tags' | 'governance';

interface MemoryRulesViewProps {
  chatId: string | null;
  settings: MemoGraphSettings;
  characterKey: string | null;
  characterName: string;
  chronicle: FloorChronicleItem[];
  projectedGraph: ProjectedGraph | null;
  controller: MemoGraphController;
  initialSegment?: MemoryRuleSegment;
}

const TRIGGER_LABELS: Record<TriggerMode, { label: string; badge: string; tone: string }> = {
  manual_qr: { label: '手动抽取', badge: '手动', tone: 'mg-badge--muted' },
  auto_async: { label: '自动抽取本楼层', badge: '自动·本楼', tone: 'mg-badge--entity' },
  auto_previous: { label: '自动抽取上楼层', badge: '自动·上楼', tone: 'mg-badge--success' },
};

const TRUNCATION_LABELS: Record<TruncationMode, string> = {
  regex: '受管正则',
  interceptor: '请求裁剪',
  disabled: '不主动截断',
};

const INJECT_POS_LABELS: Record<MemoGraphSettings['budget']['injectPosition'], string> = {
  in_chat: 'In-Chat',
  before_prompt: 'Before Prompt',
  after_prompt: 'After Prompt',
};

export function MemoryRulesView({
  chatId,
  settings,
  characterKey,
  characterName,
  chronicle,
  projectedGraph,
  controller,
  initialSegment,
}: MemoryRulesViewProps) {
  const [activeSubView, setActiveSubView] = useState<MemoryRuleSegment | null>(
    initialSegment ?? null,
  );

  const currentMemoryMode = useMemo(() => detectMemoryMode(settings), [settings]);
  const memoryModeLabel = getMemoryModeLabel(currentMemoryMode);

  const activeEnhancements = useMemo(() => {
    const items: string[] = [];
    if (
      settings.activeEmbeddingPresetId &&
      settings.embeddingPresets.some((p) => p.id === settings.activeEmbeddingPresetId)
    ) {
      items.push('Embedding');
    }
    if (
      settings.activeRerankPresetId &&
      settings.rerankPresets.some((p) => p.id === settings.activeRerankPresetId)
    ) {
      items.push('Rerank');
    }
    if (settings.retrieval.queryRewriteEnabled) items.push('Query 重写');
    if (settings.retrieval.decisionEnabled) items.push('Decision 裁判');
    return items;
  }, [settings]);

  const effectiveRulesSummary = useMemo(() => {
    const hasCharOverride = Boolean(
      characterKey && settings.characterRuleOverrides[characterKey],
    );
    const rules =
      hasCharOverride && characterKey
        ? settings.characterRuleOverrides[characterKey]
        : settings.tagRules;
    const enabledCount = rules.filter((r) => r.enabled).length;
    return {
      total: rules.length,
      enabled: enabledCount,
      hasCharOverride,
    };
  }, [characterKey, settings.characterRuleOverrides, settings.tagRules]);

  const triggerMeta = TRIGGER_LABELS[settings.trigger.mode] ?? TRIGGER_LABELS.manual_qr;

  if (activeSubView === 'extraction') {
    return (
      <SubViewFrame
        parentLabel="记忆规则"
        title="抽取与触发"
        subtitle="控制记忆抽取时机、用户楼层范围以及与 MVU 插件的协同等待。"
        badge={<span class={`mg-badge ${triggerMeta.tone}`}>{triggerMeta.label}</span>}
        onBack={() => setActiveSubView(null)}
      >
        <ExtractionTriggerSection settings={settings} controller={controller} />
      </SubViewFrame>
    );
  }

  if (activeSubView === 'budget') {
    return (
      <SubViewFrame
        parentLabel="记忆规则"
        title="截断与预算"
        subtitle="配置活跃发送窗截断方式、Token 注入预算与通道占比。"
        badge={
          <span class="mg-badge mg-badge--entity mg-mono">
            近 {settings.truncation.keepRecentFloors} 楼 · {settings.budget.totalTokens}t
          </span>
        }
        onBack={() => setActiveSubView(null)}
      >
        <BudgetTriggerSection settings={settings} controller={controller} />
      </SubViewFrame>
    );
  }

  if (activeSubView === 'retrieval') {
    return (
      <SubViewFrame
        parentLabel="记忆规则"
        title="检索模式"
        subtitle="一键切换召回模式，或在抽屉中配置向量、重排、重写与裁判增强模块。"
        badge={
          <span
            class={`mg-badge ${
              currentMemoryMode === 'custom' ? 'mg-badge--loop' : 'mg-badge--entity'
            }`}
          >
            {memoryModeLabel}
          </span>
        }
        onBack={() => setActiveSubView(null)}
      >
        <RetrievalRulesSection
          settings={settings}
          controller={controller}
          onGoModels={() => controller.setGeneralTab('models')}
        />
      </SubViewFrame>
    );
  }

  if (activeSubView === 'tags') {
    return (
      <SubViewFrame
        parentLabel="记忆规则"
        title="标签清洗"
        subtitle="抽取前剥离思维链、状态栏与 OOC 标签，只在副本中处理，绝不改动原聊天。"
        badge={
          <span class="mg-badge mg-badge--entity mg-mono">
            {effectiveRulesSummary.enabled}/{effectiveRulesSummary.total} 条生效
          </span>
        }
        onBack={() => setActiveSubView(null)}
      >
        <TagCleaningSection
          chatId={chatId}
          settings={settings}
          characterKey={characterKey}
          characterName={characterName}
          chronicle={chronicle}
          controller={controller}
        />
      </SubViewFrame>
    );
  }

  if (activeSubView === 'governance') {
    return (
      <SubViewFrame
        parentLabel="记忆规则"
        title="压缩与治理"
        subtitle="自动章节弧压缩、旧切片向量释放与图谱实体去重合并。"
        badge={
          <span class="mg-badge mg-mono">
            {projectedGraph ? `${projectedGraph.entities.size} 实体` : '图谱未加载'}
          </span>
        }
        onBack={() => setActiveSubView(null)}
      >
        <GovernanceSection
          settings={settings}
          projectedGraph={projectedGraph}
          controller={controller}
        />
      </SubViewFrame>
    );
  }

  const hubCards: ReadonlyArray<{
    id: MemoryRuleSegment;
    title: string;
    summary: string;
    badgeLabel: string;
    badgeCls: string;
    icon: ReturnType<typeof Sparkles>;
    accent: 'entity' | 'event' | 'loop' | 'tom' | 'success';
  }> = [
    {
      id: 'extraction',
      title: '抽取与触发',
      summary: `${triggerMeta.label} · ${
        settings.trigger.extractUserFloors ? '单抽用户楼' : '合抽用户楼'
      } · MVU 等待${settings.trigger.autoWaitMvu ? '开启' : '关闭'}`,
      badgeLabel: triggerMeta.badge,
      badgeCls: triggerMeta.tone,
      icon: <Sparkles size={18} />,
      accent: 'event',
    },
    {
      id: 'budget',
      title: '截断与预算',
      summary: `活跃窗保留近 ${settings.truncation.keepRecentFloors} 楼 · 总预算 ${settings.budget.totalTokens} tokens · ${
        INJECT_POS_LABELS[settings.budget.injectPosition]
      }`,
      badgeLabel: TRUNCATION_LABELS[settings.truncation.mode],
      badgeCls:
        settings.truncation.mode === 'disabled' ? 'mg-badge--muted' : 'mg-badge--entity',
      icon: <Scissors size={18} />,
      accent: 'entity',
    },
    {
      id: 'retrieval',
      title: '检索模式',
      summary:
        activeEnhancements.length > 0
          ? `已启用：${activeEnhancements.join(' · ')}`
          : '纯本地多通道检索 + 图谱扩散（零额外 API 延迟）',
      badgeLabel: memoryModeLabel,
      badgeCls: currentMemoryMode === 'custom' ? 'mg-badge--loop' : 'mg-badge--entity',
      icon: <Database size={18} />,
      accent: 'tom',
    },
    {
      id: 'tags',
      title: '标签清洗',
      summary: `${
        effectiveRulesSummary.hasCharOverride
          ? `角色「${characterName}」已启用专属覆盖`
          : '当前使用全局清洗规则'
      } · 共 ${effectiveRulesSummary.total} 条规则`,
      badgeLabel: `${effectiveRulesSummary.enabled} 条生效`,
      badgeCls: 'mg-badge--success',
      icon: <Filter size={18} />,
      accent: 'success',
    },
    {
      id: 'governance',
      title: '压缩与治理',
      summary: `自动章节弧${
        settings.compaction.autoChapterEnabled
          ? `（每 ${settings.compaction.autoChapterInterval} 楼）`
          : '未开启'
      } · 切片向量保留${
        settings.compaction.spanVectorKeepRecentFloors === 0
          ? '全部楼层'
          : `近 ${settings.compaction.spanVectorKeepRecentFloors} 楼`
      }`,
      badgeLabel: projectedGraph ? `${projectedGraph.entities.size} 实体` : '待加载',
      badgeCls: 'mg-badge',
      icon: <GitMerge size={18} />,
      accent: 'loop',
    },
  ];

  return (
    <div class="mg-page mg-page--narrow">
      <div class="mg-hub-intro">
        <div>
          <h2 class="mg-section-heading" style={{ marginBottom: '3px' }}>
            记忆规则中枢
          </h2>
          <p class="mg-hint" style={{ margin: 0 }}>
            按模块查看当前生效策略，点击任一卡片进入专注子界面细调。
          </p>
        </div>
      </div>

      <div class="mg-hub-grid" role="list" aria-label="记忆规则模块">
        {hubCards.map((card) => (
          <button
            key={card.id}
            type="button"
            role="listitem"
            class="mg-hub-card"
            onClick={() => setActiveSubView(card.id)}
          >
            <span class={`mg-hub-icon mg-hub-icon--${card.accent}`} aria-hidden="true">
              {card.icon}
            </span>

            <div class="mg-hub-card-main">
              <div class="mg-hub-card-top">
                <strong class="mg-hub-card-title">{card.title}</strong>
                <span class={`mg-badge ${card.badgeCls}`}>{card.badgeLabel}</span>
              </div>
              <p class="mg-hub-card-summary">{card.summary}</p>
            </div>

            <ChevronRight size={16} class="mg-hub-chevron" aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}
