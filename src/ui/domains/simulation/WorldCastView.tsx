import {
  Ban,
  Building2,
  Check,
  ChevronRight,
  Edit3,
  Eye,
  Lock,
  RotateCcw,
  Save,
  Trash2,
  Unlock,
  User,
  Users,
  X,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  FactionStateRecord,
  MemoGraphController,
  MemoGraphRuntimeState,
  NpcAgendaRecord,
  SimulationItemPatch,
  SimulationItemStatus,
  SimulationVisibility,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import { SIM_STATUS_LABELS } from '../../components/labels';
import {
  MistVeilBanner,
  PerspectiveToggle,
  StatusBadge,
  VisibilityBadge,
  VisibilityPicker,
  resolveEntityName,
  type SimPerspective,
} from './SimulationEmptyState';

interface WorldCastViewProps {
  state: MemoGraphRuntimeState;
  controller: MemoGraphController;
  perspective: SimPerspective;
  onPerspectiveChange: (next: SimPerspective) => void;
}

type CastSelection =
  | { group: 'npcAgendas'; id: string }
  | { group: 'factionStates'; id: string };

const STATUS_FILTERS: ReadonlyArray<SimulationItemStatus | 'all'> = [
  'all',
  'active',
  'resolved',
  'diverged',
  'vetoed',
];

export function WorldCastView({
  state,
  controller,
  perspective,
  onPerspectiveChange,
}: WorldCastViewProps) {
  const sim = state.projectedSimulation;
  const graph = state.projectedGraph;

  const [castTab, setCastTab] = useState<'npcs' | 'factions'>('npcs');
  const [statusFilter, setStatusFilter] = useState<SimulationItemStatus | 'all'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // FocusDrawer selection & editing state
  const [selectedCast, setSelectedCast] = useState<CastSelection | null>(null);
  const [isEditingDrawer, setIsEditingDrawer] = useState(false);

  // NPC edit draft
  const [npcGoal, setNpcGoal] = useState('');
  const [npcSummary, setNpcSummary] = useState('');
  const [npcObservable, setNpcObservable] = useState('');
  const [npcOffstage, setNpcOffstage] = useState(true);
  const npcEditBaselineRef = useRef<{
    id: string;
    goal: string;
    summary: string;
    observableSummary: string;
    offstage: boolean;
  } | null>(null);

  // Faction edit draft
  const [factionStance, setFactionStance] = useState('');
  const [factionSummary, setFactionSummary] = useState('');
  const [factionObservable, setFactionObservable] = useState('');
  const factionEditBaselineRef = useRef<{
    id: string;
    stance: string;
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
    setSelectedCast(null);
    setIsEditingDrawer(false);
    npcEditBaselineRef.current = null;
    factionEditBaselineRef.current = null;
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
    npcEditBaselineRef.current = null;
    factionEditBaselineRef.current = null;
  }, [branchKey]);

  const allNpcs = useMemo(() => [...(sim?.npcAgendas.values() ?? [])], [sim?.npcAgendas]);
  const allFactions = useMemo(() => [...(sim?.factionStates.values() ?? [])], [sim?.factionStates]);

  const selectedNpc = useMemo(
    () =>
      selectedCast?.group === 'npcAgendas'
        ? sim?.npcAgendas.get(selectedCast.id) ?? null
        : null,
    [selectedCast, sim?.npcAgendas],
  );

  const selectedFaction = useMemo(
    () =>
      selectedCast?.group === 'factionStates'
        ? sim?.factionStates.get(selectedCast.id) ?? null
        : null,
    [selectedCast, sim?.factionStates],
  );

  // Perspective fog-of-war & existence guard for open drawer
  useEffect(() => {
    if (perspective === 'player') {
      setIsEditingDrawer(false);
      npcEditBaselineRef.current = null;
      factionEditBaselineRef.current = null;
    }
    if (!selectedCast) return;
    const target =
      selectedCast.group === 'npcAgendas'
        ? sim?.npcAgendas.get(selectedCast.id)
        : sim?.factionStates.get(selectedCast.id);
    if (!target || (perspective === 'player' && target.visibility === 'latent')) {
      closeDrawer();
    }
  }, [perspective, selectedCast, sim?.npcAgendas, sim?.factionStates]);

  const statusOrder: Record<SimulationItemStatus, number> = {
    active: 0,
    diverged: 1,
    resolved: 2,
    vetoed: 3,
  };

  const filteredNpcs = useMemo(() => {
    const byStatus = allNpcs.filter((item) => statusFilter === 'all' || item.status === statusFilter);
    const visible =
      perspective === 'god' ? byStatus : byStatus.filter((item) => item.visibility !== 'latent');
    const hiddenLatent = byStatus.length - visible.length;
    visible.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.id.localeCompare(b.id));
    return { visible, hiddenLatent };
  }, [allNpcs, statusFilter, perspective]);

  const filteredFactions = useMemo(() => {
    const byStatus = allFactions.filter(
      (item) => statusFilter === 'all' || item.status === statusFilter,
    );
    const visible =
      perspective === 'god' ? byStatus : byStatus.filter((item) => item.visibility !== 'latent');
    const hiddenLatent = byStatus.length - visible.length;
    visible.sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.id.localeCompare(b.id));
    return { visible, hiddenLatent };
  }, [allFactions, statusFilter, perspective]);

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

  const openNpcDrawer = (item: NpcAgendaRecord) => {
    drawerSessionRef.current += 1;
    setSelectedCast({ group: 'npcAgendas', id: item.id });
    setIsEditingDrawer(false);
    setConfirmDeleteKey(null);
    npcEditBaselineRef.current = null;
  };

  const openFactionDrawer = (item: FactionStateRecord) => {
    drawerSessionRef.current += 1;
    setSelectedCast({ group: 'factionStates', id: item.id });
    setIsEditingDrawer(false);
    setConfirmDeleteKey(null);
    factionEditBaselineRef.current = null;
  };

  const beginEditNpc = (item: NpcAgendaRecord) => {
    if (perspective !== 'god') return;
    npcEditBaselineRef.current = {
      id: item.id,
      goal: item.goal,
      summary: item.summary,
      observableSummary: item.observableSummary ?? '',
      offstage: item.offstage,
    };
    setNpcGoal(item.goal);
    setNpcSummary(item.summary);
    setNpcObservable(item.observableSummary ?? '');
    setNpcOffstage(item.offstage);
    setIsEditingDrawer(true);
  };

  const saveNpc = async (item: NpcAgendaRecord) => {
    const base =
      npcEditBaselineRef.current?.id === item.id
        ? npcEditBaselineRef.current
        : {
            id: item.id,
            goal: item.goal,
            summary: item.summary,
            observableSummary: item.observableSummary ?? '',
            offstage: item.offstage,
          };
    const nextGoal = npcGoal.trim() || base.goal;
    const nextSummary = npcSummary.trim() || base.summary;
    const nextObservable = npcObservable.trim();
    const patch: SimulationItemPatch = {};
    if (nextGoal !== base.goal.trim()) patch.goal = nextGoal;
    if (nextSummary !== base.summary.trim()) patch.summary = nextSummary;
    if (nextObservable !== base.observableSummary.trim()) patch.observableSummary = nextObservable;
    if (npcOffstage !== base.offstage) patch.offstage = npcOffstage;

    if (Object.keys(patch).length === 0) {
      setIsEditingDrawer(false);
      return;
    }

    const opChatId = state.chatId;
    const opSession = drawerSessionRef.current;
    await runAction(item.id, async () => {
      await controller.applySimulationOverride({
        type: 'edit',
        group: 'npcAgendas',
        id: item.id,
        patch,
      });
      if (chatIdRef.current === opChatId && drawerSessionRef.current === opSession) {
        setIsEditingDrawer(false);
      }
    });
  };

  const beginEditFaction = (item: FactionStateRecord) => {
    if (perspective !== 'god') return;
    factionEditBaselineRef.current = {
      id: item.id,
      stance: item.stance,
      summary: item.summary,
      observableSummary: item.observableSummary ?? '',
    };
    setFactionStance(item.stance);
    setFactionSummary(item.summary);
    setFactionObservable(item.observableSummary ?? '');
    setIsEditingDrawer(true);
  };

  const saveFaction = async (item: FactionStateRecord) => {
    const base =
      factionEditBaselineRef.current?.id === item.id
        ? factionEditBaselineRef.current
        : {
            id: item.id,
            stance: item.stance,
            summary: item.summary,
            observableSummary: item.observableSummary ?? '',
          };
    const nextStance = factionStance.trim() || base.stance;
    const nextSummary = factionSummary.trim() || base.summary;
    const nextObservable = factionObservable.trim();
    const patch: SimulationItemPatch = {};
    if (nextStance !== base.stance.trim()) patch.stance = nextStance;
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
        group: 'factionStates',
        id: item.id,
        patch,
      });
      if (chatIdRef.current === opChatId && drawerSessionRef.current === opSession) {
        setIsEditingDrawer(false);
      }
    });
  };

  const handleVisibility = (
    group: 'npcAgendas' | 'factionStates',
    id: string,
    visibility: SimulationVisibility,
  ) => {
    void runAction(id, () =>
      controller.applySimulationOverride({ type: 'visibility', group, id, visibility }),
    );
  };

  const handleToggleLock = (
    group: 'npcAgendas' | 'factionStates',
    id: string,
    locked: boolean,
  ) => {
    void runAction(id, () =>
      controller.applySimulationOverride({ type: 'lock', group, id, locked }),
    );
  };

  const handleToggleVeto = (
    group: 'npcAgendas' | 'factionStates',
    id: string,
    vetoed: boolean,
  ) => {
    void runAction(id, () =>
      controller.applySimulationOverride({ type: 'veto', group, id, vetoed }),
    );
  };

  const handleDelete = (group: 'npcAgendas' | 'factionStates', id: string) => {
    const opChatId = state.chatId;
    const opSession = drawerSessionRef.current;
    void runAction(id, async () => {
      await controller.applySimulationOverride({ type: 'delete', group, id });
      if (chatIdRef.current !== opChatId || drawerSessionRef.current !== opSession) return;
      closeDrawer();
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

  const resolveSourceEvents = (eventIds?: string[]): string[] => {
    if (!eventIds?.length) return [];
    return eventIds.map((evId) => {
      const ev = graph?.events.get(evId);
      return ev ? `#${ev.floorId} ${ev.atom}` : evId;
    });
  };

  const activeItem = selectedNpc ?? selectedFaction;
  const activeGroup: 'npcAgendas' | 'factionStates' | null = selectedNpc
    ? 'npcAgendas'
    : selectedFaction
      ? 'factionStates'
      : null;
  const activeEntityName = activeItem ? resolveEntityName(graph, activeItem.entityId) : '';
  const activeBusy = activeItem ? busyId === activeItem.id : false;
  const activeVetoed = activeItem?.status === 'vetoed';
  const activeDeleteKey =
    activeItem && activeGroup
      ? `${state.chatId ?? ''}:${branchKey}:${activeGroup}:${activeItem.id}`
      : '';

  return (
    <div class="mg-page mg-page--narrow">
      {/* Top Bar: Cast Type + Perspective */}
      <div class="mg-sim-filter-bar">
        <div class="mg-segment-bar mg-segment-bar--compact" role="tablist" aria-label="人物与势力切换">
          <button
            type="button"
            role="tab"
            aria-selected={castTab === 'npcs'}
            class={`mg-segment-pill ${castTab === 'npcs' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setCastTab('npcs')}
          >
            <Users size={14} />
            <span>人物动向</span>
            <span class="mg-mono mg-hint">{allNpcs.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={castTab === 'factions'}
            class={`mg-segment-pill ${castTab === 'factions' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setCastTab('factions')}
          >
            <Building2 size={14} />
            <span>势力格局</span>
            <span class="mg-mono mg-hint">{allFactions.length}</span>
          </button>
        </div>

        <PerspectiveToggle value={perspective} onChange={onPerspectiveChange} />
      </div>

      {/* Status Filter Chips */}
      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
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

      {actionError && (
        <div class="mg-alert mg-alert--danger" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {/* NPC Agendas Compact Summary Cards */}
      {castTab === 'npcs' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          {filteredNpcs.visible.length === 0 ? (
            <div class="mg-card mg-sim-empty-inline" style={{ padding: '32px 20px' }}>
              <User size={20} style={{ color: 'var(--mg-ink-faint)' }} />
              <div>
                {allNpcs.length === 0
                  ? '暂未推演出人物幕后动向。完成一次世界推演后，人物的暗中盘算与迹象会显示在这里。'
                  : filteredNpcs.hiddenLatent > 0
                    ? '当前筛选下没有已公开的人物动向，其余条目正藏在迷雾中。'
                    : '当前状态筛选下没有匹配的人物动向。'}
              </div>
            </div>
          ) : (
            <div class="mg-sim-card-grid">
              {filteredNpcs.visible.map((item) => {
                const isBusy = busyId === item.id;
                const isVetoed = item.status === 'vetoed';
                const name = resolveEntityName(graph, item.entityId);
                const teaser =
                  perspective === 'god'
                    ? item.goal || item.summary
                    : item.observableSummary?.trim() || '暂时只有模糊传闻，未露明确端倪。';

                return (
                  <article
                    key={item.id}
                    class={`mg-card mg-sim-summary-card ${isVetoed ? 'mg-sim-card--vetoed' : ''}`}
                    onClick={() => openNpcDrawer(item)}
                  >
                    <div class="mg-sim-summary-head">
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                        <strong class="mg-serif mg-sim-card-title">{name}</strong>
                        <span class={`mg-badge ${item.offstage ? '' : 'mg-badge--entity'}`}>
                          {item.offstage ? '离场' : '在场'}
                        </span>
                        <VisibilityBadge visibility={item.visibility} />
                        <StatusBadge status={item.status} />
                        {item.locked && (
                          <span class="mg-badge mg-badge--loop">
                            <Lock size={10} />
                            锁定
                          </span>
                        )}
                      </div>
                    </div>

                    <div class="mg-sim-summary-body">
                      <p class="mg-sim-summary mg-line-clamp-2">{teaser}</p>
                    </div>

                    <div
                      class="mg-sim-summary-footer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div class="mg-row" style={{ gap: '5px' }}>
                        <button
                          type="button"
                          class={`mg-btn mg-btn--xs ${item.locked ? 'mg-btn--xray' : ''}`}
                          disabled={isBusy}
                          title={item.locked ? '点击解除锁定' : '锁定后推演不会覆写'}
                          onClick={() => handleToggleLock('npcAgendas', item.id, !item.locked)}
                        >
                          {item.locked ? <Lock size={11} /> : <Unlock size={11} />}
                          {item.locked ? '解锁' : '锁定'}
                        </button>
                        <button
                          type="button"
                          class="mg-btn mg-btn--xs"
                          disabled={isBusy}
                          onClick={() => handleToggleVeto('npcAgendas', item.id, !isVetoed)}
                        >
                          {isVetoed ? <RotateCcw size={11} /> : <Ban size={11} />}
                          {isVetoed ? '恢复' : '否决'}
                        </button>
                      </div>

                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => openNpcDrawer(item)}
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

          {perspective === 'player' && (
            <MistVeilBanner
              count={filteredNpcs.hiddenLatent}
              label="人物暗中动向"
              onSwitchGod={() => onPerspectiveChange('god')}
            />
          )}
        </div>
      )}

      {/* Faction States Compact Summary Cards */}
      {castTab === 'factions' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          {filteredFactions.visible.length === 0 ? (
            <div class="mg-card mg-sim-empty-inline" style={{ padding: '32px 20px' }}>
              <Building2 size={20} style={{ color: 'var(--mg-ink-faint)' }} />
              <div>
                {allFactions.length === 0
                  ? '暂未推演出势力格局变化。当剧情牵动组织或阵营时，势力动向会汇聚于此。'
                  : filteredFactions.hiddenLatent > 0
                    ? '当前筛选下没有已公开的势力动向，其余暗涌藏在迷雾中。'
                    : '当前状态筛选下没有匹配的势力条目。'}
              </div>
            </div>
          ) : (
            <div class="mg-sim-card-grid">
              {filteredFactions.visible.map((item) => {
                const isBusy = busyId === item.id;
                const isVetoed = item.status === 'vetoed';
                const name = resolveEntityName(graph, item.entityId);
                const teaser =
                  perspective === 'god'
                    ? item.summary
                    : item.observableSummary?.trim() || '该势力表面平静，尚未露出明显异动。';

                return (
                  <article
                    key={item.id}
                    class={`mg-card mg-sim-summary-card ${isVetoed ? 'mg-sim-card--vetoed' : ''}`}
                    onClick={() => openFactionDrawer(item)}
                  >
                    <div class="mg-sim-summary-head">
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                        <strong class="mg-serif mg-sim-card-title">{name}</strong>
                        {perspective === 'god' && item.stance && (
                          <span class="mg-badge mg-badge--entity">{item.stance}</span>
                        )}
                        <VisibilityBadge visibility={item.visibility} />
                        <StatusBadge status={item.status} />
                        {item.locked && (
                          <span class="mg-badge mg-badge--loop">
                            <Lock size={10} />
                            锁定
                          </span>
                        )}
                      </div>
                    </div>

                    <div class="mg-sim-summary-body">
                      <p class="mg-sim-summary mg-line-clamp-2">{teaser}</p>
                    </div>

                    <div
                      class="mg-sim-summary-footer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div class="mg-row" style={{ gap: '5px' }}>
                        <button
                          type="button"
                          class={`mg-btn mg-btn--xs ${item.locked ? 'mg-btn--xray' : ''}`}
                          disabled={isBusy}
                          onClick={() => handleToggleLock('factionStates', item.id, !item.locked)}
                        >
                          {item.locked ? <Lock size={11} /> : <Unlock size={11} />}
                          {item.locked ? '解锁' : '锁定'}
                        </button>
                        <button
                          type="button"
                          class="mg-btn mg-btn--xs"
                          disabled={isBusy}
                          onClick={() => handleToggleVeto('factionStates', item.id, !isVetoed)}
                        >
                          {isVetoed ? <RotateCcw size={11} /> : <Ban size={11} />}
                          {isVetoed ? '恢复' : '否决'}
                        </button>
                      </div>

                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => openFactionDrawer(item)}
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

          {perspective === 'player' && (
            <MistVeilBanner
              count={filteredFactions.hiddenLatent}
              label="势力幕后格局"
              onSwitchGod={() => onPerspectiveChange('god')}
            />
          )}
        </div>
      )}

      {/* Detail & Edit FocusDrawer */}
      <FocusDrawer
        open={Boolean(activeItem && activeGroup)}
        title={activeEntityName || '条目详情'}
        subtitle={
          selectedNpc
            ? `人物动向${selectedNpc.source ? ` · 来源 #${selectedNpc.source.floorId}` : ''}`
            : selectedFaction
              ? `势力格局${selectedFaction.source ? ` · 来源 #${selectedFaction.source.floorId}` : ''}`
              : undefined
        }
        width="md"
        headerBadge={
          activeItem ? (
            <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
              {selectedNpc && (
                <span class={`mg-badge ${selectedNpc.offstage ? '' : 'mg-badge--entity'}`}>
                  {selectedNpc.offstage ? '离场' : '在场'}
                </span>
              )}
              {selectedFaction && perspective === 'god' && selectedFaction.stance && (
                <span class="mg-badge mg-badge--entity">{selectedFaction.stance}</span>
              )}
              <VisibilityBadge visibility={activeItem.visibility} />
              <StatusBadge status={activeItem.status} />
              {activeItem.locked && (
                <span class="mg-badge mg-badge--loop">
                  <Lock size={10} />
                  已锁定
                </span>
              )}
            </div>
          ) : undefined
        }
        onClose={closeDrawer}
        footer={
          activeItem && activeGroup ? (
            isEditingDrawer && perspective === 'god' ? (
              <>
                <span class="mg-hint">保存后将写入手动覆盖并保留在当前分支</span>
                <div class="mg-row" style={{ gap: '8px' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm"
                    disabled={activeBusy}
                    onClick={() => setIsEditingDrawer(false)}
                  >
                    <X size={13} />
                    取消
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm mg-btn--primary"
                    disabled={activeBusy}
                    onClick={() =>
                      void (selectedNpc ? saveNpc(selectedNpc) : saveFaction(selectedFaction!))
                    }
                  >
                    {selectedNpc ? <Save size={13} /> : <Check size={13} />}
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
                      disabled={activeBusy}
                      onClick={() =>
                        selectedNpc ? beginEditNpc(selectedNpc) : beginEditFaction(selectedFaction!)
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
                    class={`mg-btn mg-btn--xs ${activeItem.locked ? 'mg-btn--xray' : ''}`}
                    disabled={activeBusy}
                    onClick={() => handleToggleLock(activeGroup, activeItem.id, !activeItem.locked)}
                  >
                    {activeItem.locked ? <Lock size={11} /> : <Unlock size={11} />}
                    {activeItem.locked ? '解锁' : '锁定'}
                  </button>

                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={activeBusy}
                    onClick={() => handleToggleVeto(activeGroup, activeItem.id, !activeVetoed)}
                  >
                    {activeVetoed ? <RotateCcw size={11} /> : <Ban size={11} />}
                    {activeVetoed ? '恢复' : '否决'}
                  </button>
                </div>

                {confirmDeleteKey === activeDeleteKey ? (
                  <div class="mg-row" style={{ gap: '5px' }}>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--danger"
                      disabled={activeBusy}
                      onClick={() => handleDelete(activeGroup, activeItem.id)}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--ghost"
                      disabled={activeBusy}
                      onClick={() => setConfirmDeleteKey(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    disabled={activeBusy}
                    onClick={() => setConfirmDeleteKey(activeDeleteKey)}
                  >
                    <Trash2 size={11} />
                    删除
                  </button>
                )}
              </div>
            )
          ) : undefined
        }
      >
        {activeItem && activeGroup && (
          <div class="mg-col" style={{ gap: '16px' }}>
            {/* Visibility Picker Bar */}
            <div class="mg-drawer-section">
              <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <span class="mg-drawer-section-title" style={{ margin: 0 }}>
                  迷雾可见度
                </span>
                <VisibilityPicker
                  value={activeItem.visibility}
                  disabled={activeBusy}
                  onChange={(vis) => handleVisibility(activeGroup, activeItem.id, vis)}
                />
              </div>
            </div>

            {/* Edit Form (God mode only) OR Full Detail Readout */}
            {isEditingDrawer && perspective === 'god' ? (
              selectedNpc ? (
                <fieldset
                  disabled={activeBusy}
                  class="mg-col"
                  style={{ border: 0, margin: 0, padding: 0, gap: '12px', minWidth: 0 }}
                >
                  <div class="mg-field">
                    <label class="mg-label">核心目标（上帝视角）</label>
                    <input
                      type="text"
                      class="mg-input"
                      value={npcGoal}
                      onInput={(e) => setNpcGoal((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">内部综述（上帝视角）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={npcSummary}
                      onInput={(e) => setNpcSummary((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">外部可感知迹象（可注入正文）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      placeholder="只写旁人能听见或看见的表象，不含心理独白…"
                      value={npcObservable}
                      onInput={(e) => setNpcObservable((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                  <div class="mg-row-between">
                    <span class="mg-hint">人物处于离场状态</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={npcOffstage}
                      class={`mg-switch ${npcOffstage ? 'mg-switch--on' : ''}`}
                      onClick={() => setNpcOffstage((v) => !v)}
                    >
                      <span class="mg-switch-thumb" />
                    </button>
                  </div>
                </fieldset>
              ) : (
                <fieldset
                  disabled={activeBusy}
                  class="mg-col"
                  style={{ border: 0, margin: 0, padding: 0, gap: '12px', minWidth: 0 }}
                >
                  <div class="mg-field">
                    <label class="mg-label">势力立场</label>
                    <input
                      type="text"
                      class="mg-input"
                      value={factionStance}
                      onInput={(e) => setFactionStance((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">内部综述（上帝视角）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      value={factionSummary}
                      onInput={(e) => setFactionSummary((e.target as HTMLTextAreaElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">外部表征（可注入正文）</label>
                    <textarea
                      class="mg-textarea"
                      rows={3}
                      placeholder="外界能观察到的公开举动或风声…"
                      value={factionObservable}
                      onInput={(e) =>
                        setFactionObservable((e.target as HTMLTextAreaElement).value)
                      }
                    />
                  </div>
                </fieldset>
              )
            ) : (
              <>
                {perspective === 'god' ? (
                  <div class="mg-drawer-section">
                    <div class="mg-drawer-section-title">
                      {selectedNpc ? '幕后目标与内部综述' : '立场与内部综述'}
                    </div>
                    {selectedNpc && (
                      <div class="mg-sim-kv">
                        <span class="mg-sim-kv-label">核心目标</span>
                        <span class="mg-sim-kv-val">{selectedNpc.goal}</span>
                      </div>
                    )}
                    {selectedFaction && selectedFaction.stance && (
                      <div class="mg-sim-kv">
                        <span class="mg-sim-kv-label">势力立场</span>
                        <span class="mg-sim-kv-val">{selectedFaction.stance}</span>
                      </div>
                    )}
                    <p class="mg-sim-summary" style={{ color: 'var(--mg-ink)' }}>
                      {activeItem.summary}
                    </p>
                  </div>
                ) : (
                  <div class="mg-alert mg-alert--info">
                    <span>当前处于玩家迷雾视角，幕后目标与内部动机已隐藏。切换至上帝视角可查看完整推演细节并编辑。</span>
                  </div>
                )}

                <div class="mg-drawer-section">
                  <div class="mg-drawer-section-title">
                    {selectedNpc ? '外部可感知迹象' : '外部公开表征'}
                  </div>
                  <div class="mg-sim-observable">
                    <span class="mg-sim-observable-tag">
                      {selectedNpc ? '外部迹象' : '外部表征'}
                    </span>
                    <span>
                      {activeItem.observableSummary?.trim() ||
                        (perspective === 'player'
                          ? selectedNpc
                            ? '暂时只有模糊传闻，未露明确端倪。'
                            : '该势力表面平静，尚未露出明显异动。'
                          : '暂无外部描述')}
                    </span>
                  </div>
                </div>

                {/* Relations & Dependencies */}
                {activeItem.involvedEntityIds.length > 0 && (
                  <div class="mg-drawer-section">
                    <div class="mg-drawer-section-title">关联实体</div>
                    <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                      {activeItem.involvedEntityIds.map((eid) => (
                        <span key={eid} class="mg-badge">
                          {resolveEntityName(graph, eid)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {perspective === 'god' &&
                  ((activeItem.sourceEventIds?.length ?? 0) > 0 ||
                    (activeItem.requiredStateEdgeIds?.length ?? 0) > 0) && (
                    <div class="mg-drawer-section">
                      <div class="mg-drawer-section-title">事实来源与依赖前提</div>
                      {resolveSourceEvents(activeItem.sourceEventIds).map((text, idx) => (
                        <div key={`src-${idx}`} class="mg-stage-mini-item" style={{ fontSize: '12px' }}>
                          {text}
                        </div>
                      ))}
                      {resolveDependencyEdges(activeItem.requiredStateEdgeIds).map((text, idx) => (
                        <div key={`dep-${idx}`} class="mg-stage-mini-item" style={{ fontSize: '12px' }}>
                          依赖状态：{text}
                        </div>
                      ))}
                    </div>
                  )}
              </>
            )}
          </div>
        )}
      </FocusDrawer>
    </div>
  );
}
