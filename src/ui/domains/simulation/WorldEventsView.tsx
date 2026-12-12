import {
  AlertTriangle,
  Ban,
  Bookmark,
  ChevronRight,
  Clock,
  Edit3,
  Eye,
  FastForward,
  Loader2,
  Lock,
  Orbit,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  Unlock,
  X,
  Zap,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  CausalBeat,
  DirectorSeed,
  MemoGraphController,
  MemoGraphRuntimeState,
  SimulationItemPatch,
  SimulationItemStatus,
  SimulationVisibility,
  WorldEventClock,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import { SIM_STATUS_LABELS, SIM_VISIBILITY_LABELS } from '../../components/labels';
import { getSimulationRunAvailability, reportControllerError } from '../../runtimeGuards';
import {
  MistVeilBanner,
  PerspectiveToggle,
  StatusBadge,
  VisibilityBadge,
  VisibilityPicker,
  resolveEntityName,
  type SimPerspective,
} from './SimulationEmptyState';

interface WorldEventsViewProps {
  state: MemoGraphRuntimeState;
  controller: MemoGraphController;
  perspective: SimPerspective;
  onPerspectiveChange: (next: SimPerspective) => void;
}

type EventSelection =
  | { kind: 'event'; id: string }
  | { kind: 'beat'; id: string }
  | { kind: 'seed'; id: string };

const STATUS_FILTERS: ReadonlyArray<SimulationItemStatus | 'all'> = [
  'all',
  'active',
  'resolved',
  'diverged',
  'vetoed',
];

const VIS_FILTERS: ReadonlyArray<SimulationVisibility | 'all'> = [
  'all',
  'surfaced',
  'rumor',
  'latent',
];

export function WorldEventsView({
  state,
  controller,
  perspective,
  onPerspectiveChange,
}: WorldEventsViewProps) {
  const sim = state.projectedSimulation;
  const graph = state.projectedGraph;
  const simAvail = getSimulationRunAvailability(state);

  const [statusFilter, setStatusFilter] = useState<SimulationItemStatus | 'all'>('all');
  const [visFilter, setVisFilter] = useState<SimulationVisibility | 'all'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // FocusDrawer selection & editing state
  const [selection, setSelection] = useState<EventSelection | null>(null);
  const [isEditingDrawer, setIsEditingDrawer] = useState(false);

  // Event Clock editor state
  const [evTitle, setEvTitle] = useState('');
  const [evProgress, setEvProgress] = useState(0);
  const [evTrigger, setEvTrigger] = useState('');
  const [evSummary, setEvSummary] = useState('');
  const [evObservable, setEvObservable] = useState('');
  const eventEditBaselineRef = useRef<{
    id: string;
    title: string;
    progress: number;
    triggerCondition: string;
    summary: string;
    observableSummary: string;
  } | null>(null);

  // Causal Beat editor state
  const [beatSummary, setBeatSummary] = useState('');
  const [beatObservable, setBeatObservable] = useState('');
  const beatEditBaselineRef = useRef<{
    id: string;
    summary: string;
    observableSummary: string;
  } | null>(null);

  const chatIdRef = useRef(state.chatId);
  chatIdRef.current = state.chatId;
  const drawerSessionRef = useRef(0);

  const branchKey = (sim?.activeFloorSwipes ?? [])
    .map((entry) => `${entry.floorId}:${entry.swipeId}`)
    .join(',');

  const closeDrawer = () => {
    drawerSessionRef.current += 1;
    setSelection(null);
    setIsEditingDrawer(false);
    eventEditBaselineRef.current = null;
    beatEditBaselineRef.current = null;
    setConfirmDeleteKey(null);
  };

  useEffect(() => {
    closeDrawer();
    setActionError(null);
  }, [state.chatId]);

  useEffect(() => {
    drawerSessionRef.current += 1;
    setConfirmDeleteKey(null);
    setIsEditingDrawer(false);
    eventEditBaselineRef.current = null;
    beatEditBaselineRef.current = null;
  }, [branchKey]);

  const allEvents = useMemo(() => [...(sim?.eventClocks.values() ?? [])], [sim?.eventClocks]);
  const allBeats = useMemo(() => [...(sim?.causalBeats.values() ?? [])], [sim?.causalBeats]);
  const allSeeds = useMemo(() => {
    const order = { pending: 0, triggered: 1, cancelled: 2 };
    return [...(sim?.directorSeeds ?? [])].sort(
      (a, b) => order[a.status] - order[b.status] || (b.createdAt ?? 0) - (a.createdAt ?? 0),
    );
  }, [sim?.directorSeeds]);

  const selectedEvent = useMemo(
    () => (selection?.kind === 'event' ? sim?.eventClocks.get(selection.id) ?? null : null),
    [selection, sim?.eventClocks],
  );
  const selectedBeat = useMemo(
    () => (selection?.kind === 'beat' ? sim?.causalBeats.get(selection.id) ?? null : null),
    [selection, sim?.causalBeats],
  );
  const selectedSeed = useMemo(
    () =>
      selection?.kind === 'seed'
        ? allSeeds.find((seed) => seed.id === selection.id) ?? null
        : null,
    [selection, allSeeds],
  );

  // Perspective fog-of-war & existence guard for open drawer
  useEffect(() => {
    if (perspective === 'player') {
      setIsEditingDrawer(false);
      eventEditBaselineRef.current = null;
      beatEditBaselineRef.current = null;
    }
    if (!selection) return;
    if (selection.kind === 'event') {
      const target = sim?.eventClocks.get(selection.id);
      if (!target || (perspective === 'player' && target.visibility === 'latent')) {
        closeDrawer();
      }
    } else if (selection.kind === 'beat') {
      const target = sim?.causalBeats.get(selection.id);
      if (!target || (perspective === 'player' && target.visibility === 'latent')) {
        closeDrawer();
      }
    } else {
      const target = allSeeds.find((seed) => seed.id === selection.id);
      if (!target || (perspective === 'player' && target.visibility === 'latent')) {
        closeDrawer();
      }
    }
  }, [perspective, selection, sim?.eventClocks, sim?.causalBeats, allSeeds]);

  const statusOrder: Record<SimulationItemStatus, number> = {
    active: 0,
    diverged: 1,
    resolved: 2,
    vetoed: 3,
  };

  const filteredEvents = useMemo(() => {
    const matched = allEvents.filter(
      (item) =>
        (statusFilter === 'all' || item.status === statusFilter) &&
        (visFilter === 'all' || item.visibility === visFilter),
    );
    const visible =
      perspective === 'god' ? matched : matched.filter((item) => item.visibility !== 'latent');
    const hiddenLatent = matched.length - visible.length;
    visible.sort(
      (a, b) =>
        statusOrder[a.status] - statusOrder[b.status] ||
        b.progress - a.progress ||
        a.id.localeCompare(b.id),
    );
    return { visible, hiddenLatent };
  }, [allEvents, statusFilter, visFilter, perspective]);

  const filteredBeats = useMemo(() => {
    const matched = allBeats.filter(
      (item) =>
        (statusFilter === 'all' || item.status === statusFilter) &&
        (visFilter === 'all' || item.visibility === visFilter),
    );
    const visible =
      perspective === 'god' ? matched : matched.filter((item) => item.visibility !== 'latent');
    const hiddenLatent = matched.length - visible.length;
    visible.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.id.localeCompare(b.id));
    return { visible, hiddenLatent };
  }, [allBeats, statusFilter, visFilter, perspective]);

  const filteredSeeds = useMemo(() => {
    const matched = allSeeds.filter((seed) => visFilter === 'all' || seed.visibility === visFilter);
    const visible =
      perspective === 'god' ? matched : matched.filter((seed) => seed.visibility !== 'latent');
    const hiddenLatent = matched.length - visible.length;
    return { visible, hiddenLatent };
  }, [allSeeds, visFilter, perspective]);

  const runAction = async (id: string, fn: () => Promise<void>) => {
    const startedChatId = state.chatId;
    const startedSession = drawerSessionRef.current;
    setBusyId(id);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      if (chatIdRef.current === startedChatId && drawerSessionRef.current === startedSession) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyId((current) => (current === id ? null : current));
    }
  };

  const resolveLoopLabel = (loopId?: string): string | null => {
    if (!loopId || !graph) return null;
    for (const ev of graph.events.values()) {
      if (ev.openLoop?.id === loopId || ev.id === loopId) {
        return ev.openLoop?.description || ev.atom;
      }
    }
    return loopId;
  };

  const resolveSourceEvents = (ids?: string[]): Array<{ id: string; label: string }> => {
    if (!ids?.length) return [];
    return ids.map((id) => {
      const ev = graph?.events.get(id);
      return {
        id,
        label: ev ? `#${ev.floorId} ${ev.atom}` : id,
      };
    });
  };

  const resolveDependencyEdges = (edgeIds?: string[]): string[] => {
    if (!edgeIds?.length) return [];
    return edgeIds.map((edgeId) => {
      const edge = graph?.edges.get(edgeId);
      if (!edge) return edgeId;
      return `${resolveEntityName(graph, edge.fromId)} · ${edge.label} → ${resolveEntityName(graph, edge.toId)}`;
    });
  };

  const openEventDrawer = (item: WorldEventClock) => {
    drawerSessionRef.current += 1;
    setSelection({ kind: 'event', id: item.id });
    setIsEditingDrawer(false);
    setConfirmDeleteKey(null);
    eventEditBaselineRef.current = null;
  };

  const openBeatDrawer = (item: CausalBeat) => {
    drawerSessionRef.current += 1;
    setSelection({ kind: 'beat', id: item.id });
    setIsEditingDrawer(false);
    setConfirmDeleteKey(null);
    beatEditBaselineRef.current = null;
  };

  const openSeedDrawer = (seed: DirectorSeed) => {
    drawerSessionRef.current += 1;
    setSelection({ kind: 'seed', id: seed.id });
    setIsEditingDrawer(false);
    setConfirmDeleteKey(null);
  };

  const beginEditEvent = (item: WorldEventClock) => {
    if (perspective !== 'god') return;
    const initialProgress = Math.max(0, Math.min(100, Math.round(item.progress)));
    eventEditBaselineRef.current = {
      id: item.id,
      title: item.title,
      progress: initialProgress,
      triggerCondition: item.triggerCondition ?? '',
      summary: item.summary,
      observableSummary: item.observableSummary ?? '',
    };
    setEvTitle(item.title);
    setEvProgress(initialProgress);
    setEvTrigger(item.triggerCondition ?? '');
    setEvSummary(item.summary);
    setEvObservable(item.observableSummary ?? '');
    setIsEditingDrawer(true);
  };

  const saveEvent = async (item: WorldEventClock) => {
    const base =
      eventEditBaselineRef.current?.id === item.id
        ? eventEditBaselineRef.current
        : {
            id: item.id,
            title: item.title,
            progress: Math.max(0, Math.min(100, Math.round(item.progress))),
            triggerCondition: item.triggerCondition ?? '',
            summary: item.summary,
            observableSummary: item.observableSummary ?? '',
          };
    const nextTitle = evTitle.trim() || base.title;
    const nextProgress = Math.max(0, Math.min(100, Math.round(evProgress)));
    const nextTrigger = evTrigger.trim();
    const nextSummary = evSummary.trim() || base.summary;
    const nextObservable = evObservable.trim();
    const patch: SimulationItemPatch = {};
    if (nextTitle !== base.title.trim()) patch.title = nextTitle;
    if (nextProgress !== base.progress) patch.progress = nextProgress;
    if (nextTrigger !== base.triggerCondition.trim()) patch.triggerCondition = nextTrigger;
    if (nextSummary !== base.summary.trim()) patch.summary = nextSummary;
    if (nextObservable !== base.observableSummary.trim()) patch.observableSummary = nextObservable;

    if (Object.keys(patch).length === 0) {
      setIsEditingDrawer(false);
      return;
    }

    const opChatId = state.chatId;
    const opSession = drawerSessionRef.current;
    await runAction(item.id, async () => {
      await controller.applySimulationOverride({
        type: 'edit',
        group: 'eventClocks',
        id: item.id,
        patch,
      });
      if (chatIdRef.current === opChatId && drawerSessionRef.current === opSession) {
        setIsEditingDrawer(false);
      }
    });
  };

  const advanceEventProgress = (item: WorldEventClock, delta: number) => {
    if (perspective !== 'god') return;
    const nextProgress = Math.max(0, Math.min(100, Math.round(item.progress + delta)));
    if (nextProgress === Math.round(item.progress)) return;
    void runAction(item.id, () =>
      controller.applySimulationOverride({
        type: 'edit',
        group: 'eventClocks',
        id: item.id,
        patch: { progress: nextProgress },
      }),
    );
  };

  const beginEditBeat = (item: CausalBeat) => {
    if (perspective !== 'god') return;
    beatEditBaselineRef.current = {
      id: item.id,
      summary: item.summary,
      observableSummary: item.observableSummary ?? '',
    };
    setBeatSummary(item.summary);
    setBeatObservable(item.observableSummary ?? '');
    setIsEditingDrawer(true);
  };

  const saveBeat = async (item: CausalBeat) => {
    const base =
      beatEditBaselineRef.current?.id === item.id
        ? beatEditBaselineRef.current
        : {
            id: item.id,
            summary: item.summary,
            observableSummary: item.observableSummary ?? '',
          };
    const nextSummary = beatSummary.trim() || base.summary;
    const nextObservable = beatObservable.trim();
    const patch: SimulationItemPatch = {};
    if (nextSummary !== base.summary.trim()) patch.summary = nextSummary;
    if (nextObservable !== base.observableSummary.trim()) patch.observableSummary = nextObservable;

    if (Object.keys(patch).length === 0) {
      setIsEditingDrawer(false);
      return;
    }

    const opChatId = state.chatId;
    const opSession = drawerSessionRef.current;
    await runAction(item.id, async () => {
      await controller.applySimulationOverride({
        type: 'edit',
        group: 'causalBeats',
        id: item.id,
        patch,
      });
      if (chatIdRef.current === opChatId && drawerSessionRef.current === opSession) {
        setIsEditingDrawer(false);
      }
    });
  };

  const handleDelete = (group: 'eventClocks' | 'causalBeats', id: string) => {
    const opChatId = state.chatId;
    const opSession = drawerSessionRef.current;
    void runAction(id, async () => {
      await controller.applySimulationOverride({ type: 'delete', group, id });
      if (chatIdRef.current !== opChatId || drawerSessionRef.current !== opSession) return;
      closeDrawer();
    });
  };

  const handleCancelSeed = (seed: DirectorSeed) => {
    void runAction(seed.id, () =>
      controller.applySimulationOverride({ type: 'cancelSeed', id: seed.id }),
    );
  };

  const handleAdvanceSeedViaRipple = () => {
    if (!simAvail.canRunSim) return;
    void controller.runSimulationStep({ mode: 'ripple' }).catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    });
  };

  const totalHiddenLatent =
    filteredEvents.hiddenLatent + filteredBeats.hiddenLatent + filteredSeeds.hiddenLatent;

  const activeSimItem = selectedEvent ?? selectedBeat;
  const activeSimGroup: 'eventClocks' | 'causalBeats' | null = selectedEvent
    ? 'eventClocks'
    : selectedBeat
      ? 'causalBeats'
      : null;
  const drawerBusy = selection ? busyId === selection.id : false;
  const drawerDeleteKey =
    activeSimItem && activeSimGroup
      ? `${state.chatId ?? ''}:${branchKey}:${activeSimGroup}:${activeSimItem.id}`
      : '';

  return (
    <div class="mg-page mg-page--narrow">
      {/* Filters + Perspective Toggle */}
      <div class="mg-sim-filter-bar mg-sim-filter-bar--stacked">
        <div class="mg-sim-filter-groups">
          <div class="mg-sim-filter-row">
            {STATUS_FILTERS.map((st) => (
              <button
                key={st}
                type="button"
                class={`mg-chip ${statusFilter === st ? 'mg-chip--active' : ''}`}
                onClick={() => setStatusFilter(st)}
              >
                {st === 'all' ? '全部状态' : SIM_STATUS_LABELS[st]}
              </button>
            ))}
          </div>
          <div class="mg-sim-filter-row">
            {VIS_FILTERS.map((vis) => (
              <button
                key={vis}
                type="button"
                class={`mg-chip ${
                  visFilter === vis
                    ? vis === 'latent'
                      ? 'mg-chip--tom-active'
                      : 'mg-chip--active'
                    : ''
                }`}
                onClick={() => setVisFilter(vis)}
              >
                {vis === 'all' ? '全部可见度' : SIM_VISIBILITY_LABELS[vis]}
              </button>
            ))}
          </div>
        </div>

        <PerspectiveToggle value={perspective} onChange={onPerspectiveChange} />
      </div>

      {actionError && (
        <div class="mg-alert mg-alert--danger" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {/* Section A: Dynamic Event Clocks (Compact Summary Cards) */}
      <section class="mg-col" style={{ gap: '10px' }}>
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '6px 12px' }}>
          <div class="mg-row" style={{ gap: '7px' }}>
            <Clock size={15} style={{ color: 'var(--mg-event)' }} />
            <h2 class="mg-section-heading" style={{ margin: 0, fontSize: '15px' }}>
              动态事件钟
            </h2>
            <span class="mg-badge mg-mono">{filteredEvents.visible.length}</span>
          </div>
          <span class="mg-hint">进度接近 100% 时酝酿爆发 · 点击卡片查看完整依赖与编辑</span>
        </div>

        {filteredEvents.visible.length === 0 ? (
          <div class="mg-card mg-sim-empty-inline" style={{ padding: '24px 18px' }}>
            <Clock size={18} style={{ color: 'var(--mg-ink-faint)' }} />
            <div>
              {allEvents.length === 0
                ? '目前没有正在推进的动态事件钟。'
                : filteredEvents.hiddenLatent > 0
                  ? '该筛选下的事件钟目前都藏在幕后暗流中。'
                  : '当前筛选下没有匹配的事件钟。'}
            </div>
          </div>
        ) : (
          <div class="mg-sim-card-grid">
            {filteredEvents.visible.map((item) => {
              const isVetoed = item.status === 'vetoed';
              const clampedProgress = Math.max(0, Math.min(100, Math.round(item.progress)));
              const teaser =
                perspective === 'god'
                  ? item.summary
                  : item.observableSummary?.trim() ||
                    '空气中隐约透着山雨欲来的气息，细节尚不清晰。';

              return (
                <article
                  key={item.id}
                  class={`mg-card mg-sim-summary-card ${isVetoed ? 'mg-sim-card--vetoed' : ''}`}
                  onClick={() => openEventDrawer(item)}
                >
                  <div class="mg-sim-summary-head">
                    <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                      <strong class="mg-serif mg-sim-card-title">{item.title}</strong>
                      <VisibilityBadge visibility={item.visibility} />
                      <StatusBadge status={item.status} />
                      {perspective === 'god' && item.status === 'diverged' && (
                        <span class="mg-badge mg-badge--warning">
                          <AlertTriangle size={10} />
                          前提冲突
                        </span>
                      )}
                      {item.locked && (
                        <span class="mg-badge mg-badge--loop">
                          <Lock size={10} />
                          锁定
                        </span>
                      )}
                    </div>
                    <span class="mg-mono mg-event-pct">{clampedProgress}%</span>
                  </div>

                  <div class="mg-clock-bar" aria-label={`事件进度 ${clampedProgress}%`}>
                    <div
                      class={`mg-clock-bar-fill ${
                        clampedProgress >= 80 ? 'mg-clock-bar-fill--imminent' : ''
                      }`}
                      style={{ width: `${clampedProgress}%` }}
                    />
                    <span class="mg-clock-tick" style={{ left: '25%' }} />
                    <span class="mg-clock-tick" style={{ left: '50%' }} />
                    <span class="mg-clock-tick" style={{ left: '75%' }} />
                  </div>

                  <div class="mg-sim-summary-body">
                    <p class="mg-sim-summary mg-line-clamp-2">{teaser}</p>
                  </div>

                  <div class="mg-sim-summary-footer">
                    <div class="mg-row mg-hint mg-mono" style={{ gap: '8px', flexWrap: 'wrap' }}>
                      {item.source && <span>#{item.source.floorId}</span>}
                      {perspective === 'god' && item.linkedOpenLoopId && <span>关联伏笔</span>}
                      {item.involvedEntityIds.length > 0 && (
                        <span>{item.involvedEntityIds.length} 相关实体</span>
                      )}
                    </div>

                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        openEventDrawer(item);
                      }}
                    >
                      详情 / 编辑
                      <ChevronRight size={12} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Section B: Causal Beats (Compact Summary Cards) */}
      <section class="mg-col" style={{ gap: '10px' }}>
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '6px 12px' }}>
          <div class="mg-row" style={{ gap: '7px' }}>
            <Zap size={15} style={{ color: 'var(--mg-loop)' }} />
            <h2 class="mg-section-heading" style={{ margin: 0, fontSize: '15px' }}>
              因果涟漪
            </h2>
            <span class="mg-badge mg-mono">{filteredBeats.visible.length}</span>
          </div>
          <span class="mg-hint">由既定事实荡开的后续连锁影响</span>
        </div>

        {filteredBeats.visible.length === 0 ? (
          <div class="mg-card mg-sim-empty-inline" style={{ padding: '24px 18px' }}>
            <Sparkles size={18} style={{ color: 'var(--mg-ink-faint)' }} />
            <div>
              {allBeats.length === 0
                ? '目前还没有记录到因果涟漪。'
                : filteredBeats.hiddenLatent > 0
                  ? '该筛选下的因果涟漪暂未公开。'
                  : '当前筛选下没有匹配的因果涟漪。'}
            </div>
          </div>
        ) : (
          <div class="mg-sim-card-grid">
            {filteredBeats.visible.map((item) => {
              const isVetoed = item.status === 'vetoed';
              const sources = resolveSourceEvents(item.causeEventIds ?? item.sourceEventIds);
              const teaser =
                perspective === 'god'
                  ? item.summary
                  : item.observableSummary?.trim() || '细微余波正在蔓延，暂未完全显现。';

              return (
                <article
                  key={item.id}
                  class={`mg-card mg-sim-summary-card ${isVetoed ? 'mg-sim-card--vetoed' : ''}`}
                  onClick={() => openBeatDrawer(item)}
                >
                  <div class="mg-sim-summary-head">
                    <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                      <VisibilityBadge visibility={item.visibility} />
                      <StatusBadge status={item.status} />
                      {perspective === 'god' && item.status === 'diverged' && (
                        <span class="mg-badge mg-badge--warning">
                          <AlertTriangle size={10} />
                          前提冲突
                        </span>
                      )}
                      {item.locked && (
                        <span class="mg-badge mg-badge--loop">
                          <Lock size={10} />
                          锁定
                        </span>
                      )}
                    </div>
                    {item.source && <span class="mg-hint mg-mono">#{item.source.floorId}</span>}
                  </div>

                  <div class="mg-sim-summary-body">
                    <p class="mg-sim-summary mg-line-clamp-2">{teaser}</p>
                  </div>

                  <div class="mg-sim-summary-footer">
                    <div class="mg-row mg-hint" style={{ gap: '6px', minWidth: 0, flex: 1 }}>
                      {perspective === 'god' && sources.length > 0 ? (
                        <span class="mg-truncate" style={{ fontSize: '11.5px' }}>
                          起因：{sources[0].label}
                          {sources.length > 1 ? ` 等 ${sources.length} 项` : ''}
                        </span>
                      ) : (
                        <span style={{ fontSize: '11.5px' }}>
                          {item.involvedEntityIds.length > 0
                            ? `${item.involvedEntityIds.length} 相关实体`
                            : perspective === 'god'
                              ? '幕后连锁余波'
                              : '外部余波'}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        openBeatDrawer(item);
                      }}
                    >
                      详情 / 编辑
                      <ChevronRight size={12} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Section C: Director Seeds (因果种子 / 天命指令) */}
      {allSeeds.length > 0 && (
        <section class="mg-col" style={{ gap: '10px' }}>
          <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '6px 12px' }}>
            <div class="mg-row" style={{ gap: '7px' }}>
              <Send size={14} style={{ color: 'var(--mg-entity)' }} />
              <h2 class="mg-section-heading" style={{ margin: 0, fontSize: '15px' }}>
                因果种子（天命指令）
              </h2>
              <span class="mg-badge mg-mono">{filteredSeeds.visible.length}</span>
            </div>
            <span class="mg-hint">点击查看种子详情、触发推演推进或取消待触发种子</span>
          </div>

          {filteredSeeds.visible.length === 0 ? (
            <div class="mg-card mg-sim-empty-inline" style={{ padding: '20px 16px' }}>
              <span>当前筛选下的因果种子藏在迷雾中。</span>
            </div>
          ) : (
            <div class="mg-sim-card-grid">
              {filteredSeeds.visible.map((seed) => {
                const isPending = seed.status === 'pending';
                const statusBadge = isPending
                  ? { label: '待触发', cls: 'mg-badge--loop' }
                  : seed.status === 'triggered'
                    ? { label: '已融入推演', cls: 'mg-badge--success' }
                    : { label: '已取消', cls: 'mg-badge--muted' };

                return (
                  <article
                    key={seed.id}
                    class={`mg-card mg-sim-summary-card ${
                      seed.status === 'cancelled' ? 'mg-sim-card--vetoed' : ''
                    }`}
                    onClick={() => openSeedDrawer(seed)}
                  >
                    <div class="mg-sim-summary-head">
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span class={`mg-badge ${statusBadge.cls}`}>{statusBadge.label}</span>
                        <VisibilityBadge visibility={seed.visibility} />
                      </div>
                      {seed.source && <span class="mg-hint mg-mono">#{seed.source.floorId}</span>}
                    </div>

                    <div class="mg-sim-summary-body">
                      <p class="mg-sim-summary mg-line-clamp-2">{seed.instruction}</p>
                    </div>

                    <div class="mg-sim-summary-footer">
                      <span class="mg-hint" style={{ fontSize: '11.5px' }}>
                        {seed.involvedEntityIds.length > 0
                          ? `关联 ${seed.involvedEntityIds.map((id) => resolveEntityName(graph, id)).slice(0, 2).join('、')}`
                          : '全局方向种子'}
                      </span>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          openSeedDrawer(seed);
                        }}
                      >
                        详情
                        <ChevronRight size={12} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {perspective === 'player' && (
        <MistVeilBanner
          count={totalHiddenLatent}
          label="幕后事件、因果涟漪与种子"
          onSwitchGod={() => onPerspectiveChange('god')}
        />
      )}

      {/* Detail & Edit FocusDrawer (Event Clock / Causal Beat / Director Seed) */}
      <FocusDrawer
        open={Boolean(selectedEvent || selectedBeat || selectedSeed)}
        title={
          selectedEvent
            ? selectedEvent.title
            : selectedBeat
              ? '因果涟漪详情'
              : selectedSeed
                ? '因果种子详情'
                : '条目详情'
        }
        subtitle={
          selectedEvent
            ? `动态事件钟 · 进度 ${Math.max(0, Math.min(100, Math.round(selectedEvent.progress)))}%${
                selectedEvent.source ? ` · 来源 #${selectedEvent.source.floorId}` : ''
              }`
            : selectedBeat
              ? `因果涟漪${selectedBeat.source ? ` · 来源 #${selectedBeat.source.floorId}` : ''}`
              : selectedSeed
                ? `天命指令${selectedSeed.source ? ` · 创建于 #${selectedSeed.source.floorId}` : ''}`
                : undefined
        }
        width="md"
        headerBadge={
          activeSimItem ? (
            <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
              <VisibilityBadge visibility={activeSimItem.visibility} />
              <StatusBadge status={activeSimItem.status} />
              {activeSimItem.locked && (
                <span class="mg-badge mg-badge--loop">
                  <Lock size={10} />
                  已锁定
                </span>
              )}
            </div>
          ) : selectedSeed ? (
            <div class="mg-row" style={{ gap: '5px' }}>
              <span
                class={`mg-badge ${
                  selectedSeed.status === 'pending'
                    ? 'mg-badge--loop'
                    : selectedSeed.status === 'triggered'
                      ? 'mg-badge--success'
                      : 'mg-badge--muted'
                }`}
              >
                {selectedSeed.status === 'pending'
                  ? '待触发'
                  : selectedSeed.status === 'triggered'
                    ? '已融入推演'
                    : '已取消'}
              </span>
              <VisibilityBadge visibility={selectedSeed.visibility} />
            </div>
          ) : undefined
        }
        onClose={closeDrawer}
        footer={
          activeSimItem && activeSimGroup ? (
            isEditingDrawer && perspective === 'god' ? (
              <>
                <span class="mg-hint">保存后会写入当前分支手动覆盖</span>
                <div class="mg-row" style={{ gap: '8px' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm"
                    disabled={drawerBusy}
                    onClick={() => setIsEditingDrawer(false)}
                  >
                    <X size={13} />
                    取消
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm mg-btn--primary"
                    disabled={drawerBusy}
                    onClick={() =>
                      void (selectedEvent ? saveEvent(selectedEvent) : saveBeat(selectedBeat!))
                    }
                  >
                    <Save size={13} />
                    保存
                  </button>
                </div>
              </>
            ) : (
              <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
                <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                  {perspective === 'god' ? (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--primary"
                      disabled={drawerBusy}
                      onClick={() =>
                        selectedEvent ? beginEditEvent(selectedEvent) : beginEditBeat(selectedBeat!)
                      }
                    >
                      <Edit3 size={11} />
                      编辑
                    </button>
                  ) : (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      onClick={() => onPerspectiveChange('god')}
                    >
                      <Eye size={11} />
                      切至上帝视角编辑
                    </button>
                  )}

                  <button
                    type="button"
                    class={`mg-btn mg-btn--xs ${activeSimItem.locked ? 'mg-btn--xray' : ''}`}
                    disabled={drawerBusy}
                    onClick={() =>
                      void runAction(activeSimItem.id, () =>
                        controller.applySimulationOverride({
                          type: 'lock',
                          group: activeSimGroup,
                          id: activeSimItem.id,
                          locked: !activeSimItem.locked,
                        }),
                      )
                    }
                  >
                    {activeSimItem.locked ? <Lock size={11} /> : <Unlock size={11} />}
                    {activeSimItem.locked ? '解锁' : '锁定'}
                  </button>

                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={drawerBusy}
                    onClick={() =>
                      void runAction(activeSimItem.id, () =>
                        controller.applySimulationOverride({
                          type: 'veto',
                          group: activeSimGroup,
                          id: activeSimItem.id,
                          vetoed: activeSimItem.status !== 'vetoed',
                        }),
                      )
                    }
                  >
                    {activeSimItem.status === 'vetoed' ? (
                      <RotateCcw size={11} />
                    ) : (
                      <Ban size={11} />
                    )}
                    {activeSimItem.status === 'vetoed' ? '恢复' : '否决'}
                  </button>
                </div>

                {confirmDeleteKey === drawerDeleteKey ? (
                  <div class="mg-row" style={{ gap: '5px' }}>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--danger"
                      disabled={drawerBusy}
                      onClick={() => handleDelete(activeSimGroup, activeSimItem.id)}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--ghost"
                      disabled={drawerBusy}
                      onClick={() => setConfirmDeleteKey(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    disabled={drawerBusy}
                    onClick={() => setConfirmDeleteKey(drawerDeleteKey)}
                  >
                    <Trash2 size={11} />
                    删除
                  </button>
                )}
              </div>
            )
          ) : selectedSeed && selectedSeed.status === 'pending' ? (
            <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn mg-btn--xs mg-btn--danger"
                disabled={drawerBusy}
                onClick={() => handleCancelSeed(selectedSeed)}
              >
                {drawerBusy ? <Loader2 size={11} class="mg-spin" /> : <X size={11} />}
                取消该种子
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--xs mg-btn--accent"
                disabled={!simAvail.canRunSim}
                title={simAvail.disabledReason ?? '立即推演一拍以推进该种子'}
                onClick={handleAdvanceSeedViaRipple}
              >
                <Orbit size={11} />
                推演一拍推进
              </button>
            </div>
          ) : undefined
        }
      >
        {/* Drawer Content: Event Clock or Causal Beat */}
        {activeSimItem && activeSimGroup && (
          <div class="mg-col" style={{ gap: '16px' }}>
            {/* Visibility Picker */}
            <div class="mg-drawer-section">
              <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <span class="mg-drawer-section-title" style={{ margin: 0 }}>
                  迷雾可见度
                </span>
                <VisibilityPicker
                  value={activeSimItem.visibility}
                  disabled={drawerBusy}
                  onChange={(vis) =>
                    void runAction(activeSimItem.id, () =>
                      controller.applySimulationOverride({
                        type: 'visibility',
                        group: activeSimGroup,
                        id: activeSimItem.id,
                        visibility: vis,
                      }),
                    )
                  }
                />
              </div>
            </div>

            {/* Conflict Warning for Diverged Status (God view only) */}
            {perspective === 'god' && activeSimItem.status === 'diverged' && (
              <div class="mg-alert mg-alert--warning">
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>
                  该条目的前置事实或状态边已在正文剧情中失效或改变，当前处于「已偏离」状态。可查看下方依赖事实并决定编辑修正、否决或删除。
                </span>
              </div>
            )}

            {/* Event Clock Progress Bar + Quick Advance */}
            {selectedEvent && !isEditingDrawer && (
              <div class="mg-drawer-section">
                <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                  <span class="mg-drawer-section-title" style={{ margin: 0 }}>
                    事件钟进度
                  </span>
                  <div class="mg-row" style={{ gap: '6px' }}>
                    <span class="mg-mono mg-event-pct">
                      {Math.max(0, Math.min(100, Math.round(selectedEvent.progress)))}%
                    </span>
                    {perspective === 'god' && selectedEvent.progress < 100 && (
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        disabled={drawerBusy}
                        onClick={() => advanceEventProgress(selectedEvent, 20)}
                      >
                        <FastForward size={11} />
                        推进 +20%
                      </button>
                    )}
                  </div>
                </div>
                <div class="mg-clock-bar">
                  <div
                    class={`mg-clock-bar-fill ${
                      selectedEvent.progress >= 80 ? 'mg-clock-bar-fill--imminent' : ''
                    }`}
                    style={{
                      width: `${Math.max(0, Math.min(100, Math.round(selectedEvent.progress)))}%`,
                    }}
                  />
                  <span class="mg-clock-tick" style={{ left: '25%' }} />
                  <span class="mg-clock-tick" style={{ left: '50%' }} />
                  <span class="mg-clock-tick" style={{ left: '75%' }} />
                </div>
              </div>
            )}

            {/* Edit Form OR Readout */}
            {isEditingDrawer && perspective === 'god' ? (
              selectedEvent ? (
                <fieldset
                  disabled={drawerBusy}
                  class="mg-col"
                  style={{ border: 0, margin: 0, padding: 0, gap: '12px', minWidth: 0 }}
                >
                  <div class="mg-field">
                    <label class="mg-label">事件标题</label>
                    <input
                      type="text"
                      class="mg-input"
                      value={evTitle}
                      onInput={(e) => setEvTitle((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">
                      <span>推进进度</span>
                      <span class="mg-mono" style={{ fontWeight: 700 }}>
                        {evProgress}%
                      </span>
                    </label>
                    <div class="mg-row">
                      <input
                        type="range"
                        class="mg-range"
                        min={0}
                        max={100}
                        step={5}
                        value={evProgress}
                        onInput={(e) => setEvProgress(Number((e.target as HTMLInputElement).value))}
                      />
                      <input
                        type="number"
                        class="mg-input mg-mono"
                        style={{ width: '74px' }}
                        min={0}
                        max={100}
                        value={evProgress}
                        onInput={(e) =>
                          setEvProgress(
                            Math.max(
                              0,
                              Math.min(100, Number((e.target as HTMLInputElement).value) || 0),
                            ),
                          )
                        }
                      />
                    </div>
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">触发条件（上帝视角）</label>
                    <input
                      type="text"
                      class="mg-input"
                      placeholder="可选：满足什么局势后彻底引爆…"
                      value={evTrigger}
                      onInput={(e) => setEvTrigger((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">内部综述（上帝视角）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={evSummary}
                      onInput={(e) => setEvSummary((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">外部风声与迹象（可注入正文）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={evObservable}
                      onInput={(e) => setEvObservable((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                </fieldset>
              ) : (
                <fieldset
                  disabled={drawerBusy}
                  class="mg-col"
                  style={{ border: 0, margin: 0, padding: 0, gap: '12px', minWidth: 0 }}
                >
                  <div class="mg-field">
                    <label class="mg-label">因果综述（上帝视角）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={beatSummary}
                      onInput={(e) => setBeatSummary((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">外部可感知迹象（可注入正文）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={beatObservable}
                      onInput={(e) => setBeatObservable((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                </fieldset>
              )
            ) : (
              <>
                {perspective === 'god' ? (
                  <div class="mg-drawer-section">
                    <div class="mg-drawer-section-title">
                      {selectedEvent ? '幕后局势与触发条件' : '因果后果细节'}
                    </div>
                    <p class="mg-sim-summary" style={{ color: 'var(--mg-ink)' }}>
                      {activeSimItem.summary}
                    </p>
                    {selectedEvent?.triggerCondition && (
                      <div class="mg-sim-kv">
                        <span class="mg-sim-kv-label">触发条件</span>
                        <span class="mg-sim-kv-val">{selectedEvent.triggerCondition}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div class="mg-alert mg-alert--info">
                    <span>
                      当前为玩家迷雾视角，幕后成因与触发条件已隐藏，因果来源与依赖前提仅在上帝视角可见。切至上帝视角可查看全部推演细节并编辑。
                    </span>
                  </div>
                )}

                <div class="mg-drawer-section">
                  <div class="mg-drawer-section-title">
                    {selectedEvent ? '外部风声与迹象' : '外部可感知余波'}
                  </div>
                  <div class="mg-sim-observable">
                    <span class="mg-sim-observable-tag">
                      {selectedEvent ? '外部风声' : '外部迹象'}
                    </span>
                    <span>
                      {activeSimItem.observableSummary?.trim() ||
                        (perspective === 'player'
                          ? selectedEvent
                            ? '空气中隐约透着山雨欲来的气息，细节尚不清晰。'
                            : '细微余波正在蔓延，暂未完全显现。'
                          : '暂无外部描述')}
                    </span>
                  </div>
                </div>

                {/* Linked Loop & Entities */}
                {perspective === 'god' && selectedEvent?.linkedOpenLoopId && (
                  <div class="mg-drawer-section">
                    <div class="mg-drawer-section-title">关联伏笔</div>
                    <div class="mg-stage-mini-item" style={{ fontSize: '12.5px' }}>
                      <span class="mg-row" style={{ gap: '6px' }}>
                        <Bookmark size={12} style={{ color: 'var(--mg-loop)', flexShrink: 0 }} />
                        <span>{resolveLoopLabel(selectedEvent.linkedOpenLoopId)}</span>
                      </span>
                    </div>
                  </div>
                )}

                {activeSimItem.involvedEntityIds.length > 0 && (
                  <div class="mg-drawer-section">
                    <div class="mg-drawer-section-title">牵涉人物与势力</div>
                    <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                      {activeSimItem.involvedEntityIds.map((eid) => (
                        <span key={eid} class="mg-badge">
                          {resolveEntityName(graph, eid)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Dependency Facts & State Edges (God view only) */}
                {perspective === 'god' &&
                  (() => {
                    const causeIds = selectedBeat
                      ? selectedBeat.causeEventIds ?? selectedBeat.sourceEventIds
                      : selectedEvent?.sourceEventIds;
                    const sources = resolveSourceEvents(causeIds);
                    const depEdges = resolveDependencyEdges(activeSimItem.requiredStateEdgeIds);
                    if (sources.length === 0 && depEdges.length === 0) return null;
                    return (
                      <div class="mg-drawer-section">
                        <div class="mg-drawer-section-title">依赖事实与前置状态</div>
                        {sources.map((src) => (
                          <div key={src.id} class="mg-stage-mini-item" style={{ fontSize: '12px' }}>
                            起因事实：{src.label}
                          </div>
                        ))}
                        {depEdges.map((edgeText, idx) => (
                          <div key={`edge-${idx}`} class="mg-stage-mini-item" style={{ fontSize: '12px' }}>
                            前置状态：{edgeText}
                          </div>
                        ))}
                      </div>
                    );
                  })()}
              </>
            )}
          </div>
        )}

        {/* Drawer Content: Director Seed */}
        {selectedSeed && (
          <div class="mg-col" style={{ gap: '16px' }}>
            <div class="mg-drawer-section">
              <div class="mg-drawer-section-title">天命指令原文</div>
              <div class="mg-drawer-prose-box">{selectedSeed.instruction}</div>
            </div>

            {selectedSeed.involvedEntityIds.length > 0 && (
              <div class="mg-drawer-section">
                <div class="mg-drawer-section-title">关联实体</div>
                <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                  {selectedSeed.involvedEntityIds.map((eid) => (
                    <span key={eid} class="mg-badge">
                      {resolveEntityName(graph, eid)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div class="mg-hint">
              {selectedSeed.status === 'pending'
                ? '待触发种子将在下次世界推演（或点击下方「推演一拍推进」）时被自然编织进局势演进。'
                : selectedSeed.status === 'triggered'
                  ? '该种子已被世界推演吸收并融入编年演进。'
                  : '该种子已被手动取消，不再参与后续推演。'}
            </div>
          </div>
        )}
      </FocusDrawer>
    </div>
  );
}
