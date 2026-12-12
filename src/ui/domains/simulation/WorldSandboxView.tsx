import {
  AlertTriangle,
  Check,
  Clock,
  CloudFog,
  Copy,
  Cpu,
  Eye,
  FastForward,
  FileCode2,
  Loader2,
  Orbit,
  Radar,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  FloorTimeMark,
  MemoGraphController,
  MemoGraphRuntimeState,
  SimulationItem,
  SimulationItemGroup,
  SimulationVisibility,
  TimeSlot,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import {
  SIM_JOB_STAGE_LABELS,
  SIM_MODE_LABELS,
  SIM_SENSITIVITY_OPTIONS,
  SIM_SENSITIVITY_THRESHOLD,
  SIM_VISIBILITY_LABELS,
  TENSION_KIND_LABELS,
} from '../../components/labels';
import { getSimulationRunAvailability, reportControllerError } from '../../runtimeGuards';
import {
  PerspectiveToggle,
  VisibilityBadge,
  formatTimeAdvanceLabel,
  resolveEntityName,
  type SimPerspective,
} from './SimulationEmptyState';

interface WorldSandboxViewProps {
  state: MemoGraphRuntimeState;
  controller: MemoGraphController;
  perspective: SimPerspective;
  onPerspectiveChange: (next: SimPerspective) => void;
  onGoModels: () => void;
}

const TIME_SLOTS: readonly TimeSlot[] = ['晨', '午', '暮', '夜'];

function createSeedId(): string {
  return `seed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function formatTickTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function WorldSandboxView({
  state,
  controller,
  perspective,
  onPerspectiveChange,
  onGoModels,
}: WorldSandboxViewProps) {
  const sim = state.projectedSimulation;
  const graph = state.projectedGraph;
  const simJob = state.simulationJob;
  const simSettings = state.settings.simulation;
  const injectionSnapshot =
    state.lastSimulationInjection && state.lastSimulationInjection.chatId === state.chatId
      ? state.lastSimulationInjection
      : null;

  // Time Leap FocusDrawer state
  const [leapOpen, setLeapOpen] = useState(false);
  const [leapDays, setLeapDays] = useState<string>('1');
  const [leapSlot, setLeapSlot] = useState<TimeSlot | ''>('');
  const [leapJump, setLeapJump] = useState('');
  const [leapAnchor, setLeapAnchor] = useState('');
  const [leapError, setLeapError] = useState<string | null>(null);

  // Injection Preview FocusDrawer state
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [copiedPreview, setCopiedPreview] = useState(false);

  // Director Seed FocusDrawer state
  const [seedDrawerOpen, setSeedDrawerOpen] = useState(false);
  const [seedText, setSeedText] = useState('');
  const [seedVisibility, setSeedVisibility] = useState<SimulationVisibility>('latent');
  const [seedEntityIds, setSeedEntityIds] = useState<string[]>([]);
  const [seedEntityPick, setSeedEntityPick] = useState('');
  const [submittingSeed, setSubmittingSeed] = useState(false);
  const [cancellingSeedId, setCancellingSeedId] = useState<string | null>(null);
  const [seedError, setSeedError] = useState<string | null>(null);

  // Lightweight reset confirmation state
  const [confirmResetSim, setConfirmResetSim] = useState(false);
  const [resettingSim, setResettingSim] = useState(false);

  const activeBranchSignature = useMemo(() => {
    if (!state.chatId) return '';
    const chroniclePath = state.chronicle
      .map((item) => `${item.floorId}:${item.swipeId}`)
      .join('|');
    const simPath =
      sim && sim.chatId === state.chatId
        ? sim.activeFloorSwipes
            .map((s) => `${s.floorId}:${s.swipeId}:${s.proseHash ?? ''}`)
            .join('|')
        : '';
    return `${state.chatId}::${chroniclePath}::${simPath}`;
  }, [state.chatId, state.chronicle, sim?.chatId, sim?.activeFloorSwipes]);

  const chatIdRef = useRef(state.chatId);
  chatIdRef.current = state.chatId;
  const branchSignatureRef = useRef(activeBranchSignature);
  branchSignatureRef.current = activeBranchSignature;
  const seedTextRef = useRef(seedText);
  seedTextRef.current = seedText;
  const seedEntityIdsRef = useRef(seedEntityIds);
  seedEntityIdsRef.current = seedEntityIds;
  const seedSubmitSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const simAvail = getSimulationRunAvailability(state);
  const timeProgressionEnabled = simSettings.modules.timeProgression;

  // Reset drawers, drafts & async sequence guards on chat or Swipe/branch switch
  useEffect(() => {
    seedSubmitSeqRef.current += 1;
    previewSeqRef.current += 1;
    setSubmittingSeed(false);
    setCancellingSeedId(null);
    setLeapOpen(false);
    setLeapDays('1');
    setLeapSlot('');
    setLeapJump('');
    setLeapAnchor('');
    setLeapError(null);
    setPreviewOpen(false);
    setPreviewing(false);
    setCopiedPreview(false);
    setSeedDrawerOpen(false);
    setConfirmResetSim(false);
    setSeedText('');
    setSeedVisibility('latent');
    setSeedEntityIds([]);
    setSeedEntityPick('');
    setSeedError(null);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [activeBranchSignature]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!timeProgressionEnabled || !simAvail.canRunSim) {
      setLeapOpen(false);
    }
  }, [timeProgressionEnabled, simAvail.canRunSim]);

  const effectivePreset = useMemo(() => {
    const id = simSettings.presetId ?? state.settings.activeExtractPresetId;
    if (!id) return null;
    return state.settings.llmPresets.find((p) => p.id === id) ?? null;
  }, [simSettings.presetId, state.settings.activeExtractPresetId, state.settings.llmPresets]);

  const entitiesList = useMemo(() => {
    if (!graph) return [];
    return [...graph.entities.values()].sort(
      (a, b) => b.lastFloor - a.lastFloor || a.name.localeCompare(b.name),
    );
  }, [graph]);

  const threshold = SIM_SENSITIVITY_THRESHOLD[simSettings.sensitivity];
  const sensitivityOption =
    SIM_SENSITIVITY_OPTIONS.find((opt) => opt.id === simSettings.sensitivity) ??
    SIM_SENSITIVITY_OPTIONS[1];

  const latestTick = sim?.ticks.at(-1);
  const latestLlmMode =
    latestTick && (latestTick.mode === 'ripple' || latestTick.mode === 'epoch')
      ? latestTick.mode
      : null;
  const lastLlmFloorId = sim?.tension.lastLlmFloorId;
  const tensionValue = Math.max(
    0,
    Math.min(100, sim?.tension.value ?? state.lastTensionPreview?.tension.value ?? 0),
  );
  const previewIsNewerIdle = Boolean(
    state.lastTensionPreview &&
      state.lastTensionPreview.mode === 'idle' &&
      (!latestTick ||
        state.lastTensionPreview.evaluatedAt >= latestTick.createdAt ||
        (lastLlmFloorId !== undefined && state.lastTensionPreview.floorId > lastLlmFloorId)),
  );
  const previewIsHardCooldownIdle = Boolean(
    previewIsNewerIdle &&
      state.lastTensionPreview?.reasons.some((reason) => reason.kind === 'cooldown'),
  );
  const releasedByLatestTick = Boolean(
    tensionValue === 0 && latestLlmMode && !previewIsNewerIdle,
  );
  const previewIsFresher = Boolean(
    !releasedByLatestTick &&
      state.lastTensionPreview &&
      (!latestTick ||
        state.lastTensionPreview.evaluatedAt >= latestTick.createdAt ||
        previewIsNewerIdle),
  );
  const tensionReasons =
    (releasedByLatestTick
      ? sim?.tension.reasons
      : previewIsFresher
        ? state.lastTensionPreview?.reasons
        : sim?.tension.reasons.length
          ? sim.tension.reasons
          : state.lastTensionPreview?.reasons) ?? [];

  const releasedFloor = releasedByLatestTick ? lastLlmFloorId : undefined;
  const releasedHint =
    releasedByLatestTick && latestLlmMode
      ? `已${releasedFloor !== undefined ? `在 #${releasedFloor} ` : ''}触发「${SIM_MODE_LABELS[latestLlmMode]}」，势能已清零${
          tensionReasons.length > 0 ? '（下方为触发前记录）' : ''
        }`
      : null;

  const sortedSeeds = useMemo(() => {
    const order = { pending: 0, triggered: 1, cancelled: 2 };
    return [...(sim?.directorSeeds ?? [])].sort(
      (a, b) => order[a.status] - order[b.status] || (b.createdAt ?? 0) - (a.createdAt ?? 0),
    );
  }, [sim?.directorSeeds]);

  const pendingSeedCount = useMemo(
    () => sortedSeeds.filter((s) => s.status === 'pending').length,
    [sortedSeeds],
  );

  const recentTicks = useMemo(() => {
    return [...(sim?.ticks ?? [])]
      .reverse()
      .filter((tick) => {
        const hasItems =
          tick.npcAgendas.length > 0 ||
          tick.factionStates.length > 0 ||
          tick.eventClocks.length > 0 ||
          tick.causalBeats.length > 0;
        return Boolean(tick.chronicle || tick.timeAdvance || hasItems || tick.mode !== 'pulse');
      });
  }, [sim?.ticks]);

  const renderedTicks = useMemo(() => {
    const result: Array<{
      tick: (typeof recentTicks)[number];
      visibleItems: Array<{
        group: SimulationItemGroup;
        kind: string;
        item: SimulationItem;
        projectedItem: SimulationItem;
        displayVisibility: SimulationVisibility;
      }>;
      hiddenLatentCount: number;
      floorId: number | undefined;
      timeLabel: string | null;
    }> = [];

    for (const tick of recentTicks) {
      const allItems: Array<{
        group: SimulationItemGroup;
        kind: string;
        item: SimulationItem;
      }> = [
        ...tick.npcAgendas.map((i) => ({
          group: 'npcAgendas' as const,
          kind: '人物',
          item: i,
        })),
        ...tick.factionStates.map((i) => ({
          group: 'factionStates' as const,
          kind: '势力',
          item: i,
        })),
        ...tick.eventClocks.map((i) => ({
          group: 'eventClocks' as const,
          kind: '事件',
          item: i,
        })),
        ...tick.causalBeats.map((i) => ({
          group: 'causalBeats' as const,
          kind: '涟漪',
          item: i,
        })),
      ];
      let hiddenLatentCount = 0;
      const visibleItems: Array<{
        group: SimulationItemGroup;
        kind: string;
        item: SimulationItem;
        projectedItem: SimulationItem;
        displayVisibility: SimulationVisibility;
      }> = [];
      for (const entry of allItems) {
        const projected = sim?.[entry.group].get(entry.item.id);
        if (!projected) continue;
        if (perspective === 'god') {
          visibleItems.push({
            ...entry,
            projectedItem: projected,
            displayVisibility: projected.visibility,
          });
        } else {
          if (projected.status === 'vetoed') continue;
          if (projected.visibility === 'latent') {
            hiddenLatentCount += 1;
            continue;
          }
          visibleItems.push({
            ...entry,
            projectedItem: projected,
            displayVisibility: projected.visibility,
          });
        }
      }
      const floorId = tick.sourcePath?.at(-1)?.floorId;
      const timeLabel = formatTimeAdvanceLabel(tick.timeAdvance);
      if (
        visibleItems.length === 0 &&
        !tick.chronicle &&
        !timeLabel &&
        hiddenLatentCount === 0
      ) {
        continue;
      }
      result.push({
        tick,
        visibleItems,
        hiddenLatentCount,
        floorId,
        timeLabel,
      });
    }
    return result;
  }, [recentTicks, sim, perspective]);

  const handleConfirmResetSim = async () => {
    if (!state.chatId || resettingSim) return;
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    setResettingSim(true);
    try {
      await controller.resetCurrentChatSimulation();
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig
      ) {
        setConfirmResetSim(false);
      }
    } catch (err) {
      if (
        chatIdRef.current !== startedChatId ||
        branchSignatureRef.current !== startedBranchSig ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      reportControllerError(controller, err);
    } finally {
      setResettingSim(false);
    }
  };

  const handleRunRipple = () => {
    if (!simAvail.canRunSim) return;
    void controller.runSimulationStep({ mode: 'ripple' }).catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    });
  };

  const handleRunPreview = async () => {
    if (!state.chatId) return;
    const seq = ++previewSeqRef.current;
    setPreviewing(true);
    try {
      await controller.runSimulationInjectionPreview();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    } finally {
      if (previewSeqRef.current === seq) {
        setPreviewing(false);
      }
    }
  };

  const handleOpenPreviewDrawer = () => {
    setPreviewOpen(true);
    if (state.chatId && !injectionSnapshot && !previewing) {
      void handleRunPreview();
    }
  };

  const handleCopyPreview = async () => {
    if (!injectionSnapshot?.promptText) return;
    const markCopied = () => {
      setCopiedPreview(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedPreview(false);
        copyTimerRef.current = null;
      }, 1600);
    };
    try {
      await navigator.clipboard.writeText(injectionSnapshot.promptText);
      markCopied();
    } catch {
      const ta = document.createElement('textarea');
      ta.value = injectionSnapshot.promptText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      markCopied();
    }
  };

  const handleConfirmLeap = (e?: Event) => {
    e?.preventDefault();
    if (!timeProgressionEnabled) {
      setLeapError('请先在「推演策略」启用时间推进模块后再进行时光跃迁。');
      return;
    }
    if (!simAvail.canRunTimeLeap) {
      setLeapError(simAvail.disabledReason ?? '当前无法运行推演。');
      return;
    }
    const jump = leapJump.trim();
    const anchor = leapAnchor.trim();
    const daysRaw = leapDays.trim();
    const timeAdvance: FloorTimeMark = {};

    if (jump) {
      timeAdvance.jump = jump;
    } else if (daysRaw !== '') {
      if (!/^[1-9]\d*$/.test(daysRaw)) {
        setLeapError('跨越天数请填写正整数，或改填时段 / 自定义跨度。');
        return;
      }
      timeAdvance.days = Number.parseInt(daysRaw, 10);
    }
    if (leapSlot) {
      timeAdvance.slot = leapSlot;
    }
    if (anchor) {
      timeAdvance.anchor = anchor;
    }
    if (!timeAdvance.days && !timeAdvance.slot && !timeAdvance.jump) {
      setLeapError('请至少选择一个跨越天数、目标时段或自定义跨度。');
      return;
    }

    const expectedBranch = state.chronicle.map((item) => ({
      floorId: item.floorId,
      swipeId: item.swipeId,
    }));
    setLeapError(null);
    setLeapOpen(false);
    void controller.runSimulationStep({ mode: 'epoch', timeAdvance, expectedBranch }).catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      reportControllerError(controller, err);
    });
  };

  const handleAddSeed = async (e?: Event) => {
    e?.preventDefault();
    const submittedRawText = seedText;
    const instruction = submittedRawText.trim();
    if (!instruction || submittingSeed) return;
    const submittedChatId = state.chatId;
    const submittedBranchSig = activeBranchSignature;
    const submittedEntityIds = [...seedEntityIds];
    const seq = ++seedSubmitSeqRef.current;
    setSubmittingSeed(true);
    setSeedError(null);
    const expectedBranch = state.chronicle.map((item) => ({
      floorId: item.floorId,
      swipeId: item.swipeId,
    }));
    try {
      await controller.applySimulationOverride(
        {
          type: 'addSeed',
          seed: {
            id: createSeedId(),
            instruction,
            status: 'pending',
            involvedEntityIds: submittedEntityIds,
            visibility: seedVisibility,
          },
        },
        { expectedBranch },
      );
      if (
        chatIdRef.current !== submittedChatId ||
        branchSignatureRef.current !== submittedBranchSig ||
        seedSubmitSeqRef.current !== seq
      ) {
        return;
      }
      if (seedTextRef.current === submittedRawText) {
        setSeedText((current) => (current === submittedRawText ? '' : current));
        const currentEntities = seedEntityIdsRef.current;
        if (
          currentEntities.length === submittedEntityIds.length &&
          currentEntities.every((id, idx) => id === submittedEntityIds[idx])
        ) {
          setSeedEntityIds([]);
          setSeedEntityPick('');
        }
      }
    } catch (err) {
      if (
        chatIdRef.current === submittedChatId &&
        branchSignatureRef.current === submittedBranchSig &&
        seedSubmitSeqRef.current === seq
      ) {
        setSeedError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (seedSubmitSeqRef.current === seq) {
        setSubmittingSeed(false);
      }
    }
  };

  const handleCancelSeed = async (id: string) => {
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    setCancellingSeedId(id);
    setSeedError(null);
    const expectedBranch = state.chronicle.map((item) => ({
      floorId: item.floorId,
      swipeId: item.swipeId,
    }));
    try {
      await controller.applySimulationOverride({ type: 'cancelSeed', id }, { expectedBranch });
    } catch (err) {
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig
      ) {
        setSeedError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setCancellingSeedId((current) => (current === id ? null : current));
    }
  };

  const activeCounts = useMemo(() => {
    if (!sim) return { npcs: 0, factions: 0, events: 0, beats: 0 };
    const countActive = (m: Map<string, { status: string }>) =>
      [...m.values()].filter((x) => x.status === 'active').length;
    return {
      npcs: countActive(sim.npcAgendas),
      factions: countActive(sim.factionStates),
      events: countActive(sim.eventClocks),
      beats: countActive(sim.causalBeats),
    };
  }, [sim]);

  return (
    <div class="mg-page mg-page--narrow">
      {!state.settings.enabled && (
        <div class="mg-alert mg-alert--warning">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
          <span>ChronoWeave 插件总开关已停用，推演与时光跃迁已禁用。</span>
        </div>
      )}

      {state.settings.enabled && !simAvail.hasAnySimModule && (
        <div class="mg-alert mg-alert--warning">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '8px' }}>
            <span>所有推演子模块均已关闭，无法运行推演。请先开启至少一个模块。</span>
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={() => controller.setSimulationTab('policy')}
            >
              前往推演策略
            </button>
          </div>
        </div>
      )}

      {!effectivePreset && (
        <div class="mg-alert mg-alert--warning">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '8px' }}>
            <span>尚未配置可用的副模型渠道，无法运行推演。请先添加一个渠道预设。</span>
            <button type="button" class="mg-btn mg-btn--sm mg-btn--accent" onClick={onGoModels}>
              <Cpu size={13} />
              去配置模型
            </button>
          </div>
        </div>
      )}

      {/* Hero Instrument: World Clock + World Pulse Gauge */}
      <div class="mg-card mg-sim-hero">
        <div class="mg-sim-clock-box">
          <div class="mg-sim-eyebrow">
            <Clock size={12} />
            <span>世界时钟</span>
          </div>
          <div class="mg-sim-clock-main mg-serif">
            {sim?.effectiveClock?.label ?? '第 1 日'}
          </div>
          <div class="mg-sim-clock-sub">
            {sim?.effectiveClock?.anchor ||
              sim?.effectiveClock?.spanLabel ||
              '随剧情时间标桩与时光跃迁自动演进'}
          </div>
          <div class="mg-sim-mini-stats mg-mono">
            <span>人物 {activeCounts.npcs}</span>
            <span>·</span>
            <span>势力 {activeCounts.factions}</span>
            <span>·</span>
            <span>事件 {activeCounts.events}</span>
            <span>·</span>
            <span>涟漪 {activeCounts.beats}</span>
          </div>
        </div>

        <div class="mg-sim-pulse-box">
          <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <div class="mg-sim-eyebrow">
              <Orbit size={12} />
              <span>世界脉搏势能</span>
              <span class="mg-hint" style={{ fontWeight: 400 }}>
                · {sensitivityOption.label}
              </span>
            </div>
            <div class="mg-row" style={{ gap: '8px' }}>
              {releasedByLatestTick && latestLlmMode ? (
                <span class="mg-badge mg-badge--success">
                  已释放 · {SIM_MODE_LABELS[latestLlmMode]}
                </span>
              ) : tensionValue >= threshold && !previewIsHardCooldownIdle ? (
                <span class="mg-badge mg-badge--loop">蓄满待发</span>
              ) : (
                state.lastTensionPreview && (
                  <span class="mg-badge">
                    {SIM_MODE_LABELS[state.lastTensionPreview.mode] ??
                      state.lastTensionPreview.mode}
                  </span>
                )
              )}
              <span class="mg-mono" style={{ fontSize: '13px', fontWeight: 700 }}>
                {tensionValue} <span class="mg-hint" style={{ fontWeight: 400 }}>/ 100</span>
              </span>
            </div>
          </div>

          <div
            class="mg-pulse-track"
            role="meter"
            aria-label="世界脉搏势能"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={tensionValue}
            title={`${sensitivityOption.label}（${sensitivityOption.tag}），蓄满 100 自动触发`}
          >
            <div
              class={`mg-pulse-fill ${tensionValue >= threshold ? 'mg-pulse-fill--hot' : ''}`}
              style={{ width: `${tensionValue}%` }}
            />
          </div>

          {releasedHint && <div class="mg-hint">{releasedHint}</div>}

          {(tensionReasons.length > 0 || !releasedByLatestTick) && (
            <div class="mg-tension-reasons">
              {tensionReasons.length === 0 ? (
                <span class="mg-hint">抽取新楼层后，这里会展示驱动世界变化的势能归因。</span>
              ) : (
                tensionReasons.map((reason, idx) => (
                  <span
                    key={`${reason.kind}-${idx}`}
                    class={`mg-reason-pill ${
                      reason.delta > 0
                        ? 'mg-reason-pill--up'
                        : reason.delta < 0
                          ? 'mg-reason-pill--down'
                          : 'mg-reason-pill--flat'
                    }`}
                    title={TENSION_KIND_LABELS[reason.kind]}
                  >
                    <strong class="mg-mono">
                      {reason.delta > 0 ? `+${reason.delta}` : reason.delta}
                    </strong>
                    <span>{reason.description}</span>
                  </span>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Compact Quick Action Bar + Perspective Switch */}
      <div class="mg-sim-action-bar">
        <div class="mg-row" style={{ gap: '7px', flexWrap: 'wrap' }}>
          {simJob ? (
            <>
              <span class="mg-badge mg-badge--event" style={{ padding: '5px 10px' }}>
                <Loader2 size={13} class="mg-spin" />
                <span>
                  #{simJob.floorId} {SIM_JOB_STAGE_LABELS[simJob.stage] ?? '推演中'}
                </span>
              </span>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--danger"
                onClick={() => controller.cancelSimulationJob()}
              >
                <Square size={12} />
                取消推演
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={!simAvail.canRunSim}
                title={simAvail.disabledReason ?? '基于当前局势推演一拍'}
                onClick={handleRunRipple}
              >
                <Orbit size={13} />
                推演一拍
              </button>

              <button
                type="button"
                class="mg-btn mg-btn--sm"
                disabled={!simAvail.canRunTimeLeap}
                title={
                  !timeProgressionEnabled
                    ? '请先在「推演策略」启用时间推进模块'
                    : (simAvail.disabledReason ?? '跳过一段时间进行大跨度推演')
                }
                onClick={() => {
                  if (!simAvail.canRunTimeLeap) return;
                  setLeapError(null);
                  setLeapOpen(true);
                }}
              >
                <FastForward size={13} />
                时光跃迁
              </button>
            </>
          )}

          <button
            type="button"
            class="mg-btn mg-btn--sm"
            onClick={() => setSeedDrawerOpen(true)}
          >
            <Send size={13} />
            天命指令
            {pendingSeedCount > 0 && (
              <span class="mg-subnav-count mg-mono mg-subnav-count--loop">{pendingSeedCount}</span>
            )}
          </button>

          <button
            type="button"
            class="mg-btn mg-btn--sm"
            disabled={!state.chatId}
            onClick={handleOpenPreviewDrawer}
          >
            <FileCode2 size={13} />
            注入预览
          </button>

          <button
            type="button"
            class="mg-btn mg-btn--sm mg-btn--ghost"
            disabled={!state.chatId || resettingSim}
            title="清空当前聊天的所有推演记录（保留记忆图谱）"
            onClick={() => setConfirmResetSim((prev) => !prev)}
          >
            <Trash2 size={13} />
            清空推演
          </button>
        </div>

        <PerspectiveToggle value={perspective} onChange={onPerspectiveChange} />
      </div>

      {/* Lightweight Reset Confirmation */}
      {confirmResetSim && (
        <div class="mg-card mg-sim-confirm-strip">
          <span style={{ fontSize: '12.5px' }}>
            清空当前聊天的推演条目、势能与冷却（保留记忆图谱）？
          </span>
          <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              class="mg-btn mg-btn--xs mg-btn--danger"
              disabled={resettingSim || !state.chatId}
              onClick={() => void handleConfirmResetSim()}
            >
              {resettingSim ? <Loader2 size={12} class="mg-spin" /> : <Trash2 size={12} />}
              {resettingSim ? '清空中…' : '确认清空'}
            </button>
            <button
              type="button"
              class="mg-btn mg-btn--xs mg-btn--ghost"
              disabled={resettingSim}
              onClick={() => setConfirmResetSim(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Lightweight Behind-the-Scenes Chronicle / Ripple Feed */}
      <div class="mg-card mg-section-card">
        <div class="mg-row-between" style={{ marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h3 class="mg-section-heading" style={{ marginBottom: '2px', fontSize: '15px' }}>
              最近动态与幕后涟漪
            </h3>
            <p class="mg-hint" style={{ margin: 0 }}>
              {perspective === 'player'
                ? '当前为玩家迷雾视角，仅呈现已透出的风声、表象与时间推移。'
                : '当前为上帝视角，完整呈现每拍推演的编年简报与幕后变动。'}
            </p>
          </div>
          <span class="mg-badge mg-mono">{renderedTicks.length} 拍记录</span>
        </div>

        {renderedTicks.length === 0 ? (
          <div class="mg-sim-empty-inline">
            <Sparkles size={18} style={{ color: 'var(--mg-ink-faint)' }} />
            <div>还没有推演记录。点击上方「推演一拍」或继续对话让世界自然转动。</div>
          </div>
        ) : (
          <div class="mg-chronicle-feed">
            {renderedTicks
              .slice(0, 20)
              .map(({ tick, visibleItems, hiddenLatentCount, floorId, timeLabel }) => (
                <div key={tick.id} class="mg-tick-card">
                  <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                      <span
                        class={`mg-badge ${
                          tick.mode === 'epoch'
                            ? 'mg-badge--event'
                            : tick.mode === 'ripple'
                              ? 'mg-badge--loop'
                              : ''
                        }`}
                      >
                        {SIM_MODE_LABELS[tick.mode]}
                      </span>
                      {floorId !== undefined && <span class="mg-badge mg-mono">#{floorId}</span>}
                      {timeLabel && (
                        <span class="mg-badge mg-badge--entity">
                          <Clock size={11} />
                          {timeLabel}
                        </span>
                      )}
                    </div>
                    <span class="mg-hint mg-mono">{formatTickTime(tick.createdAt)}</span>
                  </div>

                  {perspective === 'god' && tick.chronicle && (
                    <p class="mg-tick-chronicle mg-serif">{tick.chronicle}</p>
                  )}

                  {visibleItems.length > 0 && (
                    <div class="mg-tick-items">
                      {visibleItems.map(({ group, kind, item, projectedItem, displayVisibility }) => (
                        <div key={`${group}-${item.id}`} class="mg-tick-item-row">
                          <span class="mg-badge">{kind}</span>
                          <span class="mg-hint">[{SIM_VISIBILITY_LABELS[displayVisibility]}]</span>
                          <span class="mg-tick-item-text">
                            {perspective === 'god'
                              ? item.summary
                              : projectedItem.observableSummary?.trim() ||
                                '察觉到一丝微妙异动，尚不明朗。'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {perspective === 'player' &&
                    (hiddenLatentCount > 0 || (tick.chronicle && visibleItems.length === 0)) && (
                      <div class="mg-tick-mist-note">
                        <CloudFog size={13} />
                        <span>
                          {hiddenLatentCount > 0
                            ? `另有 ${hiddenLatentCount} 条幕后暗流隐于迷雾中`
                            : '本拍编年详情仅在上帝视角可见'}
                        </span>
                      </div>
                    )}
                </div>
              ))}
          </div>
        )}
      </div>

      {/* FocusDrawer 1: Time Leap Form */}
      <FocusDrawer
        open={leapOpen && simAvail.canRunTimeLeap}
        title="时光跃迁推演"
        subtitle="跳过一段时间，让离场人物、势力格局与事件钟按跨越时长同步演进。"
        width="md"
        onClose={() => setLeapOpen(false)}
        footer={
          <>
            <span class="mg-hint">跃迁将触发一次大跨度世界推演（Epoch）</span>
            <div class="mg-row" style={{ gap: '8px' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => setLeapOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={!simAvail.canRunTimeLeap}
                onClick={() => handleConfirmLeap()}
              >
                <FastForward size={13} />
                开始跃迁推演
              </button>
            </div>
          </>
        }
      >
        <form class="mg-col" style={{ gap: '14px' }} onSubmit={handleConfirmLeap}>
          <div class="mg-drawer-section">
            <div class="mg-drawer-section-title">快捷跨度</div>
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              {[1, 3, 7].map((d) => (
                <button
                  key={d}
                  type="button"
                  class={`mg-chip ${!leapJump.trim() && leapDays === String(d) ? 'mg-chip--active' : ''}`}
                  onClick={() => {
                    setLeapJump('');
                    setLeapDays(String(d));
                    setLeapError(null);
                  }}
                >
                  +{d} 天
                </button>
              ))}
              <button
                type="button"
                class={`mg-chip ${!leapJump.trim() && leapDays === '' ? 'mg-chip--active' : ''}`}
                onClick={() => {
                  setLeapJump('');
                  setLeapDays('');
                  setLeapError(null);
                }}
              >
                同日换时段
              </button>
            </div>
          </div>

          <div class="mg-drawer-section">
            <div class="mg-drawer-section-title">目标时段</div>
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class={`mg-chip ${leapSlot === '' ? 'mg-chip--active' : ''}`}
                onClick={() => setLeapSlot('')}
              >
                不限
              </button>
              {TIME_SLOTS.map((slot) => (
                <button
                  key={slot}
                  type="button"
                  class={`mg-chip ${leapSlot === slot ? 'mg-chip--active' : ''}`}
                  onClick={() => {
                    setLeapSlot(slot);
                    setLeapError(null);
                  }}
                >
                  {slot}
                </button>
              ))}
            </div>
          </div>

          <div class="mg-form-grid">
            <div class="mg-field">
              <label class="mg-label">自定义天数</label>
              <input
                type="number"
                min={1}
                step={1}
                class="mg-input mg-mono"
                placeholder={leapJump.trim() ? '已由大跨度接管' : '留空表示不跨日'}
                disabled={leapJump.trim().length > 0}
                value={leapDays}
                onInput={(e) => {
                  setLeapDays((e.target as HTMLInputElement).value);
                  setLeapError(null);
                }}
              />
            </div>
            <div class="mg-field">
              <label class="mg-label">自定义大跨度（如“半月后”）</label>
              <input
                type="text"
                class="mg-input"
                placeholder="填此项会替代天数，如：数月后"
                value={leapJump}
                onInput={(e) => {
                  setLeapJump((e.target as HTMLInputElement).value);
                  setLeapError(null);
                }}
              />
            </div>
            <div class="mg-field mg-form-span-2">
              <label class="mg-label">历法注脚（可选）</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：秋分夜、元历三年冬"
                value={leapAnchor}
                onInput={(e) => setLeapAnchor((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          {leapError && (
            <div class="mg-alert mg-alert--danger" role="alert">
              <span>{leapError}</span>
            </div>
          )}
        </form>
      </FocusDrawer>

      {/* FocusDrawer 2: World Injection Text Preview */}
      <FocusDrawer
        open={previewOpen}
        title="世界推演注入预览"
        subtitle="查看下一次发送消息时将注入给正文主模型的 ChronoWeave World Live 文本与暗流拦截情况。"
        width="lg"
        headerBadge={
          injectionSnapshot ? (
            <span class="mg-badge mg-badge--entity mg-mono">
              {injectionSnapshot.estimatedTokens} / {simSettings.injectTokenBudget}t
            </span>
          ) : undefined
        }
        onClose={() => setPreviewOpen(false)}
        footer={
          <>
            <span class="mg-hint">暗流条目永远留在幕后，不会剧透给正文模型</span>
            <div class="mg-row" style={{ gap: '8px' }}>
              {injectionSnapshot?.promptText && (
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => void handleCopyPreview()}
                >
                  {copiedPreview ? <Check size={13} /> : <Copy size={13} />}
                  {copiedPreview ? '已复制' : '一键复制'}
                </button>
              )}
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={previewing || !state.chatId}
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
          {!injectionSnapshot ? (
            <div class="mg-sim-empty-inline">
              {previewing ? (
                <>
                  <Loader2 size={16} class="mg-spin" />
                  <span>正在生成世界脉搏注入预览…</span>
                </>
              ) : (
                <>
                  <Eye size={16} style={{ color: 'var(--mg-ink-faint)' }} />
                  <span>点击下方「刷新预览」检验本次实际送入主模型的世界脉搏文本。</span>
                </>
              )}
            </div>
          ) : (
            <>
              <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <span class="mg-badge mg-badge--entity mg-mono">
                  占用 {injectionSnapshot.estimatedTokens} / {simSettings.injectTokenBudget} tokens
                </span>
                <span class="mg-badge mg-badge--success mg-mono">
                  注入条目 {injectionSnapshot.injectedItemIds.length}
                </span>
                <span class="mg-badge mg-badge--tom mg-mono">
                  已拦截暗流 {injectionSnapshot.suppressedLatentCount} 条
                </span>
              </div>

              {injectionSnapshot.promptText ? (
                <pre class="mg-wire-pre">{injectionSnapshot.promptText}</pre>
              ) : (
                <div class="mg-alert mg-alert--info">
                  <span>
                    {simSettings.injectStyle === 'silent'
                      ? '当前注入风格为「静默记录」，仅保留后台记录，不向主模型注入文本。'
                      : '当前没有符合条件的「风声 / 浮现」外部迹象，本次不产生注入。'}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      </FocusDrawer>

      {/* FocusDrawer 3: Director Seeds Composer & List */}
      <FocusDrawer
        open={seedDrawerOpen}
        title="天命指令"
        subtitle="埋下一条幕后方向指引，下次推演时世界会自然将其纳入局势演进。"
        width="md"
        headerBadge={
          pendingSeedCount > 0 ? (
            <span class="mg-badge mg-badge--loop mg-mono">待触发 {pendingSeedCount}</span>
          ) : undefined
        }
        onClose={() => setSeedDrawerOpen(false)}
      >
        <div class="mg-col" style={{ gap: '16px' }}>
          <form class="mg-col" style={{ gap: '10px' }} onSubmit={handleAddSeed}>
            <div class="mg-field">
              <label class="mg-label">指令内容</label>
              <textarea
                class="mg-textarea"
                rows={3}
                placeholder="例如：北境商路因大雪中断，城中粮价暗中上涨，各方开始囤货…"
                value={seedText}
                onInput={(e) => setSeedText((e.target as HTMLTextAreaElement).value)}
              />
            </div>

            <div class="mg-form-grid">
              <div class="mg-field">
                <label class="mg-label">初始可见度</label>
                <select
                  class="mg-select"
                  aria-label="指令初始可见度"
                  value={seedVisibility}
                  onChange={(e) =>
                    setSeedVisibility((e.target as HTMLSelectElement).value as SimulationVisibility)
                  }
                >
                  <option value="latent">暗流（幕后埋线）</option>
                  <option value="rumor">风声（侧面传闻）</option>
                  <option value="surfaced">浮现（明面动向）</option>
                </select>
              </div>

              {entitiesList.length > 0 && (
                <div class="mg-field">
                  <label class="mg-label">关联人物/势力（可选）</label>
                  <select
                    class="mg-select"
                    aria-label="关联实体"
                    value={seedEntityPick}
                    onChange={(e) => {
                      const id = (e.target as HTMLSelectElement).value;
                      if (id && !seedEntityIds.includes(id)) {
                        setSeedEntityIds((prev) => [...prev, id]);
                      }
                      setSeedEntityPick('');
                    }}
                  >
                    <option value="">+ 选择关联实体</option>
                    {entitiesList
                      .filter((ent) => !seedEntityIds.includes(ent.id))
                      .map((ent) => (
                        <option key={ent.id} value={ent.id}>
                          {ent.name}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            {seedEntityIds.length > 0 && (
              <div class="mg-tag-list">
                {seedEntityIds.map((id) => (
                  <span key={id} class="mg-tag-pill">
                    <span>{resolveEntityName(graph, id)}</span>
                    <button
                      type="button"
                      aria-label="移除关联实体"
                      onClick={() => setSeedEntityIds((prev) => prev.filter((item) => item !== id))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {seedError && (
              <div class="mg-alert mg-alert--danger" role="alert">
                <span>{seedError}</span>
              </div>
            )}

            <div class="mg-row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="submit"
                class="mg-btn mg-btn--sm mg-btn--primary"
                disabled={!seedText.trim() || submittingSeed}
              >
                {submittingSeed ? <Loader2 size={13} class="mg-spin" /> : <Send size={13} />}
                投放指令
              </button>
            </div>
          </form>

          <hr class="mg-divider" />

          <div class="mg-col" style={{ gap: '8px' }}>
            <div class="mg-row-between">
              <span class="mg-drawer-section-title" style={{ margin: 0 }}>
                已投放指令（{sortedSeeds.length}）
              </span>
              {perspective === 'player' && (
                <span class="mg-hint">玩家视角下隐藏暗流指令原文</span>
              )}
            </div>

            {sortedSeeds.length === 0 ? (
              <div class="mg-sim-empty-inline">
                <Sparkles size={15} style={{ color: 'var(--mg-ink-faint)' }} />
                <span>暂无已投放的天命指令。</span>
              </div>
            ) : (
              <div class="mg-seed-list" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
                {sortedSeeds.map((seed) => {
                  const isPending = seed.status === 'pending';
                  const isCancelling = cancellingSeedId === seed.id;
                  const isVeiledLatent = perspective === 'player' && seed.visibility === 'latent';
                  return (
                    <div
                      key={seed.id}
                      class={`mg-seed-item ${seed.status === 'cancelled' ? 'mg-seed-item--muted' : ''}`}
                    >
                      {isVeiledLatent ? (
                        <>
                          <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
                            <span
                              class={`mg-badge ${
                                isPending
                                  ? 'mg-badge--loop'
                                  : seed.status === 'triggered'
                                    ? 'mg-badge--success'
                                    : 'mg-badge--muted'
                              }`}
                            >
                              {isPending ? '待触发' : seed.status === 'triggered' ? '已融入推演' : '已取消'}
                            </span>
                            <span class="mg-badge mg-badge--tom">
                              <CloudFog size={11} />
                              存在隐秘导演指令
                            </span>
                          </div>
                          <button
                            type="button"
                            class="mg-btn mg-btn--xs mg-btn--ghost"
                            onClick={() => onPerspectiveChange('god')}
                          >
                            <Eye size={11} />
                            切上帝视角
                          </button>
                        </>
                      ) : (
                        <>
                          <div class="mg-col" style={{ gap: '5px', flex: 1, minWidth: 0 }}>
                            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                              <span
                                class={`mg-badge ${
                                  isPending
                                    ? 'mg-badge--loop'
                                    : seed.status === 'triggered'
                                      ? 'mg-badge--success'
                                      : 'mg-badge--muted'
                                }`}
                              >
                                {isPending ? '待触发' : seed.status === 'triggered' ? '已融入推演' : '已取消'}
                              </span>
                              <VisibilityBadge visibility={seed.visibility} />
                              {seed.involvedEntityIds.map((eid) => (
                                <span key={eid} class="mg-badge">
                                  {resolveEntityName(graph, eid)}
                                </span>
                              ))}
                            </div>
                            <div class="mg-seed-text">{seed.instruction}</div>
                          </div>

                          {isPending && (
                            <button
                              type="button"
                              class="mg-btn mg-btn--xs mg-btn--ghost"
                              disabled={isCancelling}
                              onClick={() => void handleCancelSeed(seed.id)}
                            >
                              {isCancelling ? <Loader2 size={11} class="mg-spin" /> : <X size={11} />}
                              取消
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </FocusDrawer>
    </div>
  );
}
