import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Ban,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  CloudFog,
  Compass,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  GitBranch,
  GitCompareArrows,
  History,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Radio,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  X,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getHostContext } from '../../../st/hostBridge';
import {
  isCovenantStageEnabledForChat,
  type ContinuityAlert,
  type ContinuityAlertKind,
  type ContinuityAlertResolution,
  type ContinuityAlertSeverity,
  type CovenantDraftInput,
  type CovenantKind,
  type CovenantKnowledgeStatus,
  type CovenantLifecycle,
  type CovenantParticipantKnowledge,
  type CovenantRecord,
  type MemoGraphController,
  type MemoGraphRuntimeState,
  type ProjectedGraph,
  type ReconciledFactUpdate,
  type SimulationItemGroup,
  type SwipeBranchDiffReport,
  type SwipeChange,
  type SwipeCovenant,
  type SwipeEdge,
  type SwipeFact,
  type SwipeSimulationItem,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import {
  ALERT_KIND_LABELS,
  ALERT_RESOLUTION_LABELS,
  ALERT_SEVERITY_LABELS,
  COVENANT_KIND_LABELS,
  COVENANT_KNOWLEDGE_LABELS,
  COVENANT_LIFECYCLE_LABELS,
  COVENANT_OPPORTUNITY_MODE_LABELS,
  COVENANT_OUTCOME_LABELS,
  DELTA_STATUS_LABELS,
  EDGE_KIND_LABELS,
  EPISTEMIC_GUARD_MODE_OPTIONS,
  SIM_VISIBILITY_LABELS,
  SWIPE_DIFF_DIMENSION_LABELS,
} from '../../components/labels';
import {
  PerspectiveToggle,
  resolveEntityName,
  type SimPerspective,
} from './SimulationEmptyState';

type CovenantStagePanel = 'covenants' | 'stage' | 'sentinel' | 'diff';
type CovenantFilter = 'all' | 'awaiting' | 'active' | 'inactive' | 'vetoed';
type SwipeDiffDimension = SwipeBranchDiffReport['divergences'][number];

interface CovenantStageViewProps {
  state: MemoGraphRuntimeState;
  controller: MemoGraphController;
  perspective: SimPerspective;
  onPerspectiveChange: (next: SimPerspective) => void;
}

type ManualCovenantLifecycle = Exclude<CovenantLifecycle, 'awaiting_response'>;

const COVENANT_KINDS = Object.keys(COVENANT_KIND_LABELS) as CovenantKind[];
const ALERT_KINDS = Object.keys(ALERT_KIND_LABELS) as ContinuityAlertKind[];
const MANUAL_COVENANT_LIFECYCLES = (
  Object.keys(COVENANT_LIFECYCLE_LABELS) as CovenantLifecycle[]
).filter((lc): lc is ManualCovenantLifecycle => lc !== 'awaiting_response');
const COVENANT_KNOWLEDGE_STATUSES = Object.keys(
  COVENANT_KNOWLEDGE_LABELS,
) as CovenantKnowledgeStatus[];
const SWIPE_DIMENSIONS: readonly SwipeDiffDimension[] = [
  'facts',
  'epistemic',
  'states',
  'covenants',
  'simulation',
];

const SIM_GROUP_SHORT_LABELS: Record<SimulationItemGroup, string> = {
  npcAgendas: '人物动向',
  factionStates: '势力格局',
  eventClocks: '事件钟',
  causalBeats: '因果涟漪',
};

const RECONCILED_KIND_LABELS: Record<ReconciledFactUpdate['kind'], string> = {
  resolved_loop: '伏笔已结案',
  broken_loop: '伏笔已破局',
  invalidated_state: '状态已失效',
  contradiction: '事实校正',
};

function createManualCovenantId(): string {
  return `covenant::manual::${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function parseCuesInput(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，、;\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function getLifecycleBadgeClass(lifecycle: CovenantLifecycle): string {
  if (lifecycle === 'awaiting_response') return 'mg-badge--event';
  if (lifecycle === 'armed' || lifecycle === 'answered') return 'mg-badge--success';
  if (lifecycle === 'intercepted') return 'mg-badge--tom';
  if (lifecycle === 'missed') return 'mg-badge--warning';
  if (lifecycle === 'broken') return 'mg-badge--danger';
  return 'mg-badge--muted';
}

function getSeverityBadgeClass(severity: ContinuityAlertSeverity): string {
  if (severity === 'high') return 'mg-badge--danger';
  if (severity === 'medium') return 'mg-badge--warning';
  return 'mg-badge--entity';
}

function getResolutionBadgeClass(resolution: ContinuityAlertResolution): string {
  if (resolution === 'open') return 'mg-badge--event';
  if (resolution === 'confirmed_retcon') return 'mg-badge--tom';
  if (resolution === 'marked_guess') return 'mg-badge--loop';
  if (resolution === 'resolved') return 'mg-badge--success';
  return 'mg-badge--muted';
}

function copyTextFallback(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    });
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  return Promise.resolve();
}

function renderStageLines(text: string) {
  return text.split('\n').map((line, idx) => {
    if (/^@[A-Z0-9_]+/.test(line.trim())) {
      return (
        <div key={idx} class="mg-wire-section-head">
          {line}
        </div>
      );
    }
    if (line.trim().startsWith('ChronoWeave Stage')) {
      return (
        <div key={idx} class="mg-wire-comment">
          {line}
        </div>
      );
    }
    return <div key={idx}>{line || '\u00A0'}</div>;
  });
}

function summarizeEventAtom(graph: ProjectedGraph | null, eventId: string): string {
  const ev = graph?.events.get(eventId);
  if (!ev) return eventId;
  return `#${ev.floorId} ${ev.atom}`;
}

function renderChangeTag(change: SwipeChange<unknown>): { label: string; cls: string } {
  if (!change.before && change.after) return { label: '新增', cls: 'mg-swipe-tag--added' };
  if (change.before && !change.after) return { label: '移除', cls: 'mg-swipe-tag--removed' };
  return { label: '变更', cls: 'mg-swipe-tag--modified' };
}

function describeSimItem(graph: ProjectedGraph | null, item: SwipeSimulationItem): string {
  const parts: string[] = [];
  if (item.title) parts.push(item.title);
  if (item.entityId) parts.push(resolveEntityName(graph, item.entityId));
  if (item.goal) parts.push(`目标：${item.goal}`);
  if (item.stance) parts.push(`立场：${item.stance}`);
  if (item.summary) parts.push(item.summary);
  if (item.visibility) parts.push(`[${SIM_VISIBILITY_LABELS[item.visibility]}]`);
  return parts.join(' · ') || SIM_GROUP_SHORT_LABELS[item.group];
}

export function CovenantStageView({
  state,
  controller,
  perspective,
  onPerspectiveChange,
}: CovenantStageViewProps) {
  const graph = state.projectedGraph;
  const projectedCovenants = state.projectedCovenants ?? null;
  const alerts = state.continuityAlerts ?? [];
  const briefing =
    state.lastStageBriefing && state.lastStageBriefing.chatId === state.chatId
      ? state.lastStageBriefing
      : null;
  const covSettings = state.settings.covenant;
  const covEnabledForChat = isCovenantStageEnabledForChat(covSettings, state.chatId);

  const [activePanel, setActivePanel] = useState<CovenantStagePanel>('covenants');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Panel 1: Living Covenants state
  const [covenantFilter, setCovenantFilter] = useState<CovenantFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const createDrawerSessionRef = useRef(0);
  const currentExpectedBranch = useMemo(
    () =>
      state.chronicle.map((item) => {
        const proseHash = graph?.floorProseHashes?.get(item.floorId);
        return {
          floorId: item.floorId,
          swipeId: item.swipeId,
          ...(proseHash !== undefined ? { proseHash } : {}),
        };
      }),
    [state.chronicle, graph?.floorProseHashes],
  );
  const openCreateDrawer = () => {
    createDrawerSessionRef.current += 1;
    setCreateOpen(true);
  };
  const closeCreateDrawer = (reset = false) => {
    createDrawerSessionRef.current += 1;
    if (reset) resetCreateForm();
    setCreateOpen(false);
  };
  const [selectedCovenantId, setSelectedCovenantId] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    id: string;
    branchSignature: string;
  } | null>(null);
  const [participantEditorTarget, setParticipantEditorTarget] = useState<{
    id: string;
    branchSignature: string;
  } | null>(null);

  // Create Covenant draft form (inside Create FocusDrawer)
  const [draftTitle, setDraftTitle] = useState('');
  const [draftKind, setDraftKind] = useState<CovenantKind>('secret_signal');
  const [draftSignal, setDraftSignal] = useState('');
  const [draftMeaning, setDraftMeaning] = useState('');
  const [draftExpectedResponse, setDraftExpectedResponse] = useState('');
  const [draftTriggerContext, setDraftTriggerContext] = useState('');
  const [draftSceneCues, setDraftSceneCues] = useState('');
  const [draftOriginQuote, setDraftOriginQuote] = useState('');
  const [draftCooldown, setDraftCooldown] = useState('3');
  const [draftProactive, setDraftProactive] = useState(true);
  const [draftInitiatorIds, setDraftInitiatorIds] = useState<string[]>([]);
  const [draftParticipantIds, setDraftParticipantIds] = useState<string[]>([]);

  // Edit Covenant form (inside Detail FocusDrawer)
  const [editTitle, setEditTitle] = useState('');
  const [editKind, setEditKind] = useState<CovenantKind>('secret_signal');
  const [editSignal, setEditSignal] = useState('');
  const [editMeaning, setEditMeaning] = useState('');
  const [editExpectedResponse, setEditExpectedResponse] = useState('');
  const [editTriggerContext, setEditTriggerContext] = useState('');
  const [editSceneCues, setEditSceneCues] = useState('');
  const [editOriginQuote, setEditOriginQuote] = useState('');
  const [editLifecycle, setEditLifecycle] = useState<ManualCovenantLifecycle | null>(null);
  const [editCooldown, setEditCooldown] = useState('3');
  const [editInitiatorIds, setEditInitiatorIds] = useState<string[]>([]);

  // Participant knowledge editor (inside Detail FocusDrawer)
  const [partEntityId, setPartEntityId] = useState('');
  const [partStatus, setPartStatus] = useState<CovenantKnowledgeStatus>('learned');
  const [partFloor, setPartFloor] = useState('0');
  const [partDetail, setPartDetail] = useState('');

  // Panel 2: Cognitive Stage Live state
  const [stageQuery, setStageQuery] = useState('');
  const [previewingStage, setPreviewingStage] = useState(false);
  const [stagePromptOpen, setStagePromptOpen] = useState(false);
  const [copiedStage, setCopiedStage] = useState(false);

  // Panel 3: Continuity Sentinel state
  const [sentinelFilter, setSentinelFilter] = useState<'open' | 'all'>('open');
  const [sentinelKindFilter, setSentinelKindFilter] = useState<'all' | ContinuityAlertKind>('all');
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [alertNoteDraft, setAlertNoteDraft] = useState('');

  // Panel 4: Swipe Causal Diff state
  const [selectedDiffFloor, setSelectedDiffFloor] = useState<number | null>(null);
  const [computingDiff, setComputingDiff] = useState(false);
  const [diffReportState, setDiffReportState] = useState<{
    report: SwipeBranchDiffReport;
    branchSignature: string;
  } | null>(null);
  const [expandedSwipeTexts, setExpandedSwipeTexts] = useState<Record<number, boolean>>({});

  const activeBranchSignature = useMemo(() => {
    if (!state.chatId) return '';
    const chroniclePath = state.chronicle
      .map((item) => `${item.floorId}:${item.swipeId}`)
      .join('|');
    const activeSwipes =
      projectedCovenants && projectedCovenants.chatId === state.chatId
        ? projectedCovenants.activeFloorSwipes
        : null;
    const swipesPath = activeSwipes
      ? activeSwipes.map((s) => `${s.floorId}:${s.swipeId}:${s.proseHash ?? ''}`).join('|')
      : '';
    return `${state.chatId}::${chroniclePath}::${swipesPath}`;
  }, [state.chatId, projectedCovenants, state.chronicle]);

  const chatIdRef = useRef(state.chatId);
  chatIdRef.current = state.chatId;
  const branchSignatureRef = useRef(activeBranchSignature);
  branchSignatureRef.current = activeBranchSignature;
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const selectedCovenantIdRef = useRef(selectedCovenantId);
  selectedCovenantIdRef.current = selectedCovenantId;
  const editingTargetRef = useRef(editingTarget);
  editingTargetRef.current = editingTarget;
  const participantEditorTargetRef = useRef(participantEditorTarget);
  participantEditorTargetRef.current = participantEditorTarget;
  const diffRequestIdRef = useRef(0);
  const stagePreviewRequestIdRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  const resetCreateForm = () => {
    setDraftTitle('');
    setDraftKind('secret_signal');
    setDraftSignal('');
    setDraftMeaning('');
    setDraftExpectedResponse('');
    setDraftTriggerContext('');
    setDraftSceneCues('');
    setDraftOriginQuote('');
    setDraftCooldown('3');
    setDraftProactive(true);
    setDraftInitiatorIds([]);
    setDraftParticipantIds([]);
  };

  const resetEditForm = () => {
    setEditingTarget(null);
    setEditTitle('');
    setEditKind('secret_signal');
    setEditSignal('');
    setEditMeaning('');
    setEditExpectedResponse('');
    setEditTriggerContext('');
    setEditSceneCues('');
    setEditOriginQuote('');
    setEditLifecycle(null);
    setEditCooldown('3');
    setEditInitiatorIds([]);
  };

  const resetParticipantForm = () => {
    setParticipantEditorTarget(null);
    setPartEntityId('');
    setPartStatus('learned');
    setPartFloor('0');
    setPartDetail('');
  };

  const closeCovenantDrawer = () => {
    setSelectedCovenantId(null);
    setConfirmDeleteId(null);
    resetEditForm();
    resetParticipantForm();
  };

  const latestFloorId = useMemo(() => {
    const chronicleFloor = state.chronicle.at(-1)?.floorId;
    const covFloor = projectedCovenants?.activeFloorSwipes.at(-1)?.floorId;
    return chronicleFloor ?? covFloor ?? 0;
  }, [state.chronicle, projectedCovenants?.activeFloorSwipes]);

  // Full reset on chat switch
  useEffect(() => {
    diffRequestIdRef.current += 1;
    stagePreviewRequestIdRef.current += 1;
    createDrawerSessionRef.current += 1;
    setActionError(null);
    setBusyKey(null);
    setCreateOpen(false);
    resetCreateForm();
    setSelectedCovenantId(null);
    setConfirmResetOpen(false);
    setConfirmDeleteId(null);
    resetEditForm();
    resetParticipantForm();
    setStageQuery('');
    setPreviewingStage(false);
    setStagePromptOpen(false);
    setCopiedStage(false);
    setSentinelKindFilter('all');
    setSelectedAlertId(null);
    setAlertNoteDraft('');
    setComputingDiff(false);
    setDiffReportState(null);
    setSelectedDiffFloor(null);
    setExpandedSwipeTexts({});
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [state.chatId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Full branch draft & drawer reset on same-chat Swipe / branch switch
  useEffect(() => {
    diffRequestIdRef.current += 1;
    stagePreviewRequestIdRef.current += 1;
    createDrawerSessionRef.current += 1;
    setCreateOpen(false);
    resetCreateForm();
    closeCovenantDrawer();
    setConfirmResetOpen(false);
    setStagePromptOpen(false);
    setPreviewingStage(false);
    setSentinelKindFilter('all');
    setSelectedAlertId(null);
    setAlertNoteDraft('');
    setComputingDiff(false);
    setDiffReportState(null);
    setExpandedSwipeTexts({});
  }, [activeBranchSignature]);

  const characterEntities = useMemo(() => {
    if (!graph) return [];
    return [...graph.entities.values()]
      .filter((e) => e.kind === 'character')
      .sort((a, b) => b.lastFloor - a.lastFloor || a.name.localeCompare(b.name));
  }, [graph]);

  const allCovenants = useMemo(() => {
    const list = [...(projectedCovenants?.covenants.values() ?? [])];
    const order: Record<CovenantLifecycle, number> = {
      awaiting_response: 0,
      armed: 1,
      dormant: 2,
      answered: 3,
      intercepted: 4,
      missed: 5,
      broken: 6,
      retired: 7,
    };
    list.sort((a, b) => {
      const av = a.vetoed ? 1 : 0;
      const bv = b.vetoed ? 1 : 0;
      if (av !== bv) return av - bv;
      if (order[a.lifecycle] !== order[b.lifecycle]) return order[a.lifecycle] - order[b.lifecycle];
      return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    });
    return list;
  }, [projectedCovenants]);

  const selectedCovenant = useMemo(
    () => (selectedCovenantId ? allCovenants.find((c) => c.id === selectedCovenantId) ?? null : null),
    [allCovenants, selectedCovenantId],
  );

  const selectedAlert = useMemo(
    () => (selectedAlertId ? alerts.find((a) => a.id === selectedAlertId) ?? null : null),
    [alerts, selectedAlertId],
  );

  const awaitingCount = useMemo(
    () => allCovenants.filter((c) => !c.vetoed && c.lifecycle === 'awaiting_response').length,
    [allCovenants],
  );

  const filteredCovenants = useMemo(() => {
    if (covenantFilter === 'all') return allCovenants;
    if (covenantFilter === 'awaiting') {
      return allCovenants.filter((c) => !c.vetoed && c.lifecycle === 'awaiting_response');
    }
    if (covenantFilter === 'active') {
      return allCovenants.filter(
        (c) => !c.vetoed && c.lifecycle !== 'retired' && c.lifecycle !== 'broken',
      );
    }
    if (covenantFilter === 'inactive') {
      return allCovenants.filter(
        (c) => !c.vetoed && (c.lifecycle === 'retired' || c.lifecycle === 'broken'),
      );
    }
    return allCovenants.filter((c) => Boolean(c.vetoed));
  }, [allCovenants, covenantFilter]);

  const openAlerts = useMemo(() => alerts.filter((a) => a.resolution === 'open'), [alerts]);

  const sentinelStatusAlerts = useMemo(
    () => (sentinelFilter === 'open' ? openAlerts : alerts),
    [alerts, openAlerts, sentinelFilter],
  );

  const sentinelKindOptions = useMemo(() => {
    const counts = new Map<ContinuityAlertKind, number>();
    for (const alert of sentinelStatusAlerts) {
      counts.set(alert.kind, (counts.get(alert.kind) ?? 0) + 1);
    }
    return ALERT_KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0).map((kind) => ({
      kind,
      count: counts.get(kind)!,
    }));
  }, [sentinelStatusAlerts]);

  const showSentinelKindFilter =
    sentinelStatusAlerts.length > 0 &&
    (sentinelKindOptions.length >= 2 ||
      sentinelKindOptions.some((opt) => opt.kind === 'epistemic_leak'));

  const effectiveSentinelKindFilter: 'all' | ContinuityAlertKind =
    sentinelKindFilter !== 'all' &&
    showSentinelKindFilter &&
    sentinelKindOptions.some((opt) => opt.kind === sentinelKindFilter)
      ? sentinelKindFilter
      : 'all';

  const sortedAlerts = useMemo(() => {
    const sevOrder: Record<ContinuityAlertSeverity, number> = { high: 0, medium: 1, low: 2 };
    const source =
      effectiveSentinelKindFilter === 'all'
        ? sentinelStatusAlerts
        : sentinelStatusAlerts.filter((a) => a.kind === effectiveSentinelKindFilter);
    return [...source].sort((a, b) => {
      const ao = a.resolution === 'open' ? 0 : 1;
      const bo = b.resolution === 'open' ? 0 : 1;
      if (ao !== bo) return ao - bo;
      if (sevOrder[a.severity] !== sevOrder[b.severity]) {
        return sevOrder[a.severity] - sevOrder[b.severity];
      }
      return b.floorId - a.floorId || b.createdAt - a.createdAt;
    });
  }, [sentinelStatusAlerts, effectiveSentinelKindFilter]);

  const visibleOpenAlerts = useMemo(
    () => sortedAlerts.filter((a) => a.resolution === 'open'),
    [sortedAlerts],
  );

  const alertSeverityCounts = useMemo(() => {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const alert of openAlerts) {
      if (alert.severity === 'high') high += 1;
      else if (alert.severity === 'medium') medium += 1;
      else low += 1;
    }
    return { high, medium, low };
  }, [openAlerts]);

  const swipeFloorCandidates = useMemo(() => {
    const hostChat = getHostContext()?.chat;
    const multiSwipe: Array<{
      floorId: number;
      speaker: string;
      swipeCount: number;
      activeSwipeId: number;
      extracted: boolean;
      preview: string;
    }> = [];
    const otherExtracted: typeof multiSwipe = [];
    const fallbackFloors: typeof multiSwipe = [];

    for (let i = state.chronicle.length - 1; i >= 0; i -= 1) {
      const item = state.chronicle[i];
      const hostMsg = hostChat?.[item.floorId];
      const swipeCount = Math.max(hostMsg?.swipes?.length ?? 1, item.swipeId + 1);
      const extracted =
        item.status === 'ok' || item.status === 'stale_mvu' || item.status === 'stale_edit';
      const entry = {
        floorId: item.floorId,
        speaker: item.speaker || (item.role === 'user' ? '用户' : '角色'),
        swipeCount,
        activeSwipeId: item.swipeId,
        extracted,
        preview: item.previewText.replace(/\s+/g, ' ').trim().slice(0, 28),
      };
      if (swipeCount > 1) {
        multiSwipe.push(entry);
      } else if (extracted) {
        otherExtracted.push(entry);
      } else {
        fallbackFloors.push(entry);
      }
    }

    return { multiSwipe, otherExtracted, fallbackFloors };
  }, [state.chronicle]);

  // Close dangling editors / drawers if target disappears from current projection
  useEffect(() => {
    if (selectedCovenantId && !allCovenants.some((c) => c.id === selectedCovenantId)) {
      closeCovenantDrawer();
      return;
    }
    if (editingTarget && !allCovenants.some((c) => c.id === editingTarget.id)) {
      resetEditForm();
    }
    if (
      participantEditorTarget &&
      !allCovenants.some((c) => c.id === participantEditorTarget.id)
    ) {
      resetParticipantForm();
    }
    if (confirmDeleteId && !allCovenants.some((c) => c.id === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
  }, [allCovenants, selectedCovenantId, editingTarget, participantEditorTarget, confirmDeleteId]);

  useEffect(() => {
    if (selectedAlertId && !alerts.some((a) => a.id === selectedAlertId)) {
      setSelectedAlertId(null);
      setAlertNoteDraft('');
    }
  }, [alerts, selectedAlertId]);

  useEffect(() => {
    if (
      sentinelKindFilter !== 'all' &&
      (!showSentinelKindFilter || !sentinelKindOptions.some((opt) => opt.kind === sentinelKindFilter))
    ) {
      setSentinelKindFilter('all');
    }
  }, [sentinelKindFilter, sentinelKindOptions, showSentinelKindFilter]);

  const diffReport =
    diffReportState &&
    diffReportState.branchSignature === activeBranchSignature &&
    diffReportState.report.chatId === state.chatId &&
    (selectedDiffFloor === null || diffReportState.report.floorId === selectedDiffFloor)
      ? diffReportState.report
      : null;

  useEffect(() => {
    const allIds = new Set(state.chronicle.map((c) => c.floorId));
    if (selectedDiffFloor !== null && allIds.has(selectedDiffFloor)) return;
    const defaultFloor =
      swipeFloorCandidates.multiSwipe[0]?.floorId ??
      swipeFloorCandidates.otherExtracted[0]?.floorId ??
      swipeFloorCandidates.fallbackFloors[0]?.floorId ??
      null;
    setSelectedDiffFloor(defaultFloor);
    setDiffReportState((prev) => (prev && prev.report.floorId === defaultFloor ? prev : null));
  }, [state.chronicle, swipeFloorCandidates, selectedDiffFloor]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    setBusyKey(key);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig
      ) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyKey((cur) => (cur === key ? null : cur));
    }
  };

  const toggleDraftInitiator = (entityId: string) => {
    setDraftInitiatorIds((prev) => {
      const exists = prev.includes(entityId);
      const next = exists ? prev.filter((id) => id !== entityId) : [...prev, entityId];
      if (!exists) {
        setDraftParticipantIds((parts) => (parts.includes(entityId) ? parts : [...parts, entityId]));
      }
      return next;
    });
  };

  const toggleDraftParticipant = (entityId: string) => {
    setDraftParticipantIds((prev) => {
      const exists = prev.includes(entityId);
      if (exists) {
        setDraftInitiatorIds((inits) => inits.filter((id) => id !== entityId));
        return prev.filter((id) => id !== entityId);
      }
      return [...prev, entityId];
    });
  };

  const handleCreateCovenant = async (e?: Event) => {
    e?.preventDefault();
    if (!controller.applyCovenantAction) return;
    const title = draftTitle.trim();
    const signal = draftSignal.trim();
    const meaning = draftMeaning.trim();
    if (!title || !signal || !meaning) {
      setActionError('请至少填写「默契标题」、「可观察暗号」与「真实含义」。');
      return;
    }
    const cooldown = Math.max(0, Math.min(50, Math.floor(Number(draftCooldown) || 0)));
    const currentGraph = graphRef.current;
    const validInitIds =
      currentGraph && currentGraph.chatId === state.chatId
        ? draftInitiatorIds.filter((id) => currentGraph.entities.has(id))
        : draftInitiatorIds;
    const validPartIds =
      currentGraph && currentGraph.chatId === state.chatId
        ? draftParticipantIds.filter((id) => currentGraph.entities.has(id))
        : draftParticipantIds;
    const participantIds = [...new Set([...validPartIds, ...validInitIds])];
    const draft: CovenantDraftInput = {
      id: createManualCovenantId(),
      title,
      kind: draftKind,
      signal,
      meaning,
      expectedResponse: draftExpectedResponse.trim() || '按约定自然回应',
      triggerContext: draftTriggerContext.trim() || signal,
      sceneCues: parseCuesInput(draftSceneCues),
      initiatorIds: validInitIds,
      participantIds,
      originQuote: draftOriginQuote.trim() || undefined,
      cooldownFloors: cooldown,
      allowProactiveInitiation: draftProactive,
    };

    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    const startedCreateSession = createDrawerSessionRef.current;
    const expectedBranch = currentExpectedBranch;
    await runAction('create-covenant', async () => {
      await controller.applyCovenantAction!({ type: 'create', draft }, { expectedBranch });
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig &&
        createDrawerSessionRef.current === startedCreateSession
      ) {
        closeCreateDrawer(true);
      }
    });
  };

  const openCovenantDrawer = (record: CovenantRecord, startEditing = false) => {
    setSelectedCovenantId(record.id);
    setConfirmDeleteId(null);
    resetParticipantForm();
    if (startEditing) {
      beginEditCovenant(record);
    } else {
      resetEditForm();
    }
  };

  const beginEditCovenant = (record: CovenantRecord) => {
    setEditingTarget({ id: record.id, branchSignature: activeBranchSignature });
    setEditTitle(record.title);
    setEditKind(record.kind);
    setEditSignal(record.signal);
    setEditMeaning(record.meaning);
    setEditExpectedResponse(record.expectedResponse);
    setEditTriggerContext(record.triggerContext);
    setEditSceneCues(record.sceneCues.join('、'));
    setEditOriginQuote(record.originQuote ?? '');
    setEditLifecycle(null);
    setEditCooldown(String(record.cooldownFloors));
    setEditInitiatorIds([...record.initiatorIds]);
  };

  const handleSaveEditCovenant = async (record: CovenantRecord) => {
    if (!controller.applyCovenantAction) return;
    if (
      !editingTarget ||
      editingTarget.id !== record.id ||
      editingTarget.branchSignature !== activeBranchSignature
    ) {
      return;
    }
    const cooldown = Math.max(0, Math.min(50, Math.floor(Number(editCooldown) || 0)));
    const patch: Partial<CovenantRecord> = {
      title: editTitle.trim() || record.title,
      kind: editKind,
      signal: editSignal.trim() || record.signal,
      meaning: editMeaning.trim() || record.meaning,
      expectedResponse: editExpectedResponse.trim() || record.expectedResponse,
      triggerContext: editTriggerContext.trim() || record.triggerContext,
      sceneCues: parseCuesInput(editSceneCues),
      originQuote: editOriginQuote.trim() || undefined,
      cooldownFloors: cooldown,
      initiatorIds: editInitiatorIds,
    };
    if (
      record.lifecycle !== 'awaiting_response' &&
      editLifecycle !== null &&
      editLifecycle !== record.lifecycle
    ) {
      patch.lifecycle = editLifecycle;
    }

    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    const expectedBranch = currentExpectedBranch;
    await runAction(`edit:${record.id}`, async () => {
      await controller.applyCovenantAction!({ type: 'edit', id: record.id, patch }, { expectedBranch });
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig &&
        editingTargetRef.current?.id === record.id
      ) {
        resetEditForm();
      }
    });
  };

  const handleSafeLifecycleTransition = async (
    record: CovenantRecord,
    lifecycle: 'armed' | 'missed' | 'retired',
  ) => {
    if (!controller.applyCovenantAction) return;
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    const expectedBranch = currentExpectedBranch;
    await runAction(`lifecycle:${record.id}`, async () => {
      await controller.applyCovenantAction!(
        {
          type: 'set_lifecycle',
          id: record.id,
          lifecycle,
        },
        { expectedBranch },
      );
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig &&
        editingTargetRef.current?.id === record.id
      ) {
        setEditLifecycle(null);
      }
    });
  };

  const openParticipantEditor = (
    record: CovenantRecord,
    existing?: CovenantParticipantKnowledge,
  ) => {
    setParticipantEditorTarget({ id: record.id, branchSignature: activeBranchSignature });
    if (existing) {
      setPartEntityId(existing.entityId);
      setPartStatus(existing.status);
      setPartFloor(String(existing.acquiredAtFloor));
      setPartDetail(existing.detail ?? '');
    } else {
      const existingIds = new Set(record.participants.map((p) => p.entityId));
      const candidate =
        characterEntities.find((e) => !existingIds.has(e.id)) ?? characterEntities[0];
      setPartEntityId(candidate?.id ?? '');
      setPartStatus('learned');
      setPartFloor(String(latestFloorId));
      setPartDetail('');
    }
  };

  const handleSaveParticipant = async (record: CovenantRecord) => {
    if (!controller.applyCovenantAction) return;
    if (
      !participantEditorTarget ||
      participantEditorTarget.id !== record.id ||
      participantEditorTarget.branchSignature !== activeBranchSignature
    ) {
      return;
    }
    if (!partEntityId.trim()) {
      setActionError('请选择要更新认知状态的角色实体。');
      return;
    }
    const floorNum = Math.max(0, Math.floor(Number(partFloor) || 0));
    const participant: CovenantParticipantKnowledge = {
      entityId: partEntityId.trim(),
      status: partStatus,
      acquiredAtFloor: floorNum,
      detail: partDetail.trim() || undefined,
    };
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    const expectedBranch = currentExpectedBranch;
    await runAction(`part:${record.id}`, async () => {
      await controller.applyCovenantAction!(
        {
          type: 'upsert_participant',
          id: record.id,
          participant,
        },
        { expectedBranch },
      );
      if (
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig &&
        participantEditorTargetRef.current?.id === record.id
      ) {
        resetParticipantForm();
      }
    });
  };

  const handlePreviewStage = async () => {
    if (!controller.previewCognitiveStage || previewingStage) return;
    const startedChatId = state.chatId;
    const requestId = ++stagePreviewRequestIdRef.current;
    setPreviewingStage(true);
    setActionError(null);
    try {
      await controller.previewCognitiveStage(stageQuery.trim() || undefined);
    } catch (err) {
      if (
        stagePreviewRequestIdRef.current === requestId &&
        chatIdRef.current === startedChatId
      ) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (stagePreviewRequestIdRef.current === requestId) {
        setPreviewingStage(false);
      }
    }
  };

  const handleCopyStagePrompt = async () => {
    if (!briefing?.promptText) return;
    await copyTextFallback(briefing.promptText);
    setCopiedStage(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedStage(false);
      copyTimerRef.current = null;
    }, 1600);
  };

  const openAlertDrawer = (alert: ContinuityAlert) => {
    setSelectedAlertId(alert.id);
    setAlertNoteDraft(alert.resolutionNote ?? '');
  };

  const handleResolveAlert = (
    alert: ContinuityAlert,
    resolution: ContinuityAlertResolution,
    note?: string,
  ) => {
    if (!controller.resolveContinuityAlert) return;
    const trimmedNote = note !== undefined ? note.trim() || undefined : undefined;
    const expectedBranch = currentExpectedBranch;
    void runAction(`alert:${alert.id}`, () =>
      controller.resolveContinuityAlert!(alert.id, resolution, trimmedNote, { expectedBranch }),
    );
  };

  const handleBatchDismissAlerts = () => {
    if (!controller.resolveContinuityAlerts || visibleOpenAlerts.length === 0 || busyKey !== null) {
      return;
    }
    const targetIds = visibleOpenAlerts.map((a) => a.id);
    const expectedBranch = currentExpectedBranch;
    void runAction('alerts:batch-dismiss', () =>
      controller.resolveContinuityAlerts!(targetIds, 'dismissed', undefined, { expectedBranch }),
    );
  };

  const handleComputeSwipeDiff = async () => {
    if (!controller.computeSwipeDiff || selectedDiffFloor === null || computingDiff) return;
    const startedChatId = state.chatId;
    const startedBranchSig = activeBranchSignature;
    const targetFloor = selectedDiffFloor;
    const requestId = ++diffRequestIdRef.current;
    setComputingDiff(true);
    setActionError(null);
    try {
      const report = await controller.computeSwipeDiff(targetFloor);
      if (
        diffRequestIdRef.current === requestId &&
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig
      ) {
        setDiffReportState(report ? { report, branchSignature: startedBranchSig } : null);
        setExpandedSwipeTexts({});
      }
    } catch (err) {
      if (
        diffRequestIdRef.current === requestId &&
        chatIdRef.current === startedChatId &&
        branchSignatureRef.current === startedBranchSig
      ) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (diffRequestIdRef.current === requestId) {
        setComputingDiff(false);
      }
    }
  };

  const handleResetCovenants = async () => {
    if (!controller.resetCovenants) return;
    const startedChatId = state.chatId;
    await runAction('reset-covenants', async () => {
      await controller.resetCovenants!();
      if (chatIdRef.current === startedChatId) {
        setConfirmResetOpen(false);
      }
    });
  };

  if (!state.chatId) {
    return (
      <div class="mg-page mg-page--narrow">
        <div class="mg-sim-onboarding">
          <div class="mg-empty-emblem">
            <KeyRound size={24} />
          </div>
          <h2 class="mg-empty-title">请先打开一段对话</h2>
          <p class="mg-empty-desc">
            在 SillyTavern 进入任意角色或群聊对话后，即可管理角色间的私人默契、预览本轮认知舞台、裁决防吃书告警并对比多
            Swipe 世界线分叉。
          </p>
        </div>
      </div>
    );
  }

  const stageBudget = Math.max(1, covSettings.injectTokenBudget || 480);
  const stageTokenPct = briefing
    ? Math.min(100, Math.round((briefing.estimatedTokens / stageBudget) * 100))
    : 0;

  const isDrawerCovEditing = Boolean(
    selectedCovenant &&
      editingTarget?.id === selectedCovenant.id &&
      editingTarget.branchSignature === activeBranchSignature,
  );
  const isDrawerCovPartEditing = Boolean(
    selectedCovenant &&
      participantEditorTarget?.id === selectedCovenant.id &&
      participantEditorTarget.branchSignature === activeBranchSignature,
  );
  const isDrawerCovBusy = Boolean(
    selectedCovenant && busyKey !== null && busyKey.endsWith(selectedCovenant.id),
  );

  return (
    <div class="mg-page mg-page--narrow">
      {(!state.settings.enabled || !covEnabledForChat) && (
        <div class="mg-alert mg-alert--warning">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '8px' }}>
            <span>
              {!state.settings.enabled
                ? 'ChronoWeave 插件总开关已停用，默契捕获与舞台注入已暂停。'
                : '当前对话已暂停「默契与认知舞台」注入，仍可自由管理已有默契与查看历史世界线差分。'}
            </span>
            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={() => controller.setSimulationTab('policy')}
            >
              <SlidersHorizontal size={13} />
              前往策略配置
            </button>
          </div>
        </div>
      )}

      {/* Top Focused 4-Panel Switcher */}
      <div class="mg-cov-topbar">
        <div class="mg-segment-bar" role="tablist" aria-label="默契与舞台面板切换">
          <button
            type="button"
            role="tab"
            aria-selected={activePanel === 'covenants'}
            class={`mg-segment-pill ${activePanel === 'covenants' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setActivePanel('covenants')}
          >
            <KeyRound size={14} />
            <span>默契名录</span>
            <span class="mg-mono mg-hint">{allCovenants.length}</span>
            {awaitingCount > 0 && (
              <span
                class="mg-subnav-count mg-mono mg-subnav-count--loop"
                title={`${awaitingCount} 条等待回应`}
              >
                {awaitingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activePanel === 'stage'}
            class={`mg-segment-pill ${activePanel === 'stage' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setActivePanel('stage')}
          >
            <Radio size={14} />
            <span>本轮舞台</span>
            {briefing && <span class="mg-mono mg-hint">{briefing.estimatedTokens}t</span>}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activePanel === 'sentinel'}
            class={`mg-segment-pill ${activePanel === 'sentinel' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setActivePanel('sentinel')}
          >
            <ShieldAlert size={14} />
            <span>哨兵告警</span>
            {openAlerts.length > 0 ? (
              <span
                class={`mg-subnav-count mg-mono ${
                  alertSeverityCounts.high > 0
                    ? 'mg-subnav-count--error'
                    : 'mg-subnav-count--warn'
                }`}
              >
                {openAlerts.length}
              </span>
            ) : (
              <span class="mg-mono mg-hint">{alerts.length}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activePanel === 'diff'}
            class={`mg-segment-pill ${activePanel === 'diff' ? 'mg-segment-pill--active' : ''}`}
            onClick={() => setActivePanel('diff')}
          >
            <GitCompareArrows size={14} />
            <span>Swipe 差分</span>
          </button>
        </div>

        <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
          <span
            class="mg-badge mg-badge--entity"
            title={EPISTEMIC_GUARD_MODE_OPTIONS[covSettings.epistemicGuardMode].desc}
          >
            认知防护：{EPISTEMIC_GUARD_MODE_OPTIONS[covSettings.epistemicGuardMode].label}
          </span>
          <button
            type="button"
            class="mg-btn mg-btn--xs mg-btn--ghost"
            onClick={() => controller.setSimulationTab('policy')}
          >
            <SlidersHorizontal size={12} />
            策略
          </button>
        </div>
      </div>

      {actionError && (
        <div class="mg-alert mg-alert--danger" role="alert">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div class="mg-row-between" style={{ flex: 1, gap: '8px' }}>
            <span>{actionError}</span>
            <button
              type="button"
              class="mg-icon-btn"
              aria-label="关闭错误提示"
              onClick={() => setActionError(null)}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* ====================================================================
          PANEL 1: LIVING COVENANTS (默契名录 — Compact Summary Cards + Drawers)
         ==================================================================== */}
      {activePanel === 'covenants' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          <div class="mg-sim-action-bar">
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              {(
                [
                  { id: 'all', label: `全部 (${allCovenants.length})` },
                  { id: 'awaiting', label: `待回应 (${awaitingCount})` },
                  { id: 'active', label: '活跃可用' },
                  { id: 'inactive', label: '封存/破裂' },
                  { id: 'vetoed', label: '已否决' },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  class={`mg-chip ${covenantFilter === chip.id ? 'mg-chip--active' : ''}`}
                  onClick={() => setCovenantFilter(chip.id)}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                onClick={openCreateDrawer}
              >
                <Plus size={13} />
                新建默契
              </button>

              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--ghost"
                disabled={busyKey === 'reset-covenants'}
                onClick={() => setConfirmResetOpen((v) => !v)}
              >
                <Trash2 size={13} />
                清空覆盖
              </button>
            </div>
          </div>

          {confirmResetOpen && (
            <div class="mg-card mg-sim-confirm-strip">
              <span style={{ fontSize: '12.5px' }}>
                清空当前对话的全部手动默契创建、修改、锁定、知情状态调整与哨兵裁决覆盖？（不影响原始图谱记忆）
              </span>
              <div class="mg-row" style={{ gap: '8px' }}>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--danger"
                  disabled={busyKey === 'reset-covenants'}
                  onClick={() => void handleResetCovenants()}
                >
                  {busyKey === 'reset-covenants' ? (
                    <Loader2 size={12} class="mg-spin" />
                  ) : (
                    <Trash2 size={12} />
                  )}
                  确认清空覆盖
                </button>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--ghost"
                  onClick={() => setConfirmResetOpen(false)}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {filteredCovenants.length === 0 ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem">
                <KeyRound size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                {allCovenants.length === 0 ? '尚无私人默契记录' : '当前筛选下没有匹配的默契'}
              </h3>
              <p class="mg-empty-desc" style={{ maxWidth: '480px' }}>
                {allCovenants.length === 0
                  ? '可在「记忆星图」选中任意事件节点点击「缔结为私人默契」，点击「新建默契」手动录入，或在对话中自然约定暗号由副模型自动捕获。'
                  : '切换上方筛选胶囊查看其他状态的默契记录。'}
              </p>
              {allCovenants.length === 0 && (
                <div class="mg-empty-actions">
                  <button
                    type="button"
                    class="mg-btn mg-btn--accent"
                    onClick={openCreateDrawer}
                  >
                    <Plus size={14} />
                    新建默契
                  </button>
                  <button
                    type="button"
                    class="mg-btn"
                    onClick={() => {
                      controller.setActiveDomain('memory');
                      controller.setMemoryTab('atlas');
                    }}
                  >
                    <Compass size={14} />
                    前往记忆星图
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div class="mg-cov-grid">
              {filteredCovenants.map((record) => {
                const isAwaiting = !record.vetoed && record.lifecycle === 'awaiting_response';
                const pending = record.pendingOffer;
                const deadlineFloor = pending
                  ? pending.offeredAtFloor + pending.expiresAfterFloors
                  : 0;
                const remainingFloors = pending ? Math.max(0, deadlineFloor - latestFloorId) : 0;

                return (
                  <article
                    key={record.id}
                    class={`mg-card mg-sim-summary-card ${isAwaiting ? 'mg-cov-card--awaiting' : ''} ${
                      record.vetoed ? 'mg-cov-card--vetoed' : ''
                    }`}
                    onClick={() => openCovenantDrawer(record, false)}
                  >
                    {/* Header: Title + Core Badges */}
                    <div class="mg-sim-summary-head">
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                        <strong class="mg-serif mg-sim-card-title">{record.title}</strong>
                        <span class={`mg-badge ${getLifecycleBadgeClass(record.lifecycle)}`}>
                          {COVENANT_LIFECYCLE_LABELS[record.lifecycle]}
                        </span>
                        {record.locked && (
                          <span class="mg-badge mg-badge--loop">
                            <Lock size={10} />
                            锁定
                          </span>
                        )}
                        {record.vetoed && <span class="mg-badge mg-badge--danger">否决</span>}
                      </div>
                      <span class="mg-badge mg-badge--entity" style={{ flexShrink: 0 }}>
                        {COVENANT_KIND_LABELS[record.kind]}
                      </span>
                    </div>

                    {/* Live Pending Offer Strip */}
                    {pending && !record.vetoed && (
                      <div class="mg-cov-pending-banner mg-cov-pending-banner--compact">
                        <span class="mg-row" style={{ gap: '6px', minWidth: 0 }}>
                          <span class="mg-pulse-dot" />
                          <span class="mg-truncate">
                            {resolveEntityName(graph, pending.offeredByEntityId)} @#{pending.offeredAtFloor}：「
                            {pending.signalText}」
                          </span>
                        </span>
                        <span class="mg-mono" style={{ fontSize: '11px', flexShrink: 0 }}>
                          {remainingFloors > 0 ? `余 ${remainingFloors} 楼` : '即将过期'}
                        </span>
                      </div>
                    )}

                    {/* Signal Tag + 1-2 Line Meaning Summary */}
                    <div class="mg-sim-summary-body">
                      <div class="mg-cov-signal-line">
                        <span class="mg-cov-signal-tag">暗号</span>
                        <span class="mg-serif mg-truncate">{record.signal}</span>
                      </div>
                      <p class="mg-sim-summary mg-line-clamp-2">{record.meaning}</p>
                    </div>

                    {/* Participants & Action Footer */}
                    <div class="mg-sim-summary-footer">
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                        {record.participants.slice(0, 3).map((p) => (
                          <span key={p.entityId} class="mg-badge mg-badge--muted">
                            {resolveEntityName(graph, p.entityId)}
                          </span>
                        ))}
                        {record.participants.length > 3 && (
                          <span class="mg-hint mg-mono">+{record.participants.length - 3}</span>
                        )}
                        {record.participants.length === 0 && (
                          <span class="mg-hint">未绑定角色</span>
                        )}
                        {record.history.length > 0 && (
                          <span class="mg-hint mg-mono">· {record.history.length} 次互动</span>
                        )}
                      </div>

                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          openCovenantDrawer(record, false);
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
        </div>
      )}

      {/* ====================================================================
          PANEL 2: COGNITIVE STAGE LIVE (本轮舞台 — Compact Overview + Prompt Drawer)
         ==================================================================== */}
      {activePanel === 'stage' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          <div class="mg-card mg-section-card" style={{ padding: '14px 16px' }}>
            <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <input
                type="text"
                class="mg-input"
                style={{ flex: '1 1 260px' }}
                placeholder="输入可选测试台词或情境（留空则使用当前对话上下文）…"
                value={stageQuery}
                onInput={(e) => setStageQuery((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handlePreviewStage();
                  }
                }}
              />
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={previewingStage || !controller.previewCognitiveStage}
                onClick={() => void handlePreviewStage()}
              >
                {previewingStage ? <Loader2 size={13} class="mg-spin" /> : <Radio size={13} />}
                {previewingStage ? '编译中…' : '预览本轮舞台'}
              </button>
              {briefing && (
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => setStagePromptOpen(true)}
                >
                  <FileCode2 size={13} />
                  编译原文
                </button>
              )}
            </div>
            <div class="mg-hint" style={{ marginTop: '6px' }}>
              零额外模型调用，即时预览将通过 <code>chronoweave_stage</code> 注入给正文主模型的本轮认知边界、活跃默契契机与伏笔节奏。
            </div>
          </div>

          {!briefing ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem">
                <Radio size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                尚无本轮认知舞台快照
              </h3>
              <p class="mg-empty-desc">
                点击上方「预览本轮舞台」，即可即时查看当前发言者、在场角色认知边界、命中的私人默契契机与编译简报。
              </p>
              <button
                type="button"
                class="mg-btn mg-btn--accent"
                disabled={previewingStage || !controller.previewCognitiveStage}
                onClick={() => void handlePreviewStage()}
              >
                <Radio size={14} />
                立即预览本轮舞台
              </button>
            </div>
          ) : (
            <>
              {/* Compact Overview Strip */}
              <div class="mg-card mg-section-card" style={{ padding: '15px 18px' }}>
                <div class="mg-col" style={{ gap: '11px' }}>
                  <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <div class="mg-row" style={{ gap: '7px', flexWrap: 'wrap' }}>
                      <span class="mg-serif" style={{ fontWeight: 700, fontSize: '15px' }}>
                        舞台态势总览
                      </span>
                      <span class="mg-badge mg-mono">基准 #{briefing.floorId}</span>
                      <span
                        class={`mg-badge ${
                          briefing.perspective.mode === 'character'
                            ? 'mg-badge--tom'
                            : 'mg-badge--entity'
                        }`}
                      >
                        {briefing.perspective.mode === 'character'
                          ? `角色受限视角（${
                              (briefing.perspective.entityIds ?? [])
                                .map((id) => resolveEntityName(graph, id))
                                .join('、') || '已隔离'
                            }）`
                          : `全知视野 · ${EPISTEMIC_GUARD_MODE_OPTIONS[covSettings.epistemicGuardMode].label}`}
                      </span>
                    </div>

                    <div class="mg-row" style={{ gap: '8px' }}>
                      <span class="mg-badge mg-mono">
                        {briefing.estimatedTokens} / {covSettings.injectTokenBudget}t ({stageTokenPct}%)
                      </span>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => setStagePromptOpen(true)}
                      >
                        <FileCode2 size={12} />
                        查看原文
                      </button>
                    </div>
                  </div>

                  <div class="mg-pulse-track" style={{ height: '6px', margin: 0 }}>
                    <div
                      class={`mg-pulse-fill ${stageTokenPct >= 88 ? 'mg-pulse-fill--hot' : ''}`}
                      style={{ width: `${stageTokenPct}%` }}
                    />
                  </div>

                  <div class="mg-stage-meta-grid">
                    <div class="mg-stage-meta-item">
                      <span class="mg-sim-kv-label">当前发言者</span>
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span class="mg-badge mg-badge--event">
                          {briefing.speakerEntityId
                            ? resolveEntityName(graph, briefing.speakerEntityId)
                            : state.draftedSpeakerName || '未锁定 / 自动推断'}
                        </span>
                        {state.draftedSpeakerName && (
                          <span class="mg-hint">群聊指派：{state.draftedSpeakerName}</span>
                        )}
                      </div>
                    </div>

                    <div class="mg-stage-meta-item">
                      <span class="mg-sim-kv-label">
                        在场角色（{briefing.onstageEntityIds.length}）
                      </span>
                      <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                        {briefing.onstageEntityIds.length === 0 ? (
                          <span class="mg-hint">暂无识别到的在场角色</span>
                        ) : (
                          briefing.onstageEntityIds.map((id) => (
                            <span key={id} class="mg-badge mg-badge--entity">
                              {resolveEntityName(graph, id)}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Active Covenant Opportunity */}
              {briefing.opportunity ? (
                <div class="mg-card mg-stage-opportunity-card">
                  <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <div class="mg-row" style={{ gap: '7px', flexWrap: 'wrap' }}>
                      <span class="mg-badge mg-badge--event">
                        <KeyRound size={11} />
                        {COVENANT_OPPORTUNITY_MODE_LABELS[briefing.opportunity.mode]}
                      </span>
                      <strong class="mg-serif" style={{ fontSize: '14.5px' }}>
                        {projectedCovenants?.covenants.get(briefing.opportunity.covenantId)?.title ??
                          briefing.opportunity.covenantId}
                      </strong>
                      <span class="mg-badge mg-badge--entity">
                        执行：{resolveEntityName(graph, briefing.opportunity.actorId)}
                      </span>
                    </div>
                    <span class="mg-badge mg-badge--loop mg-mono">
                      匹配分 {briefing.opportunity.score.toFixed(2)}
                    </span>
                  </div>
                  <div class="mg-stage-directive">{briefing.opportunity.directiveText}</div>
                </div>
              ) : (
                <div class="mg-alert mg-alert--info">
                  <KeyRound size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>
                    本轮未命中待触发或待回应的活跃默契契机（可能处于冷却中、无匹配情境或尚无在场知情角色）。
                  </span>
                </div>
              )}

              {/* Compact Key Highlights Grid */}
              <div class="mg-stage-grid">
                {/* Character Epistemic Lanes */}
                <div class="mg-card" style={{ padding: '13px 15px' }}>
                  <div class="mg-row-between" style={{ marginBottom: '8px' }}>
                    <h3 class="mg-section-heading mg-row" style={{ gap: '6px', margin: 0, fontSize: '13.5px' }}>
                      <Eye size={14} />
                      在场角色认知边界
                    </h3>
                    <span class="mg-badge mg-mono">{briefing.lanes.length}</span>
                  </div>

                  {briefing.lanes.length === 0 ? (
                    <div class="mg-hint">本轮无须注入额外角色认知边界。</div>
                  ) : (
                    <div class="mg-col" style={{ gap: '7px' }}>
                      {briefing.lanes.map((lane) => (
                        <div key={lane.entityId} class="mg-stage-lane-card">
                          <div class="mg-row-between" style={{ gap: '6px', flexWrap: 'wrap' }}>
                            <strong class="mg-serif" style={{ fontSize: '13px' }}>
                              {lane.name}
                            </strong>
                            <div class="mg-row mg-mono" style={{ gap: '4px', fontSize: '11px' }}>
                              <span class="mg-badge mg-badge--entity">
                                知 {lane.knownEventIds.length}
                              </span>
                              {lane.unawareEventIds.length > 0 && (
                                <span class="mg-badge mg-badge--danger">
                                  禁 {lane.unawareEventIds.length}
                                </span>
                              )}
                              {lane.misbelievedEventIds.length > 0 && (
                                <span class="mg-badge mg-badge--tom">
                                  误 {lane.misbelievedEventIds.length}
                                </span>
                              )}
                              {lane.concealedEventIds.length > 0 && (
                                <span class="mg-badge mg-badge--loop">
                                  瞒 {lane.concealedEventIds.length}
                                </span>
                              )}
                            </div>
                          </div>

                          {lane.unawareEventIds.length > 0 && (
                            <div class="mg-stage-lane-row">
                              <span class="mg-sim-kv-label" style={{ color: 'var(--mg-danger)' }}>
                                未知禁区
                              </span>
                              <div class="mg-col" style={{ gap: '2px', flex: 1, minWidth: 0 }}>
                                {lane.unawareEventIds.slice(0, 3).map((evId) => (
                                  <span key={evId} style={{ fontSize: '12px' }}>
                                    {summarizeEventAtom(graph, evId)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          {lane.misbelievedEventIds.length > 0 && (
                            <div class="mg-stage-lane-row">
                              <span class="mg-sim-kv-label" style={{ color: 'var(--mg-tom)' }}>
                                误信内容
                              </span>
                              <div class="mg-col" style={{ gap: '2px', flex: 1, minWidth: 0 }}>
                                {lane.misbelievedEventIds.slice(0, 3).map((evId) => (
                                  <span key={evId} style={{ fontSize: '12px' }}>
                                    {summarizeEventAtom(graph, evId)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          {lane.concealedEventIds.length > 0 && (
                            <div class="mg-stage-lane-row">
                              <span class="mg-sim-kv-label" style={{ color: 'var(--mg-loop)' }}>
                                正在隐瞒
                              </span>
                              <div class="mg-col" style={{ gap: '2px', flex: 1, minWidth: 0 }}>
                                {lane.concealedEventIds.slice(0, 3).map((evId) => (
                                  <span key={evId} style={{ fontSize: '12px' }}>
                                    {summarizeEventAtom(graph, evId)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Combined Compact Summary: Reconciled Facts, Loops & Trajectories */}
                <div class="mg-col" style={{ gap: '10px' }}>
                  <div class="mg-card" style={{ padding: '13px 15px' }}>
                    <div class="mg-row-between" style={{ marginBottom: '7px' }}>
                      <h3 class="mg-section-heading mg-row" style={{ gap: '6px', margin: 0, fontSize: '13.5px' }}>
                        <Bookmark size={14} />
                        到期 / 临近伏笔
                      </h3>
                      <span class="mg-badge mg-mono">{briefing.actionableLoops.length}</span>
                    </div>
                    {briefing.actionableLoops.length === 0 ? (
                      <div class="mg-hint">当前无临近或到期的未决伏笔。</div>
                    ) : (
                      <div class="mg-col" style={{ gap: '6px' }}>
                        {briefing.actionableLoops.map((loop) => (
                          <div key={loop.loopId} class="mg-stage-mini-item">
                            <div class="mg-row-between" style={{ gap: '6px' }}>
                              <strong style={{ fontSize: '12.5px' }}>{loop.description}</strong>
                              <span class="mg-badge mg-badge--loop mg-mono">
                                {loop.score.toFixed(1)}
                              </span>
                            </div>
                            {loop.triggerCondition && (
                              <div class="mg-hint">条件：{loop.triggerCondition}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div class="mg-card" style={{ padding: '13px 15px' }}>
                    <div class="mg-row-between" style={{ marginBottom: '7px' }}>
                      <h3 class="mg-section-heading mg-row" style={{ gap: '6px', margin: 0, fontSize: '13.5px' }}>
                        <CheckCircle2 size={14} />
                        已结案 / 失效校正
                      </h3>
                      <span class="mg-badge mg-mono">{briefing.reconciledFacts.length}</span>
                    </div>
                    {briefing.reconciledFacts.length === 0 ? (
                      <div class="mg-hint">本轮无截断记忆与新楼层之间的结案/失效校正。</div>
                    ) : (
                      <div class="mg-col" style={{ gap: '6px' }}>
                        {briefing.reconciledFacts.map((fact, idx) => (
                          <div key={`${fact.kind}-${idx}`} class="mg-stage-mini-item">
                            <div class="mg-row-between" style={{ gap: '6px' }}>
                              <span
                                class={`mg-badge ${
                                  fact.kind === 'resolved_loop'
                                    ? 'mg-badge--success'
                                    : fact.kind === 'broken_loop' || fact.kind === 'contradiction'
                                      ? 'mg-badge--danger'
                                      : 'mg-badge--warning'
                                }`}
                              >
                                {RECONCILED_KIND_LABELS[fact.kind]}
                              </span>
                              <span class="mg-mono mg-hint">#{fact.floorId}</span>
                            </div>
                            <div style={{ fontSize: '12.5px' }}>{fact.summary}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {briefing.trajectories.length > 0 && (
                    <div class="mg-card" style={{ padding: '13px 15px' }}>
                      <div class="mg-row-between" style={{ marginBottom: '7px' }}>
                        <h3 class="mg-section-heading mg-row" style={{ gap: '6px', margin: 0, fontSize: '13.5px' }}>
                          <GitBranch size={14} />
                          关系演化脉络
                        </h3>
                        <span class="mg-badge mg-mono">{briefing.trajectories.length}</span>
                      </div>
                      <div class="mg-col" style={{ gap: '6px' }}>
                        {briefing.trajectories.map((tr) => (
                          <div key={`${tr.fromId}:${tr.toId}`} class="mg-stage-mini-item">
                            <span class="mg-badge mg-badge--entity" style={{ alignSelf: 'flex-start' }}>
                              {resolveEntityName(graph, tr.fromId)} →{' '}
                              {resolveEntityName(graph, tr.toId)}
                            </span>
                            <div style={{ fontSize: '12.5px', lineHeight: 1.5 }}>{tr.summary}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ====================================================================
          PANEL 3: CONTINUITY SENTINEL (哨兵告警 — Compact Rows + Detail Drawer)
         ==================================================================== */}
      {activePanel === 'sentinel' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          <div class="mg-sim-action-bar mg-sim-filter-bar--stacked">
            <div class="mg-sim-filter-groups">
              <div class="mg-sim-filter-row">
                <button
                  type="button"
                  class={`mg-chip ${sentinelFilter === 'open' ? 'mg-chip--active' : ''}`}
                  onClick={() => setSentinelFilter('open')}
                >
                  仅待裁决 ({openAlerts.length})
                </button>
                <button
                  type="button"
                  class={`mg-chip ${sentinelFilter === 'all' ? 'mg-chip--active' : ''}`}
                  onClick={() => setSentinelFilter('all')}
                >
                  全部告警 ({alerts.length})
                </button>
              </div>

              {showSentinelKindFilter && (
                <div class="mg-sim-filter-row">
                  <button
                    type="button"
                    class={`mg-chip ${effectiveSentinelKindFilter === 'all' ? 'mg-chip--active' : ''}`}
                    onClick={() => setSentinelKindFilter('all')}
                  >
                    全部类型
                  </button>
                  {sentinelKindOptions.map(({ kind, count }) => (
                    <button
                      key={kind}
                      type="button"
                      class={`mg-chip ${effectiveSentinelKindFilter === kind ? 'mg-chip--active' : ''}`}
                      onClick={() => setSentinelKindFilter(kind)}
                    >
                      {ALERT_KIND_LABELS[kind]} ({count})
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span class="mg-badge mg-badge--danger mg-mono">
                高危 {alertSeverityCounts.high}
              </span>
              <span class="mg-badge mg-badge--warning mg-mono">
                中危 {alertSeverityCounts.medium}
              </span>
              <span class="mg-badge mg-badge--entity mg-mono">
                低危 {alertSeverityCounts.low}
              </span>
              {visibleOpenAlerts.length > 0 && controller.resolveContinuityAlerts && (
                <button
                  type="button"
                  class="mg-btn mg-btn--xs"
                  disabled={busyKey !== null}
                  onClick={handleBatchDismissAlerts}
                >
                  {busyKey === 'alerts:batch-dismiss' && <Loader2 size={11} class="mg-spin" />}
                  批量忽略当前 ({visibleOpenAlerts.length})
                </button>
              )}
            </div>
          </div>

          {!covSettings.continuityAuditEnabled && (
            <div class="mg-alert mg-alert--info">
              <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                自动防吃书与穿帮哨兵目前处于关闭状态，可在「推演策略」开启后在每次楼层抽取后自动巡检。
              </span>
            </div>
          )}

          {sortedAlerts.length === 0 ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem" style={{ color: 'var(--mg-success)' }}>
                <ShieldCheck size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                {alerts.length === 0 ? '当前世界线连续性良好' : '所有哨兵告警均已裁决完毕'}
              </h3>
              <p class="mg-empty-desc">
                {alerts.length === 0
                  ? '抽取楼层记忆时，哨兵会在本地毫秒级检测认知越权穿帮、既成事实吃书、默契违约与时间线异常。'
                  : '点击「全部告警」可回溯或修改此前的裁决结果。'}
              </p>
              {alerts.length > 0 && sentinelFilter === 'open' && (
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => setSentinelFilter('all')}
                >
                  查看全部告警 ({alerts.length})
                </button>
              )}
            </div>
          ) : (
            <div class="mg-col" style={{ gap: '8px' }}>
              {sortedAlerts.map((alert) => {
                const isBusy = busyKey === `alert:${alert.id}` || busyKey === 'alerts:batch-dismiss';
                const isOpen = alert.resolution === 'open';

                return (
                  <article
                    key={alert.id}
                    class={`mg-card mg-sentinel-row mg-sentinel-card--${alert.severity} ${
                      !isOpen ? 'mg-sentinel-card--resolved' : ''
                    }`}
                    onClick={() => openAlertDrawer(alert)}
                  >
                    <div class="mg-sentinel-row-main">
                      <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <span class={`mg-badge ${getSeverityBadgeClass(alert.severity)}`}>
                          {ALERT_SEVERITY_LABELS[alert.severity]}
                        </span>
                        <span class="mg-badge">{ALERT_KIND_LABELS[alert.kind]}</span>
                        <span class={`mg-badge ${getResolutionBadgeClass(alert.resolution)}`}>
                          {ALERT_RESOLUTION_LABELS[alert.resolution]}
                        </span>
                        <button
                          type="button"
                          class="mg-badge mg-mono"
                          title="跳转至 SillyTavern 原对话楼层"
                          onClick={(e) => {
                            e.stopPropagation();
                            controller.jumpToFloor(alert.floorId);
                          }}
                        >
                          #{alert.floorId}
                          <ExternalLink size={9} />
                        </button>
                      </div>

                      <div class="mg-sentinel-row-text">
                        <strong class="mg-serif" style={{ fontSize: '13.5px' }}>
                          {alert.title}
                        </strong>
                        <span class="mg-hint mg-line-clamp-1">{alert.summary}</span>
                      </div>
                    </div>

                    <div
                      class="mg-sentinel-row-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isOpen ? (
                        <>
                          <button
                            type="button"
                            class="mg-btn mg-btn--xs mg-btn--primary"
                            disabled={isBusy}
                            onClick={() => handleResolveAlert(alert, 'resolved')}
                          >
                            已修正
                          </button>
                          <button
                            type="button"
                            class="mg-btn mg-btn--xs mg-btn--ghost"
                            disabled={isBusy}
                            onClick={() => handleResolveAlert(alert, 'dismissed')}
                          >
                            忽略
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          class="mg-btn mg-btn--xs mg-btn--ghost"
                          disabled={isBusy}
                          onClick={() => handleResolveAlert(alert, 'open')}
                        >
                          <RotateCcw size={11} />
                          重开
                        </button>
                      )}
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        onClick={() => openAlertDrawer(alert)}
                      >
                        裁决
                        <ChevronRight size={11} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          PANEL 4: SWIPE CAUSAL DIFF (Swipe 差分)
         ==================================================================== */}
      {activePanel === 'diff' && (
        <div class="mg-col" style={{ gap: '12px' }}>
          <div class="mg-card mg-section-card" style={{ padding: '14px 16px' }}>
            <div class="mg-row" style={{ gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div class="mg-field" style={{ flex: '1 1 260px' }}>
                <label class="mg-label">
                  <span>选择要对比的楼层</span>
                  <span class="mg-hint mg-mono">
                    多 Swipe 楼层 {swipeFloorCandidates.multiSwipe.length}
                  </span>
                </label>
                <select
                  class="mg-select"
                  value={selectedDiffFloor !== null ? String(selectedDiffFloor) : ''}
                  disabled={state.chronicle.length === 0}
                  onChange={(e) => {
                    const val = (e.target as HTMLSelectElement).value;
                    const nextFloor = val === '' ? null : Number(val);
                    diffRequestIdRef.current += 1;
                    setSelectedDiffFloor(nextFloor);
                    setComputingDiff(false);
                    setDiffReportState(null);
                    setExpandedSwipeTexts({});
                  }}
                >
                  {state.chronicle.length === 0 && <option value="">暂无剧情楼层</option>}
                  {swipeFloorCandidates.multiSwipe.length > 0 && (
                    <optgroup label="多 Swipe 分叉楼层">
                      {swipeFloorCandidates.multiSwipe.map((item) => (
                        <option key={`multi-${item.floorId}`} value={String(item.floorId)}>
                          #{item.floorId} · {item.speaker}（{item.swipeCount} 个 Swipe）
                          {item.preview ? ` · ${item.preview}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {swipeFloorCandidates.otherExtracted.length > 0 && (
                    <optgroup label="其他已抽取楼层">
                      {swipeFloorCandidates.otherExtracted.map((item) => (
                        <option key={`ext-${item.floorId}`} value={String(item.floorId)}>
                          #{item.floorId} · {item.speaker}（当前 Swipe #{item.activeSwipeId}）
                          {item.preview ? ` · ${item.preview}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {swipeFloorCandidates.fallbackFloors.length > 0 && (
                    <optgroup label="其他楼层">
                      {swipeFloorCandidates.fallbackFloors.map((item) => (
                        <option key={`fb-${item.floorId}`} value={String(item.floorId)}>
                          #{item.floorId} · {item.speaker}
                          {item.preview ? ` · ${item.preview}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={
                  computingDiff ||
                  selectedDiffFloor === null ||
                  !controller.computeSwipeDiff
                }
                onClick={() => void handleComputeSwipeDiff()}
              >
                {computingDiff ? (
                  <Loader2 size={13} class="mg-spin" />
                ) : (
                  <GitCompareArrows size={13} />
                )}
                {computingDiff ? '对比中…' : '生成世界线差分'}
              </button>

              <PerspectiveToggle value={perspective} onChange={onPerspectiveChange} />
            </div>
          </div>

          {perspective === 'player' ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem">
                <CloudFog size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                世界线差分已在玩家视角下收起
              </h3>
              <p class="mg-empty-desc" style={{ maxWidth: '480px' }}>
                多 Swipe 因果差分涵盖各分支的既成事实、角色认知差（隐瞒/误信/未知）、状态关系、伏笔及幕后推演分叉，为防止剧透仅在上帝视角下展示。
              </p>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                onClick={() => onPerspectiveChange('god')}
              >
                切换至上帝视角查看差分
              </button>
            </div>
          ) : !diffReport ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem">
                <GitCompareArrows size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                多 Swipe 世界线因果差分
              </h3>
              <p class="mg-empty-desc" style={{ maxWidth: '480px' }}>
                选择拥有多个重抽分支（Swipe）的楼层并点击「生成世界线差分」，即可在共同前缀下并排对比各分支在既成事实、角色认知差、状态变化、私人默契与世界推演上的分叉。
              </p>
            </div>
          ) : diffReport.branches.length <= 1 ? (
            <div class="mg-card mg-cov-empty">
              <div class="mg-empty-emblem">
                <GitBranch size={24} />
              </div>
              <h3 class="mg-empty-title" style={{ fontSize: '16px' }}>
                第 #{diffReport.floorId} 楼当前仅有 {diffReport.branches.length} 条分支
              </h3>
              <p class="mg-empty-desc" style={{ maxWidth: '460px' }}>
                该楼层尚未产生多个 Swipe。你可以在 SillyTavern 中对该楼层重新生成多个回复并完成记忆抽取后，再回来对比各世界线的因果分叉。
              </p>
            </div>
          ) : (() => {
            return (
              <div class="mg-col" style={{ gap: '12px' }}>
                {/* 5-Dimension Divergence Summary */}
                <div class="mg-card" style={{ padding: '14px 16px' }}>
                  <div
                    class="mg-row-between"
                    style={{ gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}
                  >
                    <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                      <strong class="mg-serif" style={{ fontSize: '15px' }}>
                        第 #{diffReport.floorId} 楼世界线差分
                      </strong>
                      <span class="mg-badge mg-mono">共 {diffReport.branches.length} 个 Swipe</span>
                      {diffReport.activeSwipeId !== undefined && (
                        <span class="mg-badge mg-badge--success mg-mono">
                          当前激活：Swipe #{diffReport.activeSwipeId}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      onClick={() => controller.jumpToFloor(diffReport.floorId)}
                    >
                      <ExternalLink size={11} />
                      跳转该楼层
                    </button>
                  </div>

                  <div class="mg-swipe-diff-dims">
                    <span class="mg-sim-kv-label">五维分叉：</span>
                    {SWIPE_DIMENSIONS.map((dim) => {
                      const diverged = diffReport.divergences.includes(dim);
                      return (
                        <span
                          key={dim}
                          class={`mg-badge ${diverged ? 'mg-badge--event' : 'mg-badge--muted'}`}
                        >
                          {SWIPE_DIFF_DIMENSION_LABELS[dim]}
                          {diverged ? ' · 分叉' : ' · 一致'}
                        </span>
                      );
                    })}
                  </div>

                  {diffReport.divergences.length === 0 && (
                    <div class="mg-hint" style={{ marginTop: '8px' }}>
                      当前各 Swipe 的已抽取结构化记忆尚无分叉（若部分 Swipe 显示「未抽取」，切换至该
                      Swipe 并抽取记忆后即可看到完整因果差分）。
                    </div>
                  )}
                </div>

                {/* Stratified Side-by-Side Branch Cards */}
                <div class="mg-swipe-diff-grid">
                  {diffReport.branches.map((branch) => {
                    const isActive = branch.swipeId === diffReport.activeSwipeId;
                    const isTextExpanded = Boolean(expandedSwipeTexts[branch.swipeId]);
                    const totalChanges =
                      branch.facts.length +
                      branch.epistemic.length +
                      branch.states.length +
                      branch.covenants.length +
                      branch.simulation.length;

                    return (
                      <section
                        key={branch.swipeId}
                        class={`mg-card mg-swipe-branch-card ${
                          isActive ? 'mg-swipe-branch-card--active' : ''
                        }`}
                      >
                        <div class="mg-row-between" style={{ gap: '6px', flexWrap: 'wrap' }}>
                          <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                            <strong class="mg-serif" style={{ fontSize: '14.5px' }}>
                              Swipe #{branch.swipeId}
                            </strong>
                            {isActive && <span class="mg-badge mg-badge--success">当前激活</span>}
                          </div>
                          <span
                            class={`mg-badge ${
                              branch.status === 'ok' || branch.status === 'stale_mvu'
                                ? 'mg-badge--entity'
                                : branch.status === 'error'
                                  ? 'mg-badge--danger'
                                  : 'mg-badge--muted'
                            }`}
                          >
                            {DELTA_STATUS_LABELS[branch.status]}
                          </span>
                        </div>

                        {branch.text && (
                          <div class="mg-swipe-prose-box">
                            <div class={isTextExpanded ? undefined : 'mg-swipe-prose-clamped'}>
                              {branch.text}
                            </div>
                            {branch.text.length > 100 && (
                              <button
                                type="button"
                                class="mg-btn mg-btn--xs mg-btn--ghost"
                                style={{ alignSelf: 'flex-end', marginTop: '2px' }}
                                onClick={() =>
                                  setExpandedSwipeTexts((prev) => ({
                                    ...prev,
                                    [branch.swipeId]: !prev[branch.swipeId],
                                  }))
                                }
                              >
                                {isTextExpanded ? '收起正文' : '展开正文'}
                              </button>
                            )}
                          </div>
                        )}

                        {totalChanges === 0 ? (
                          <div class="mg-hint" style={{ padding: '4px 0' }}>
                            {branch.status === 'unextracted'
                              ? '此 Swipe 尚未抽取记忆，暂无因果差分数据。'
                              : '相对共同前缀暂无新增或变更条目。'}
                          </div>
                        ) : (
                          <div class="mg-col" style={{ gap: '9px' }}>
                            {branch.facts.length > 0 && (
                              <div class="mg-swipe-dim-block">
                                <div class="mg-sim-kv-label">事实变化（{branch.facts.length}）</div>
                                {branch.facts.map((ch: SwipeChange<SwipeFact>) => {
                                  const tag = renderChangeTag(ch);
                                  const val = ch.after ?? ch.before;
                                  return (
                                    <div key={ch.id} class="mg-swipe-change-row">
                                      <span class={`mg-swipe-tag ${tag.cls}`}>{tag.label}</span>
                                      <span class="mg-swipe-change-text">
                                        {val?.atom ?? ch.id}
                                        {val?.openLoop ? ` · 伏笔：${val.openLoop.description}` : ''}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {branch.epistemic.length > 0 && (
                              <div class="mg-swipe-dim-block">
                                <div class="mg-sim-kv-label">
                                  认知差变化（{branch.epistemic.length}）
                                </div>
                                {branch.epistemic.map((ch: SwipeChange<SwipeEdge>) => {
                                  const tag = renderChangeTag(ch);
                                  const val = ch.after ?? ch.before;
                                  return (
                                    <div key={ch.id} class="mg-swipe-change-row">
                                      <span class={`mg-swipe-tag ${tag.cls}`}>{tag.label}</span>
                                      <span class="mg-swipe-change-text">
                                        {val
                                          ? `${resolveEntityName(graph, val.fromId)} [${EDGE_KIND_LABELS[val.kind]}] ${val.label || summarizeEventAtom(graph, val.toId)}`
                                          : ch.id}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {branch.states.length > 0 && (
                              <div class="mg-swipe-dim-block">
                                <div class="mg-sim-kv-label">状态变化（{branch.states.length}）</div>
                                {branch.states.map((ch: SwipeChange<SwipeEdge>) => {
                                  const tag = renderChangeTag(ch);
                                  const val = ch.after ?? ch.before;
                                  return (
                                    <div key={ch.id} class="mg-swipe-change-row">
                                      <span class={`mg-swipe-tag ${tag.cls}`}>{tag.label}</span>
                                      <span class="mg-swipe-change-text">
                                        {val
                                          ? `${resolveEntityName(graph, val.fromId)} · ${val.label} → ${resolveEntityName(graph, val.toId)}${val.invalidAtFloor !== undefined ? `（#${val.invalidAtFloor} 失效）` : ''}`
                                          : ch.id}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {branch.covenants.length > 0 && (
                              <div class="mg-swipe-dim-block">
                                <div class="mg-sim-kv-label">
                                  默契变化（{branch.covenants.length}）
                                </div>
                                {branch.covenants.map((ch: SwipeChange<SwipeCovenant>) => {
                                  const tag = renderChangeTag(ch);
                                  const after = ch.after;
                                  const before = ch.before;
                                  return (
                                    <div key={ch.id} class="mg-swipe-change-row">
                                      <span class={`mg-swipe-tag ${tag.cls}`}>{tag.label}</span>
                                      <div class="mg-swipe-change-text">
                                        <div>
                                          <strong>{(after ?? before)?.title ?? ch.id}</strong>{' '}
                                          {before && after && before.lifecycle !== after.lifecycle ? (
                                            <span class="mg-hint">
                                              （{COVENANT_LIFECYCLE_LABELS[before.lifecycle]} →{' '}
                                              {COVENANT_LIFECYCLE_LABELS[after.lifecycle]}）
                                            </span>
                                          ) : after ? (
                                            <span class="mg-hint">
                                              （{COVENANT_LIFECYCLE_LABELS[after.lifecycle]}）
                                            </span>
                                          ) : null}
                                        </div>
                                        {after && after.participants.length > 0 && (
                                          <div class="mg-hint" style={{ fontSize: '11px' }}>
                                            参与人：
                                            {after.participants
                                              .map(
                                                (p) =>
                                                  `${resolveEntityName(graph, p.entityId)}(${COVENANT_KNOWLEDGE_LABELS[p.status]})`,
                                              )
                                              .join('、')}
                                          </div>
                                        )}
                                        {after?.lastOutcome && (
                                          <div class="mg-hint" style={{ fontSize: '11px' }}>
                                            最近互动：
                                            {COVENANT_OUTCOME_LABELS[after.lastOutcome.outcome]}
                                            {after.lastOutcome.actorId
                                              ? ` · ${resolveEntityName(graph, after.lastOutcome.actorId)}`
                                              : ''}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {branch.simulation.length > 0 && (
                              <div class="mg-swipe-dim-block">
                                <div class="mg-sim-kv-label">
                                  推演变化（{branch.simulation.length}）
                                </div>
                                {branch.simulation.map((ch: SwipeChange<SwipeSimulationItem>) => {
                                  const tag = renderChangeTag(ch);
                                  const val = ch.after ?? ch.before;
                                  return (
                                    <div key={ch.id} class="mg-swipe-change-row">
                                      <span class={`mg-swipe-tag ${tag.cls}`}>{tag.label}</span>
                                      <span class="mg-swipe-change-text">
                                        {val
                                          ? `[${SIM_GROUP_SHORT_LABELS[val.group]}] ${describeSimItem(graph, val)}`
                                          : ch.id}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ====================================================================
          DRAWER 1: CREATE NEW COVENANT
         ==================================================================== */}
      <FocusDrawer
        open={createOpen}
        title="缔结新私人默契"
        subtitle="写下角色间的专属暗号、仪式或禁忌；在契合场景下角色可按认知边界自主发起。"
        width="md"
        onClose={() => closeCreateDrawer(false)}
        footer={
          <>
            <span class="mg-hint">标 * 为必填项</span>
            <div class="mg-row" style={{ gap: '8px' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => closeCreateDrawer(true)}
              >
                取消
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--primary"
                disabled={busyKey === 'create-covenant'}
                onClick={() => void handleCreateCovenant()}
              >
                {busyKey === 'create-covenant' ? (
                  <Loader2 size={13} class="mg-spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                缔结默契
              </button>
            </div>
          </>
        }
      >
        <form class="mg-col" style={{ gap: '12px' }} onSubmit={handleCreateCovenant}>
          <div class="mg-form-grid">
            <div class="mg-field">
              <label class="mg-label">默契标题 *</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：三声敲杯暗语"
                value={draftTitle}
                onInput={(e) => setDraftTitle((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="mg-field">
              <label class="mg-label">默契类型</label>
              <select
                class="mg-select"
                value={draftKind}
                onChange={(e) => setDraftKind((e.target as HTMLSelectElement).value as CovenantKind)}
              >
                {COVENANT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {COVENANT_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>

            <div class="mg-field">
              <label class="mg-label">可观察暗号 / 触发行为 *</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：用指节轻叩茶杯边缘三下"
                value={draftSignal}
                onInput={(e) => setDraftSignal((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="mg-field">
              <label class="mg-label">预期回应</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：反手将茶杯转半圈并借故离席"
                value={draftExpectedResponse}
                onInput={(e) => setDraftExpectedResponse((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field mg-form-span-2">
              <label class="mg-label">真实含义 *</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：示意席间有眼线，需要立刻脱身"
                value={draftMeaning}
                onInput={(e) => setDraftMeaning((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field mg-form-span-2">
              <label class="mg-label">适用情境 / 触发语境</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：宴会、客栈大堂或被外人监听时"
                value={draftTriggerContext}
                onInput={(e) => setDraftTriggerContext((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field">
              <label class="mg-label">场景线索词（逗号或顿号分隔）</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：茶杯、酒宴、试探、危机"
                value={draftSceneCues}
                onInput={(e) => setDraftSceneCues((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="mg-field">
              <label class="mg-label">冷却楼层数</label>
              <input
                type="number"
                min={0}
                max={50}
                class="mg-input mg-mono"
                value={draftCooldown}
                onInput={(e) => setDraftCooldown((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field mg-form-span-2">
              <label class="mg-label">缔结原话（可选）</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：“下次听见我敲三下杯沿，就别再往下说了。”"
                value={draftOriginQuote}
                onInput={(e) => setDraftOriginQuote((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          <hr class="mg-divider" />

          <div class="mg-field">
            <label class="mg-label">
              <span>可主动发起的角色（自动加入知情名单）</span>
              <span class="mg-hint mg-mono">已选 {draftInitiatorIds.length}</span>
            </label>
            {characterEntities.length === 0 ? (
              <span class="mg-hint">当前图谱尚无人物实体，创建后可随时在详情抽屉补录角色认知。</span>
            ) : (
              <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                {characterEntities.map((ent) => {
                  const selected = draftInitiatorIds.includes(ent.id);
                  return (
                    <button
                      key={`init-${ent.id}`}
                      type="button"
                      class={`mg-chip ${selected ? 'mg-chip--event-active' : ''}`}
                      onClick={() => toggleDraftInitiator(ent.id)}
                    >
                      {ent.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {characterEntities.length > 0 && (
            <div class="mg-field">
              <label class="mg-label">
                <span>初始知情参与人（原缔结者）</span>
                <span class="mg-hint mg-mono">已选 {draftParticipantIds.length}</span>
              </label>
              <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                {characterEntities.map((ent) => {
                  const selected = draftParticipantIds.includes(ent.id);
                  return (
                    <button
                      key={`part-${ent.id}`}
                      type="button"
                      class={`mg-chip ${selected ? 'mg-chip--active' : ''}`}
                      onClick={() => toggleDraftParticipant(ent.id)}
                    >
                      {ent.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div class="mg-row-between" style={{ paddingTop: '4px' }}>
            <div>
              <div class="mg-label">允许角色主动发起此默契</div>
              <div class="mg-hint">关闭后仅在玩家或剧情主动触发时响应，不会主动发起。</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draftProactive}
              class={`mg-switch ${draftProactive ? 'mg-switch--on' : ''}`}
              onClick={() => setDraftProactive((v) => !v)}
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>
        </form>
      </FocusDrawer>

      {/* ====================================================================
          DRAWER 2: COVENANT DETAIL & EDIT
         ==================================================================== */}
      <FocusDrawer
        open={Boolean(selectedCovenant)}
        title={selectedCovenant?.title ?? '默契详情'}
        subtitle={
          selectedCovenant
            ? `冷却 ${selectedCovenant.cooldownFloors} 楼${
                selectedCovenant.lastTriggeredFloor !== undefined
                  ? ` · 最近触发 #${selectedCovenant.lastTriggeredFloor}`
                  : ''
              }${selectedCovenant.source ? ` · 来源 #${selectedCovenant.source.floorId}` : ''}`
            : undefined
        }
        width="lg"
        headerBadge={
          selectedCovenant ? (
            <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
              <span class="mg-badge mg-badge--entity">
                {COVENANT_KIND_LABELS[selectedCovenant.kind]}
              </span>
              <span class={`mg-badge ${getLifecycleBadgeClass(selectedCovenant.lifecycle)}`}>
                {COVENANT_LIFECYCLE_LABELS[selectedCovenant.lifecycle]}
              </span>
              {selectedCovenant.locked && (
                <span class="mg-badge mg-badge--loop">
                  <Lock size={10} />
                  锁定
                </span>
              )}
              {selectedCovenant.vetoed && <span class="mg-badge mg-badge--danger">已否决</span>}
            </div>
          ) : undefined
        }
        onClose={closeCovenantDrawer}
        footer={
          selectedCovenant ? (
            isDrawerCovEditing ? (
              <>
                <span class="mg-hint">保存修改后会立即刷新本轮认知舞台</span>
                <div class="mg-row" style={{ gap: '8px' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm"
                    disabled={isDrawerCovBusy}
                    onClick={resetEditForm}
                  >
                    <X size={13} />
                    取消编辑
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--sm mg-btn--primary"
                    disabled={isDrawerCovBusy}
                    onClick={() => void handleSaveEditCovenant(selectedCovenant)}
                  >
                    <Save size={13} />
                    保存修改
                  </button>
                </div>
              </>
            ) : (
              <>
                <label class="mg-cov-proactive-toggle">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={selectedCovenant.allowProactiveInitiation}
                    disabled={isDrawerCovBusy}
                    class={`mg-switch mg-switch--sm ${
                      selectedCovenant.allowProactiveInitiation ? 'mg-switch--on' : ''
                    }`}
                    onClick={() =>
                      controller.applyCovenantAction &&
                      void runAction(`proactive:${selectedCovenant.id}`, () =>
                        controller.applyCovenantAction!(
                          {
                            type: 'toggle_proactive',
                            id: selectedCovenant.id,
                            enabled: !selectedCovenant.allowProactiveInitiation,
                          },
                          { expectedBranch: currentExpectedBranch },
                        ),
                      )
                    }
                  >
                    <span class="mg-switch-thumb" />
                  </button>
                  <span class="mg-hint">允许主动发起</span>
                </label>

                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--primary"
                    disabled={isDrawerCovBusy}
                    onClick={() => beginEditCovenant(selectedCovenant)}
                  >
                    <Edit3 size={11} />
                    编辑
                  </button>
                  <button
                    type="button"
                    class={`mg-btn mg-btn--xs ${selectedCovenant.locked ? 'mg-btn--xray' : ''}`}
                    disabled={isDrawerCovBusy}
                    onClick={() =>
                      controller.applyCovenantAction &&
                      void runAction(`lock:${selectedCovenant.id}`, () =>
                        controller.applyCovenantAction!(
                          {
                            type: 'lock',
                            id: selectedCovenant.id,
                            locked: !selectedCovenant.locked,
                          },
                          { expectedBranch: currentExpectedBranch },
                        ),
                      )
                    }
                  >
                    {selectedCovenant.locked ? <Lock size={11} /> : <Unlock size={11} />}
                    {selectedCovenant.locked ? '解锁' : '锁定'}
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={isDrawerCovBusy}
                    onClick={() =>
                      controller.applyCovenantAction &&
                      void runAction(`veto:${selectedCovenant.id}`, () =>
                        controller.applyCovenantAction!(
                          {
                            type: 'veto',
                            id: selectedCovenant.id,
                            vetoed: !selectedCovenant.vetoed,
                          },
                          { expectedBranch: currentExpectedBranch },
                        ),
                      )
                    }
                  >
                    {selectedCovenant.vetoed ? <RotateCcw size={11} /> : <Ban size={11} />}
                    {selectedCovenant.vetoed ? '恢复' : '否决'}
                  </button>
                  {!selectedCovenant.vetoed && selectedCovenant.lifecycle === 'awaiting_response' && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      disabled={isDrawerCovBusy}
                      onClick={() => void handleSafeLifecycleTransition(selectedCovenant, 'missed')}
                    >
                      标为错过
                    </button>
                  )}
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={isDrawerCovBusy}
                    onClick={() =>
                      void handleSafeLifecycleTransition(
                        selectedCovenant,
                        selectedCovenant.lifecycle === 'retired' ? 'armed' : 'retired',
                      )
                    }
                  >
                    {selectedCovenant.lifecycle === 'retired' ? (
                      <ArchiveRestore size={11} />
                    ) : (
                      <Archive size={11} />
                    )}
                    {selectedCovenant.lifecycle === 'retired' ? '解封' : '封存'}
                  </button>
                  {confirmDeleteId === selectedCovenant.id ? (
                    <>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs mg-btn--danger"
                        disabled={isDrawerCovBusy}
                        onClick={() => {
                          if (!controller.applyCovenantAction) return;
                          const startedChatId = state.chatId;
                          const startedBranchSig = activeBranchSignature;
                          const targetId = selectedCovenant.id;
                          void runAction(`delete:${targetId}`, async () => {
                            await controller.applyCovenantAction!(
                              { type: 'delete', id: targetId },
                              { expectedBranch: currentExpectedBranch },
                            );
                            if (
                              chatIdRef.current === startedChatId &&
                              branchSignatureRef.current === startedBranchSig &&
                              selectedCovenantIdRef.current === targetId
                            ) {
                              closeCovenantDrawer();
                            }
                          });
                        }}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs mg-btn--ghost"
                        disabled={isDrawerCovBusy}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--ghost"
                      disabled={isDrawerCovBusy}
                      onClick={() => setConfirmDeleteId(selectedCovenant.id)}
                    >
                      <Trash2 size={11} />
                      删除
                    </button>
                  )}
                </div>
              </>
            )
          ) : undefined
        }
      >
        {selectedCovenant && (
          <div class="mg-col" style={{ gap: '16px' }}>
            {/* Pending Offer Banner */}
            {selectedCovenant.pendingOffer && !selectedCovenant.vetoed && (
              <div class="mg-cov-pending-banner">
                <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                  <span class="mg-row" style={{ gap: '6px', fontWeight: 600 }}>
                    <span class="mg-pulse-dot" />
                    <span>
                      {resolveEntityName(graph, selectedCovenant.pendingOffer.offeredByEntityId)} 于 #
                      {selectedCovenant.pendingOffer.offeredAtFloor} 发出暗号「
                      {selectedCovenant.pendingOffer.signalText}」
                    </span>
                  </span>
                  <span class="mg-badge mg-badge--event mg-mono">
                    <Clock size={10} />
                    {(() => {
                      const deadline =
                        selectedCovenant.pendingOffer.offeredAtFloor +
                        selectedCovenant.pendingOffer.expiresAfterFloors;
                      const rem = Math.max(0, deadline - latestFloorId);
                      return rem > 0
                        ? `剩余 ${rem} 楼（#${deadline} 过期）`
                        : `即将过期（#${deadline}）`;
                    })()}
                  </span>
                </div>
              </div>
            )}

            {/* Main Detail or Edit Form */}
            {isDrawerCovEditing ? (
              <fieldset
                disabled={isDrawerCovBusy}
                class="mg-col"
                style={{ border: 0, margin: 0, padding: 0, gap: '10px', minWidth: 0 }}
              >
                <div class="mg-form-grid">
                  <div class="mg-field">
                    <label class="mg-label">标题</label>
                    <input
                      type="text"
                      class="mg-input"
                      value={editTitle}
                      onInput={(e) => setEditTitle((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">类型</label>
                    <select
                      class="mg-select"
                      value={editKind}
                      onChange={(e) =>
                        setEditKind((e.target as HTMLSelectElement).value as CovenantKind)
                      }
                    >
                      {COVENANT_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {COVENANT_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">生命周期</label>
                    {selectedCovenant.lifecycle === 'awaiting_response' ? (
                      <div class="mg-col" style={{ gap: '6px' }}>
                        <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                          <span
                            class={`mg-badge ${getLifecycleBadgeClass('awaiting_response')}`}
                          >
                            {COVENANT_LIFECYCLE_LABELS.awaiting_response}
                          </span>
                          <span class="mg-hint">由暗号发起自动进入</span>
                        </div>
                        <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            class="mg-btn mg-btn--xs"
                            disabled={isDrawerCovBusy}
                            onClick={() =>
                              void handleSafeLifecycleTransition(selectedCovenant, 'missed')
                            }
                          >
                            标记为已错过
                          </button>
                          <button
                            type="button"
                            class="mg-btn mg-btn--xs"
                            disabled={isDrawerCovBusy}
                            onClick={() =>
                              void handleSafeLifecycleTransition(selectedCovenant, 'retired')
                            }
                          >
                            <Archive size={11} />
                            封存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <select
                        class="mg-select"
                        value={editLifecycle ?? selectedCovenant.lifecycle}
                        onChange={(e) =>
                          setEditLifecycle(
                            (e.target as HTMLSelectElement).value as ManualCovenantLifecycle,
                          )
                        }
                      >
                        {MANUAL_COVENANT_LIFECYCLES.map((lc) => (
                          <option key={lc} value={lc}>
                            {COVENANT_LIFECYCLE_LABELS[lc]}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div class="mg-field">
                    <label class="mg-label">冷却楼层</label>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      class="mg-input mg-mono"
                      value={editCooldown}
                      onInput={(e) => setEditCooldown((e.target as HTMLInputElement).value)}
                    />
                  </div>
                </div>

                <div class="mg-field">
                  <label class="mg-label">可观察暗号</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editSignal}
                    onInput={(e) => setEditSignal((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">真实含义</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editMeaning}
                    onInput={(e) => setEditMeaning((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">预期回应</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editExpectedResponse}
                    onInput={(e) => setEditExpectedResponse((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">适用情境</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editTriggerContext}
                    onInput={(e) => setEditTriggerContext((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">场景线索词（逗号/顿号分隔）</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editSceneCues}
                    onInput={(e) => setEditSceneCues((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">缔结原话</label>
                  <input
                    type="text"
                    class="mg-input"
                    value={editOriginQuote}
                    onInput={(e) => setEditOriginQuote((e.target as HTMLInputElement).value)}
                  />
                </div>
                {characterEntities.length > 0 && (
                  <div class="mg-field">
                    <label class="mg-label">可主动发起人</label>
                    <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                      {characterEntities.map((ent) => {
                        const selected = editInitiatorIds.includes(ent.id);
                        return (
                          <button
                            key={`edit-init-${ent.id}`}
                            type="button"
                            class={`mg-chip ${selected ? 'mg-chip--event-active' : ''}`}
                            onClick={() =>
                              setEditInitiatorIds((prev) =>
                                prev.includes(ent.id)
                                  ? prev.filter((id) => id !== ent.id)
                                  : [...prev, ent.id],
                              )
                            }
                          >
                            {ent.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </fieldset>
            ) : (
              <div class="mg-drawer-section">
                <div class="mg-cov-signal-box">
                  <span class="mg-cov-signal-tag">暗号</span>
                  <span class="mg-serif">{selectedCovenant.signal}</span>
                </div>

                <div class="mg-drawer-kv-grid">
                  <div class="mg-sim-kv">
                    <span class="mg-sim-kv-label">真实含义</span>
                    <span class="mg-sim-kv-val">{selectedCovenant.meaning}</span>
                  </div>
                  <div class="mg-sim-kv">
                    <span class="mg-sim-kv-label">预期回应</span>
                    <span class="mg-sim-kv-val">{selectedCovenant.expectedResponse}</span>
                  </div>
                  <div class="mg-sim-kv">
                    <span class="mg-sim-kv-label">适用情境</span>
                    <span class="mg-sim-kv-val">{selectedCovenant.triggerContext}</span>
                  </div>
                </div>

                {selectedCovenant.sceneCues.length > 0 && (
                  <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                    {selectedCovenant.sceneCues.map((cue, idx) => (
                      <span key={`${cue}-${idx}`} class="mg-tag-pill">
                        {cue}
                      </span>
                    ))}
                  </div>
                )}

                {selectedCovenant.originQuote && (
                  <div class="mg-quote-block" style={{ padding: '7px 11px', fontSize: '12.5px' }}>
                    “{selectedCovenant.originQuote}”
                  </div>
                )}
              </div>
            )}

            {/* Participants Cognitive Knowledge Section */}
            <div class="mg-drawer-section">
              <div class="mg-row-between" style={{ gap: '6px' }}>
                <span class="mg-drawer-section-title mg-row" style={{ gap: '5px', margin: 0 }}>
                  <Users size={12} />
                  角色认知来源（{selectedCovenant.participants.length}）
                </span>
                <button
                  type="button"
                  class="mg-btn mg-btn--xs mg-btn--ghost"
                  disabled={isDrawerCovBusy}
                  onClick={() =>
                    isDrawerCovPartEditing
                      ? resetParticipantForm()
                      : openParticipantEditor(selectedCovenant)
                  }
                >
                  <UserPlus size={11} />
                  {isDrawerCovPartEditing ? '收起' : '增改角色认知'}
                </button>
              </div>

              <div class="mg-cov-participants">
                {selectedCovenant.participants.length === 0 ? (
                  <span class="mg-hint">尚未记录知情角色，点击右上角添加。</span>
                ) : (
                  selectedCovenant.participants.map((p) => {
                    const isInitiator = selectedCovenant.initiatorIds.includes(p.entityId);
                    return (
                      <button
                        key={`${selectedCovenant.id}:${p.entityId}`}
                        type="button"
                        class={`mg-cov-person-pill mg-cov-person-pill--${p.status}`}
                        title={`${resolveEntityName(graph, p.entityId)} · ${COVENANT_KNOWLEDGE_LABELS[p.status]} @f${p.acquiredAtFloor}${p.detail ? ` — ${p.detail}` : ''}（点击编辑）`}
                        onClick={() => openParticipantEditor(selectedCovenant, p)}
                      >
                        <span class="mg-cov-person-name">
                          {resolveEntityName(graph, p.entityId)}
                        </span>
                        <span class="mg-cov-person-status">
                          {COVENANT_KNOWLEDGE_LABELS[p.status]}
                        </span>
                        <span class="mg-mono mg-cov-person-floor">@f{p.acquiredAtFloor}</span>
                        {isInitiator && (
                          <span class="mg-cov-person-init" title="可主动发起">
                            发
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              {isDrawerCovPartEditing && (
                <div class="mg-sim-inline-editor">
                  <div class="mg-form-grid">
                    <div class="mg-field">
                      <label class="mg-label">角色</label>
                      {characterEntities.length > 0 || selectedCovenant.participants.length > 0 ? (
                        <select
                          class="mg-select"
                          value={partEntityId}
                          onChange={(e) => setPartEntityId((e.target as HTMLSelectElement).value)}
                        >
                          <option value="">选择角色…</option>
                          {characterEntities.map((ent) => (
                            <option key={ent.id} value={ent.id}>
                              {ent.name}
                            </option>
                          ))}
                          {selectedCovenant.participants
                            .filter((p) => !characterEntities.some((e) => e.id === p.entityId))
                            .map((p) => (
                              <option key={p.entityId} value={p.entityId}>
                                {resolveEntityName(graph, p.entityId)}
                              </option>
                            ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          class="mg-input"
                          placeholder="输入角色实体 ID…"
                          value={partEntityId}
                          onInput={(e) => setPartEntityId((e.target as HTMLInputElement).value)}
                        />
                      )}
                    </div>

                    <div class="mg-field">
                      <label class="mg-label">知情状态</label>
                      <select
                        class="mg-select"
                        value={partStatus}
                        onChange={(e) =>
                          setPartStatus(
                            (e.target as HTMLSelectElement).value as CovenantKnowledgeStatus,
                          )
                        }
                      >
                        {COVENANT_KNOWLEDGE_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {COVENANT_KNOWLEDGE_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div class="mg-field">
                      <label class="mg-label">获知楼层</label>
                      <input
                        type="number"
                        min={0}
                        class="mg-input mg-mono"
                        value={partFloor}
                        onInput={(e) => setPartFloor((e.target as HTMLInputElement).value)}
                      />
                    </div>
                    <div class="mg-field">
                      <label class="mg-label">备注（可选）</label>
                      <input
                        type="text"
                        class="mg-input"
                        placeholder="如：门外偷听习得"
                        value={partDetail}
                        onInput={(e) => setPartDetail((e.target as HTMLInputElement).value)}
                      />
                    </div>
                  </div>

                  <div class="mg-row" style={{ justifyContent: 'flex-end', gap: '6px' }}>
                    <button type="button" class="mg-btn mg-btn--xs" onClick={resetParticipantForm}>
                      取消
                    </button>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--primary"
                      disabled={!partEntityId.trim() || isDrawerCovBusy}
                      onClick={() => void handleSaveParticipant(selectedCovenant)}
                    >
                      <Check size={12} />
                      保存认知状态
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Interaction History Track */}
            <div class="mg-drawer-section">
              <div class="mg-drawer-section-title mg-row" style={{ gap: '5px', margin: 0 }}>
                <History size={12} />
                历史互动记录（{selectedCovenant.history.length}）
              </div>

              {selectedCovenant.history.length === 0 ? (
                <span class="mg-hint">尚无触发或互动记录。</span>
              ) : (
                <div class="mg-cov-history-list" style={{ marginTop: 0 }}>
                  {[...selectedCovenant.history].reverse().map((entry) => (
                    <div key={entry.id} class="mg-cov-history-item">
                      <div class="mg-row-between" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                          <span class="mg-badge mg-badge--loop">
                            {COVENANT_OUTCOME_LABELS[entry.outcome]}
                          </span>
                          {entry.actorId && (
                            <span style={{ fontSize: '12px', fontWeight: 500 }}>
                              {resolveEntityName(graph, entry.actorId)}
                              {entry.responderId && entry.responderId !== entry.actorId
                                ? ` → ${resolveEntityName(graph, entry.responderId)}`
                                : ''}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          class="mg-badge mg-mono"
                          title="跳转至该楼层"
                          onClick={() => controller.jumpToFloor(entry.floorId)}
                        >
                          #{entry.floorId} · Swipe #{entry.swipeId}
                          <ExternalLink size={9} />
                        </button>
                      </div>
                      {entry.note && (
                        <div class="mg-hint" style={{ color: 'var(--mg-ink-secondary)' }}>
                          {entry.note}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </FocusDrawer>

      {/* ====================================================================
          DRAWER 3: STAGE COMPILED PROMPT PREVIEW
         ==================================================================== */}
      <FocusDrawer
        open={stagePromptOpen && Boolean(briefing)}
        title="本轮认知舞台编译原文"
        subtitle="实际通过 chronoweave_stage 注入给正文主模型的完整 Prompt 内容。"
        width="lg"
        headerBadge={
          briefing ? (
            <span class="mg-badge mg-badge--entity mg-mono">
              {briefing.estimatedTokens} / {covSettings.injectTokenBudget}t
            </span>
          ) : undefined
        }
        onClose={() => setStagePromptOpen(false)}
        footer={
          <>
            <span class="mg-hint">
              基准 #{briefing?.floorId ?? 0} · 零额外模型请求
            </span>
            <div class="mg-row" style={{ gap: '8px' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                disabled={!briefing?.promptText}
                onClick={() => void handleCopyStagePrompt()}
              >
                {copiedStage ? <Check size={13} /> : <Copy size={13} />}
                {copiedStage ? '已复制' : '一键复制'}
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={previewingStage || !controller.previewCognitiveStage}
                onClick={() => void handlePreviewStage()}
              >
                {previewingStage ? <Loader2 size={13} class="mg-spin" /> : <Radio size={13} />}
                重新编译
              </button>
            </div>
          </>
        }
      >
        {briefing && (
          <div class="mg-col" style={{ gap: '12px' }}>
            {briefing.promptText ? (
              <pre class="mg-wire-pre">{renderStageLines(briefing.promptText)}</pre>
            ) : (
              <div class="mg-alert mg-alert--info">
                <span>
                  {!covEnabledForChat
                    ? '当前对话未开启默契与认知舞台，本次不会向主模型注入文本。'
                    : !covSettings.stageBriefingEnabled
                      ? '「本轮认知舞台简报注入」开关已关闭，可在「推演策略」中重新开启。'
                      : '本轮无需要注入的舞台约束或默契契机，本次零注入。'}
                </span>
              </div>
            )}
          </div>
        )}
      </FocusDrawer>

      {/* ====================================================================
          DRAWER 4: SENTINEL ALERT DETAIL & ADJUDICATION WITH NOTE
         ==================================================================== */}
      <FocusDrawer
        open={Boolean(selectedAlert)}
        title={selectedAlert?.title ?? '哨兵告警详情'}
        subtitle={
          selectedAlert
            ? `${ALERT_KIND_LABELS[selectedAlert.kind]} · 第 #${selectedAlert.floorId} 楼 Swipe #${selectedAlert.swipeId}`
            : undefined
        }
        width="md"
        headerBadge={
          selectedAlert ? (
            <div class="mg-row" style={{ gap: '5px' }}>
              <span class={`mg-badge ${getSeverityBadgeClass(selectedAlert.severity)}`}>
                {ALERT_SEVERITY_LABELS[selectedAlert.severity]}
              </span>
              <span class={`mg-badge ${getResolutionBadgeClass(selectedAlert.resolution)}`}>
                {ALERT_RESOLUTION_LABELS[selectedAlert.resolution]}
              </span>
            </div>
          ) : undefined
        }
        onClose={() => {
          setSelectedAlertId(null);
          setAlertNoteDraft('');
        }}
        footer={
          selectedAlert ? (
            <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn mg-btn--xs"
                onClick={() => controller.jumpToFloor(selectedAlert.floorId)}
              >
                <ExternalLink size={11} />
                跳转 #{selectedAlert.floorId}
              </button>

              {selectedAlert.resolution === 'open' ? (
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={busyKey === `alert:${selectedAlert.id}` || busyKey === 'alerts:batch-dismiss'}
                    onClick={() =>
                      handleResolveAlert(selectedAlert, 'marked_guess', alertNoteDraft)
                    }
                  >
                    标为角色猜测
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs"
                    disabled={busyKey === `alert:${selectedAlert.id}` || busyKey === 'alerts:batch-dismiss'}
                    onClick={() =>
                      handleResolveAlert(selectedAlert, 'confirmed_retcon', alertNoteDraft)
                    }
                  >
                    {selectedAlert.kind === 'epistemic_leak'
                      ? '确认已知情（同步图谱）'
                      : '确认为新设定'}
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--primary"
                    disabled={busyKey === `alert:${selectedAlert.id}` || busyKey === 'alerts:batch-dismiss'}
                    onClick={() => handleResolveAlert(selectedAlert, 'resolved', alertNoteDraft)}
                  >
                    已手动修正
                  </button>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    disabled={busyKey === `alert:${selectedAlert.id}` || busyKey === 'alerts:batch-dismiss'}
                    onClick={() => handleResolveAlert(selectedAlert, 'dismissed', alertNoteDraft)}
                  >
                    忽略误报
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  class="mg-btn mg-btn--xs"
                  disabled={busyKey === `alert:${selectedAlert.id}`}
                  onClick={() => handleResolveAlert(selectedAlert, 'open', '')}
                >
                  <RotateCcw size={11} />
                  恢复为待裁决
                </button>
              )}
            </div>
          ) : undefined
        }
      >
        {selectedAlert && (
          <div class="mg-col" style={{ gap: '14px' }}>
            <div class="mg-drawer-section">
              <div class="mg-drawer-section-title">冲突概述</div>
              <p class="mg-sim-summary" style={{ color: 'var(--mg-ink)' }}>
                {selectedAlert.summary}
              </p>
            </div>

            {selectedAlert.evidence && (
              <div class="mg-drawer-section">
                <div class="mg-drawer-section-title">完整证据上下文</div>
                <div class="mg-drawer-prose-box">{selectedAlert.evidence}</div>
              </div>
            )}

            {(selectedAlert.involvedEntityIds.length > 0 ||
              selectedAlert.relatedCovenantId ||
              selectedAlert.relatedEventIds.length > 0) && (
              <div class="mg-drawer-section">
                <div class="mg-drawer-section-title">关联实体与事件</div>
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  {selectedAlert.involvedEntityIds.map((id) => (
                    <span key={id} class="mg-badge mg-badge--entity">
                      {resolveEntityName(graph, id)}
                    </span>
                  ))}
                  {selectedAlert.relatedCovenantId &&
                    projectedCovenants?.covenants.get(selectedAlert.relatedCovenantId) && (
                      <button
                        type="button"
                        class="mg-badge mg-badge--loop"
                        onClick={() => {
                          const targetCov = projectedCovenants?.covenants.get(
                            selectedAlert.relatedCovenantId!,
                          );
                          setSelectedAlertId(null);
                          setActivePanel('covenants');
                          if (targetCov) openCovenantDrawer(targetCov, false);
                        }}
                      >
                        <KeyRound size={10} />
                        关联默契：
                        {projectedCovenants.covenants.get(selectedAlert.relatedCovenantId)!.title}
                      </button>
                    )}
                </div>

                {selectedAlert.relatedEventIds.length > 0 && (
                  <div class="mg-col" style={{ gap: '4px', marginTop: '6px' }}>
                    {selectedAlert.relatedEventIds.map((evId) => (
                      <div key={evId} class="mg-stage-mini-item" style={{ fontSize: '12px' }}>
                        {summarizeEventAtom(graph, evId)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {selectedAlert.kind === 'epistemic_leak' && selectedAlert.resolution === 'open' && (
              <div class="mg-alert mg-alert--info">
                <span>
                  「确认已知情」会从 #{selectedAlert.floorId} 楼起补建知情边并结束旧不知情/误信边；「忽略误报」会抑制同一秘密的重复告警。
                </span>
              </div>
            )}

            <div class="mg-drawer-section">
              <div class="mg-field">
                <label class="mg-label">裁决备注（可选）</label>
                <textarea
                  class="mg-textarea"
                  rows={2}
                  disabled={selectedAlert.resolution !== 'open'}
                  placeholder="可记录裁决依据，如：角色系合理推断、已手动修订楼层正文…"
                  value={
                    selectedAlert.resolution === 'open'
                      ? alertNoteDraft
                      : (selectedAlert.resolutionNote ?? '')
                  }
                  onInput={(e) => setAlertNoteDraft((e.target as HTMLTextAreaElement).value)}
                />
              </div>
              {selectedAlert.resolution !== 'open' && (
                <div class="mg-hint">
                  当前已裁决为「{ALERT_RESOLUTION_LABELS[selectedAlert.resolution]}」。如需修改，可先点击下方「恢复为待裁决」。
                </div>
              )}
            </div>
          </div>
        )}
      </FocusDrawer>
    </div>
  );
}
