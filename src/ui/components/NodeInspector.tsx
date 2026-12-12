import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  ExternalLink,
  GitMerge,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Quote,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlock,
  X,
  XCircle,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getEdgeBeforeAlertGrant } from '../../core/ledger';
import type {
  ContinuityAlert,
  EdgeKind,
  EntityKind,
  EventModality,
  GraphEdge,
  MemoGraphController,
  ProjectedCovenantState,
  ProjectedGraph,
} from '../../types';
import type { GraphSelection } from './GraphCanvas';
import {
  ALERT_KIND_LABELS,
  ALERT_SEVERITY_LABELS,
  COVENANT_KIND_LABELS,
  COVENANT_KNOWLEDGE_LABELS,
  COVENANT_LIFECYCLE_LABELS,
  EDGE_KIND_LABELS,
  ENTITY_KIND_LABELS,
  EVENT_MODALITY_LABELS,
  TOM_EDGE_KINDS,
  buildManualLoopPatch,
} from './labels';

interface NodeInspectorProps {
  selection: GraphSelection;
  graph: ProjectedGraph | null;
  projectedCovenants?: ProjectedCovenantState | null;
  continuityAlerts?: ContinuityAlert[];
  controller: MemoGraphController;
  onSelect: (sel: GraphSelection) => void;
  onClose: () => void;
}

export function NodeInspector({
  selection,
  graph,
  projectedCovenants,
  continuityAlerts,
  controller,
  onSelect,
  onClose,
}: NodeInspectorProps) {
  const [saving, setSaving] = useState(false);
  const [loopSaving, setLoopSaving] = useState(false);
  const [locking, setLocking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [creatingCovenant, setCreatingCovenant] = useState(false);
  const [covenantCreated, setCovenantCreated] = useState(false);
  const [covenantError, setCovenantError] = useState<string | null>(null);
  const [loopError, setLoopError] = useState<string | null>(null);
  const isBusy = saving || loopSaving || locking || deleting || creatingCovenant;

  // Entity edit state
  const [entName, setEntName] = useState('');
  const [entKind, setEntKind] = useState<EntityKind>('character');
  const [entSummary, setEntSummary] = useState('');
  const [entAliases, setEntAliases] = useState<string[]>([]);
  const [newAlias, setNewAlias] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');

  // Event edit state
  const [evModality, setEvModality] = useState<EventModality>('FACT');
  const [evAtom, setEvAtom] = useState('');
  const [evCausal, setEvCausal] = useState('');
  const [evSceneTag, setEvSceneTag] = useState('');
  const [evQuotes, setEvQuotes] = useState<string[]>([]);
  const [newQuote, setNewQuote] = useState('');

  // Edge edit state
  const [edgeKind, setEdgeKind] = useState<EdgeKind>('STATE');
  const [edgeLabel, setEdgeLabel] = useState('');
  const [edgeDetail, setEdgeDetail] = useState('');
  const [edgeInvalidFloor, setEdgeInvalidFloor] = useState('');

  const [confirmDelete, setConfirmDelete] = useState(false);

  // Mobile Bottom Sheet state: 'half' (48dvh) | 'full' (88dvh) + live drag height
  const [sheetState, setSheetState] = useState<'half' | 'full'>('half');
  const [dragHeightPx, setDragHeightPx] = useState<number | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const sheetDragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startY: number;
    startTime: number;
    startHeight: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: null,
    startY: 0,
    startTime: 0,
    startHeight: 0,
    moved: false,
  });

  const handleSheetPointerDown = (e: PointerEvent) => {
    const aside = asideRef.current;
    if (!aside) return;
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Ignore unsupported capture
    }
    sheetDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: performance.now(),
      startHeight: aside.getBoundingClientRect().height,
      moved: false,
    };
  };

  const handleSheetPointerMove = (e: PointerEvent) => {
    const drag = sheetDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) > 6) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    const parentH = asideRef.current?.parentElement?.getBoundingClientRect().height ?? window.innerHeight;
    const maxH = Math.max(260, parentH * 0.94);
    const nextH = Math.max(110, Math.min(maxH, drag.startHeight - dy));
    setDragHeightPx(nextH);
  };

  const handleSheetPointerUp = (e: PointerEvent) => {
    const drag = sheetDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }

    const dy = e.clientY - drag.startY;
    const dt = Math.max(1, performance.now() - drag.startTime);
    const velocityY = dy / dt; // px/ms, positive = downward

    drag.active = false;
    drag.pointerId = null;
    setDragHeightPx(null);

    // Tap on grab handle toggles half <-> full
    if (!drag.moved || Math.abs(dy) < 10) {
      setSheetState((prev) => (prev === 'half' ? 'full' : 'half'));
      return;
    }

    // Upward swipe -> expand to full editing sheet
    if (dy < -42 || velocityY < -0.45) {
      setSheetState('full');
      return;
    }

    // Downward swipe
    if (dy > 42 || velocityY > 0.45) {
      if (sheetState === 'full') {
        if (dy > 170) {
          onClose();
        } else {
          setSheetState('half');
        }
      } else {
        onClose();
      }
    }
  };

  const handleSheetPointerCancel = (e: PointerEvent) => {
    const drag = sheetDragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
    drag.active = false;
    drag.pointerId = null;
    setDragHeightPx(null);
  };

  const entity =
    selection?.kind === 'entity' && graph ? graph.entities.get(selection.id) : undefined;
  const event =
    selection?.kind === 'event' && graph ? graph.events.get(selection.id) : undefined;
  const edge =
    selection?.kind === 'edge' && graph ? graph.edges.get(selection.id) : undefined;

  const eventQuotesKey = event ? JSON.stringify(event.verbatimQuotes) : '';

  useEffect(() => {
    setConfirmDelete(false);
    setMergeTargetId('');
    setNewAlias('');
    setNewQuote('');
    setLoopError(null);
    setCovenantCreated(false);
    setCovenantError(null);
  }, [selection?.kind, selection?.id]);

  useEffect(() => {
    if (!entity) return;
    setEntName(entity.name);
    setEntKind(entity.kind);
    setEntSummary(entity.summary);
    setEntAliases([...entity.aliases]);
  }, [selection?.kind, selection?.id, entity]);

  useEffect(() => {
    if (!event) return;
    setEvModality(event.modality);
    setEvAtom(event.atom);
    setEvCausal(event.causalNotes ?? '');
    setEvSceneTag(event.sceneTag ?? '');
    setEvQuotes([...event.verbatimQuotes]);
  }, [
    selection?.kind,
    selection?.id,
    event?.modality,
    event?.atom,
    event?.causalNotes,
    event?.sceneTag,
    eventQuotesKey,
  ]);

  const currentExpectedBranch = useMemo(
    () =>
      graph?.activeFloorSwipes.map((item) => {
        const proseHash = graph.floorProseHashes?.get(item.floorId);
        return {
          floorId: item.floorId,
          swipeId: item.swipeId,
          ...(proseHash !== undefined ? { proseHash } : {}),
        };
      }),
    [graph?.activeFloorSwipes, graph?.floorProseHashes],
  );

  useEffect(() => {
    if (!edge) return;
    const baseEdge = getEdgeBeforeAlertGrant(edge);
    setEdgeKind(edge.kind);
    setEdgeLabel(edge.label);
    setEdgeDetail(edge.detail ?? '');
    setEdgeInvalidFloor(
      baseEdge.invalidAtFloor !== undefined ? String(baseEdge.invalidAtFloor) : '',
    );
  }, [selection?.kind, selection?.id, edge]);

  const relatedForEntity = useMemo(() => {
    if (!entity || !graph) return { events: [], tomEdges: [], otherEdges: [] };
    const events = Array.from(graph.events.values())
      .filter((ev) => ev.actorIds.includes(entity.id) || ev.targetIds.includes(entity.id))
      .sort((a, b) => b.floorId - a.floorId);

    const allEdges = Array.from(graph.edges.values()).filter(
      (e) => e.fromId === entity.id || e.toId === entity.id,
    );
    const tomEdges = allEdges
      .filter((e) => TOM_EDGE_KINDS.has(e.kind))
      .sort((a, b) => {
        const aInvalid = a.invalidAtFloor !== undefined ? 1 : 0;
        const bInvalid = b.invalidAtFloor !== undefined ? 1 : 0;
        if (aInvalid !== bInvalid) return aInvalid - bInvalid;
        return b.validFromFloor - a.validFromFloor;
      });
    const otherEdges = allEdges.filter((e) => !TOM_EDGE_KINDS.has(e.kind));
    return { events, tomEdges, otherEdges };
  }, [entity, graph]);

  const relatedCovenantsAndAlerts = useMemo(() => {
    const covenantsList = projectedCovenants ? [...projectedCovenants.covenants.values()] : [];
    const openAlertsList = (continuityAlerts ?? []).filter((a) => a.resolution === 'open');
    if (entity) {
      return {
        covenants: covenantsList.filter(
          (c) =>
            !c.vetoed &&
            (c.initiatorIds.includes(entity.id) ||
              c.participants.some((p) => p.entityId === entity.id)),
        ),
        alerts: openAlertsList.filter((a) => a.involvedEntityIds.includes(entity.id)),
      };
    }
    if (event) {
      return {
        covenants: covenantsList.filter(
          (c) =>
            !c.vetoed &&
            (c.sourceEventIds.includes(event.id) ||
              c.id === `covenant::${event.id}` ||
              c.participants.some((p) => p.sourceEventId === event.id) ||
              c.history.some((h) => h.evidenceEventId === event.id)),
        ),
        alerts: openAlertsList.filter((a) => a.relatedEventIds.includes(event.id)),
      };
    }
    return { covenants: [], alerts: [] };
  }, [entity, event, projectedCovenants, continuityAlerts]);

  const goToCovenantStage = () => {
    controller.setActiveDomain('simulation');
    controller.setSimulationTab('covenants');
  };

  const handleCreateCovenantFromEvent = async () => {
    if (!event || !controller.createCovenantFromEvent || isBusy) return;
    setCovenantError(null);
    setCreatingCovenant(true);
    try {
      await controller.createCovenantFromEvent(event.id);
      setCovenantCreated(true);
    } catch (err) {
      setCovenantError(err instanceof Error ? err.message : '缔结私人默契失败');
    } finally {
      setCreatingCovenant(false);
    }
  };

  if (!selection || !graph || (!entity && !event && !edge)) {
    return null;
  }

  const resolveNodeLabel = (id: string): { kind: 'entity' | 'event'; label: string } => {
    const e = graph.entities.get(id);
    if (e) return { kind: 'entity', label: e.name };
    const ev = graph.events.get(id);
    if (ev) return { kind: 'event', label: `#${ev.floorId} ${ev.atom.slice(0, 28)}` };
    return { kind: 'entity', label: id };
  };

  const handleSave = async () => {
    if (isBusy) return;
    setSaving(true);
    try {
      if (entity) {
        await controller.applyManualOverride({
          type: 'patch_entity',
          entityId: entity.id,
          patch: {
            name: entName.trim() || entity.name,
            kind: entKind,
            summary: entSummary.trim(),
            aliases: entAliases.map((a) => a.trim()).filter(Boolean),
          },
        });
      } else if (event) {
        await controller.applyManualOverride({
          type: 'patch_event',
          eventId: event.id,
          patch: {
            modality: evModality,
            atom: evAtom.trim() || event.atom,
            causalNotes: evCausal.trim() || undefined,
            sceneTag: evSceneTag.trim() || undefined,
            verbatimQuotes: evQuotes.map((q) => q.trim()).filter(Boolean),
          },
        });
      } else if (edge) {
        const baseEdge = getEdgeBeforeAlertGrant(edge);
        const parsedInvalid =
          edgeInvalidFloor.trim() === '' ? undefined : Number(edgeInvalidFloor);
        const nextInvalid =
          parsedInvalid !== undefined && !Number.isNaN(parsedInvalid)
            ? parsedInvalid
            : undefined;
        const nextLabel = edgeLabel.trim() || edge.label;
        const nextDetail = edgeDetail.trim() || undefined;
        const patch: Partial<GraphEdge> = {};
        if (edgeKind !== edge.kind) patch.kind = edgeKind;
        if (nextLabel !== edge.label) patch.label = nextLabel;
        if (nextDetail !== (edge.detail || undefined)) patch.detail = nextDetail;
        if (nextInvalid !== baseEdge.invalidAtFloor) patch.invalidAtFloor = nextInvalid;
        if (Object.keys(patch).length > 0) {
          await controller.applyManualOverride(
            {
              type: 'patch_edge',
              edgeId: edge.id,
              patch,
            },
            currentExpectedBranch ? { expectedBranch: currentExpectedBranch } : undefined,
          );
        }
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async () => {
    if (isBusy) return;
    setLocking(true);
    try {
      if (entity) {
        await controller.applyManualOverride({
          type: 'toggle_lock_entity',
          entityId: entity.id,
        });
      } else if (event) {
        await controller.applyManualOverride({
          type: 'toggle_lock_event',
          eventId: event.id,
        });
      } else if (edge) {
        await controller.applyManualOverride(
          {
            type: 'toggle_lock_edge',
            edgeId: edge.id,
          },
          currentExpectedBranch ? { expectedBranch: currentExpectedBranch } : undefined,
        );
      }
    } finally {
      setLocking(false);
    }
  };

  const handleDelete = async () => {
    if (isBusy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setDeleting(true);
    try {
      if (entity) {
        await controller.applyManualOverride({ type: 'delete_entity', entityId: entity.id });
      } else if (event) {
        await controller.applyManualOverride({ type: 'delete_event', eventId: event.id });
      } else if (edge) {
        await controller.applyManualOverride(
          { type: 'delete_edge', edgeId: edge.id },
          currentExpectedBranch ? { expectedBranch: currentExpectedBranch } : undefined,
        );
      }
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const handleMergeEntity = async () => {
    if (!entity || !mergeTargetId || mergeTargetId === entity.id) return;
    await controller.applyManualOverride({
      type: 'merge_entities',
      sourceEntityId: entity.id,
      targetEntityId: mergeTargetId,
    });
    onSelect({ kind: 'entity', id: mergeTargetId });
  };

  const isLocked = Boolean(entity?.locked ?? event?.locked ?? edge?.locked);

  const handleLoopStatusChange = async (nextStatus: 'open' | 'resolved' | 'broken') => {
    if (!event?.openLoop || !graph || isLocked || isBusy) return;
    setLoopError(null);
    setLoopSaving(true);
    try {
      await controller.applyManualOverride({
        type: 'patch_event',
        eventId: event.id,
        patch: buildManualLoopPatch(graph, event, nextStatus),
      });
    } catch (err) {
      setLoopError(err instanceof Error ? err.message : '更新伏笔状态失败');
    } finally {
      setLoopSaving(false);
    }
  };
  const floorClock =
    event && graph.timeline?.active ? graph.timeline.floorClocks.get(event.floorId) : undefined;
  const floorClockTitle = floorClock
    ? [
        `所属楼层时钟：#${event!.floorId} ${floorClock.spanLabel ?? floorClock.label}`,
        floorClock.anchor
          ? `历法注脚：${floorClock.anchor}`
          : graph.timeline?.currentAnchor
            ? `历法注脚：${graph.timeline.currentAnchor}`
            : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  return (
    <aside
      ref={asideRef}
      class={`mg-inspector mg-inspector--sheet-${sheetState} ${
        dragHeightPx !== null ? 'mg-inspector--sheet-dragging' : ''
      }`}
      style={dragHeightPx !== null ? { height: `${Math.round(dragHeightPx)}px` } : undefined}
      aria-label="节点详情面板"
    >
      {/* Mobile Warm Parchment Grab Handle (<= 768px) */}
      <div
        class="mg-sheet-handle-bar"
        role="button"
        tabIndex={0}
        aria-label={
          sheetState === 'half'
            ? '点击展开全屏编辑，下滑关闭'
            : '点击收起为半屏，下滑折叠'
        }
        onPointerDown={handleSheetPointerDown}
        onPointerMove={handleSheetPointerMove}
        onPointerUp={handleSheetPointerUp}
        onPointerCancel={handleSheetPointerCancel}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setSheetState((prev) => (prev === 'half' ? 'full' : 'half'));
          }
        }}
      >
        <span class="mg-sheet-grab-pill" />
      </div>

      <div class="mg-inspector-header">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div class="mg-row" style={{ flexWrap: 'wrap', gap: '6px' }}>
            {entity && (
              <>
                <span class="mg-badge mg-badge--entity">
                  实体 · {ENTITY_KIND_LABELS[entity.kind]}
                </span>
                <span class="mg-mono mg-hint">{entity.id}</span>
                <span class="mg-mono mg-hint">
                  #{entity.firstFloor}–#{entity.lastFloor}
                </span>
              </>
            )}
            {event && (
              <>
                <span class="mg-badge mg-badge--event">
                  事件 · {EVENT_MODALITY_LABELS[event.modality]}
                </span>
                <button
                  type="button"
                  class="mg-badge mg-mono"
                  title="点击跳回 SillyTavern 原对话楼层"
                  onClick={() => controller.jumpToFloor(event.floorId)}
                >
                  #{event.floorId} · Swipe #{event.swipeId}
                  <ExternalLink size={10} />
                </button>
                {floorClock && (
                  <span class="mg-badge mg-mono" title={floorClockTitle}>
                    {floorClock.spanLabel ?? floorClock.label}
                  </span>
                )}
              </>
            )}
            {edge && (
              <>
                <span
                  class={`mg-badge ${TOM_EDGE_KINDS.has(edge.kind) ? 'mg-badge--tom' : ''}`}
                >
                  关系边 · {EDGE_KIND_LABELS[edge.kind]}
                </span>
                <span class="mg-mono mg-hint">
                  #{edge.validFromFloor} →{' '}
                  {edge.invalidAtFloor !== undefined ? `#${edge.invalidAtFloor}` : '至今有效'}
                </span>
              </>
            )}
            {isLocked && (
              <span class="mg-badge mg-badge--loop">
                <Lock size={10} />
                已锁定
              </span>
            )}
          </div>
          <h3 class="mg-inspector-title">
            {entity ? entity.name : event ? event.atom : edge ? edge.label : ''}
          </h3>
        </div>
        <button type="button" class="mg-icon-btn" title="关闭详情" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      <div class="mg-inspector-body">
        {/* ================= ENTITY INSPECTOR ================= */}
        {entity && (
          <>
            <div class="mg-form-grid">
              <div class="mg-field">
                <label class="mg-label">规范名</label>
                <input
                  type="text"
                  class="mg-input"
                  value={entName}
                  onInput={(e) => setEntName((e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="mg-field">
                <label class="mg-label">实体类型</label>
                <select
                  class="mg-select"
                  value={entKind}
                  onChange={(e) => setEntKind((e.target as HTMLSelectElement).value as EntityKind)}
                >
                  {(Object.keys(ENTITY_KIND_LABELS) as EntityKind[]).map((k) => (
                    <option key={k} value={k}>
                      {ENTITY_KIND_LABELS[k]} ({k})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div class="mg-field">
              <label class="mg-label">摘要</label>
              <textarea
                class="mg-textarea"
                rows={3}
                value={entSummary}
                onInput={(e) => setEntSummary((e.target as HTMLTextAreaElement).value)}
              />
            </div>

            <div class="mg-field">
              <label class="mg-label">别名</label>
              <div class="mg-tag-list">
                {entAliases.map((alias, idx) => (
                  <span key={`${alias}-${idx}`} class="mg-tag-pill">
                    {alias}
                    <button
                      type="button"
                      title="移除别名"
                      onClick={() => setEntAliases((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {entAliases.length === 0 && <span class="mg-hint">暂无别名</span>}
              </div>
              <div class="mg-row" style={{ marginTop: '4px' }}>
                <input
                  type="text"
                  class="mg-input"
                  placeholder="输入别名后回车或点击添加…"
                  value={newAlias}
                  onInput={(e) => setNewAlias((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newAlias.trim()) {
                      e.preventDefault();
                      if (!entAliases.includes(newAlias.trim())) {
                        setEntAliases((prev) => [...prev, newAlias.trim()]);
                      }
                      setNewAlias('');
                    }
                  }}
                />
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => {
                    if (newAlias.trim() && !entAliases.includes(newAlias.trim())) {
                      setEntAliases((prev) => [...prev, newAlias.trim()]);
                      setNewAlias('');
                    }
                  }}
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>

            <hr class="mg-divider" />

            {/* Merge Entity */}
            <div class="mg-field">
              <label class="mg-label">
                <span>合并到其他实体</span>
                <span class="mg-hint">合并重复的人物或物品</span>
              </label>
              <div class="mg-row">
                <select
                  class="mg-select"
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId((e.target as HTMLSelectElement).value)}
                >
                  <option value="">选择合并目标实体…</option>
                  {Array.from(graph.entities.values())
                    .filter((other) => other.id !== entity.id)
                    .map((other) => (
                      <option key={other.id} value={other.id}>
                        {other.name} ({other.id})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  disabled={!mergeTargetId}
                  onClick={handleMergeEntity}
                >
                  <GitMerge size={13} />
                  合并
                </button>
              </div>
            </div>

            {/* ToM Cognitive Gap edges */}
            {relatedForEntity.tomEdges.length > 0 && (() => {
              const totalCount = relatedForEntity.tomEdges.length;
              const validCount = relatedForEntity.tomEdges.filter(
                (e) => e.invalidAtFloor === undefined,
              ).length;
              return (
                <div class="mg-col" style={{ gap: '6px' }}>
                  <span class="mg-label">
                    {validCount < totalCount
                      ? `认知关系 (有效 ${validCount} / 共 ${totalCount})`
                      : `认知关系 (${totalCount})`}
                  </span>
                  {relatedForEntity.tomEdges.map((e) => {
                    const otherId = e.fromId === entity.id ? e.toId : e.fromId;
                    const other = resolveNodeLabel(otherId);
                    const isInvalid = e.invalidAtFloor !== undefined;
                    return (
                      <button
                        key={e.id}
                        type="button"
                        class={`mg-rel-item${isInvalid ? ' mg-rel-item--invalid' : ''}`}
                        onClick={() => onSelect({ kind: 'edge', id: e.id })}
                      >
                        <div class="mg-row-between">
                          <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                            <span class="mg-badge mg-badge--tom">{EDGE_KIND_LABELS[e.kind]}</span>
                            {isInvalid && <span class="mg-badge mg-badge--muted">已失效</span>}
                          </div>
                          <span class="mg-mono mg-hint">
                            {isInvalid
                              ? `#${e.validFromFloor} → #${e.invalidAtFloor}`
                              : `#${e.validFromFloor}`}
                          </span>
                        </div>
                        <span
                          class={isInvalid ? 'mg-rel-item-label--invalid' : undefined}
                          style={{ fontSize: '12.5px', fontWeight: 500 }}
                        >
                          {e.label}
                        </span>
                        <span class="mg-hint">关联：{other.label}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {/* Related Covenants & Open Sentinel Alerts for Entity */}
            {relatedCovenantsAndAlerts.covenants.length > 0 && (
              <div class="mg-col" style={{ gap: '6px' }}>
                <div class="mg-row-between">
                  <span class="mg-label mg-row" style={{ gap: '5px' }}>
                    <KeyRound size={12} />
                    关联私人默契 ({relatedCovenantsAndAlerts.covenants.length})
                  </span>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    onClick={goToCovenantStage}
                  >
                    前往默契与舞台
                    <ArrowRight size={11} />
                  </button>
                </div>
                {relatedCovenantsAndAlerts.covenants.map((cov) => {
                  const part = cov.participants.find((p) => p.entityId === entity.id);
                  return (
                    <div key={cov.id} class="mg-inspector-link-card">
                      <div class="mg-row-between" style={{ gap: '6px', flexWrap: 'wrap' }}>
                        <strong class="mg-serif" style={{ fontSize: '12.5px' }}>
                          {cov.title}
                        </strong>
                        <div class="mg-row" style={{ gap: '4px', flexWrap: 'wrap' }}>
                          <span class="mg-badge mg-badge--loop">
                            {COVENANT_KIND_LABELS[cov.kind]}
                          </span>
                          <span class="mg-badge">
                            {COVENANT_LIFECYCLE_LABELS[cov.lifecycle]}
                          </span>
                        </div>
                      </div>
                      <div class="mg-hint" style={{ fontSize: '11.5px' }}>
                        暗号：{cov.signal}
                      </div>
                      {part && (
                        <div class="mg-row" style={{ gap: '5px', flexWrap: 'wrap' }}>
                          <span class={`mg-cov-person-pill mg-cov-person-pill--${part.status}`}>
                            <span>{COVENANT_KNOWLEDGE_LABELS[part.status]}</span>
                            <span class="mg-mono">@f{part.acquiredAtFloor}</span>
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {relatedCovenantsAndAlerts.alerts.length > 0 && (
              <div class="mg-col" style={{ gap: '6px' }}>
                <div class="mg-row-between">
                  <span class="mg-label mg-row" style={{ gap: '5px', color: 'var(--mg-danger)' }}>
                    <ShieldAlert size={12} />
                    待裁决哨兵告警 ({relatedCovenantsAndAlerts.alerts.length})
                  </span>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    onClick={goToCovenantStage}
                  >
                    去裁决
                    <ArrowRight size={11} />
                  </button>
                </div>
                {relatedCovenantsAndAlerts.alerts.map((alert) => (
                  <div
                    key={alert.id}
                    class={`mg-inspector-link-card mg-inspector-link-card--alert-${alert.severity}`}
                  >
                    <div class="mg-row-between" style={{ gap: '5px', flexWrap: 'wrap' }}>
                      <div class="mg-row" style={{ gap: '4px', flexWrap: 'wrap' }}>
                        <span
                          class={`mg-badge ${
                            alert.severity === 'high'
                              ? 'mg-badge--danger'
                              : alert.severity === 'medium'
                                ? 'mg-badge--warning'
                                : 'mg-badge--entity'
                          }`}
                        >
                          {ALERT_SEVERITY_LABELS[alert.severity]}
                        </span>
                        <span class="mg-badge">{ALERT_KIND_LABELS[alert.kind]}</span>
                      </div>
                      <span class="mg-mono mg-hint">#{alert.floorId}</span>
                    </div>
                    <div style={{ fontSize: '12px', fontWeight: 600 }}>{alert.title}</div>
                    <div class="mg-hint" style={{ fontSize: '11.5px' }}>
                      {alert.summary}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Related Events */}
            <div class="mg-col" style={{ gap: '6px' }}>
              <span class="mg-label">关联事件 ({relatedForEntity.events.length})</span>
              {relatedForEntity.events.length === 0 ? (
                <span class="mg-hint">暂无关联事件</span>
              ) : (
                relatedForEntity.events.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    class="mg-rel-item"
                    onClick={() => onSelect({ kind: 'event', id: ev.id })}
                  >
                    <div class="mg-row-between">
                      <span class="mg-badge mg-badge--event mg-mono">#{ev.floorId}</span>
                      <span class="mg-hint">{EVENT_MODALITY_LABELS[ev.modality]}</span>
                    </div>
                    <span style={{ fontSize: '12.5px', color: 'var(--mg-ink)' }}>{ev.atom}</span>
                  </button>
                ))
              )}
            </div>
          </>
        )}

        {/* ================= EVENT INSPECTOR ================= */}
        {event && (
          <>
            {event.mvuDiscrepancy && (
              <div class="mg-alert mg-alert--warning">
                <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <strong>正文与 MVU 状态存在冲突</strong>
                  <div style={{ marginTop: '2px' }}>{event.mvuDiscrepancy}</div>
                </div>
              </div>
            )}

            {event.openLoop && (
              <div class="mg-loop-card">
                <div class="mg-row-between">
                  <span class="mg-row" style={{ gap: '5px', fontWeight: 600, color: 'var(--mg-loop)' }}>
                    <Bookmark size={13} />
                    伏笔 / 未决悬念
                  </span>
                  <span class="mg-badge mg-badge--loop">
                    {event.openLoop.status === 'open'
                      ? '未决 Open'
                      : event.openLoop.status === 'resolved'
                        ? `已回收 #${event.openLoop.resolvedAtFloor ?? '?'}`
                        : event.openLoop.resolvedAtFloor !== undefined
                          ? `已打破 #${event.openLoop.resolvedAtFloor}`
                          : '已打破 Broken'}
                  </span>
                </div>
                <div style={{ fontSize: '12.5px', color: 'var(--mg-ink)' }}>
                  {event.openLoop.description}
                </div>
                {event.openLoop.triggerCondition && (
                  <div class="mg-hint">触发条件：{event.openLoop.triggerCondition}</div>
                )}
                <div class="mg-loop-actions">
                  {(event.openLoop.status === 'open' || event.openLoop.status === 'broken') && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--primary"
                      disabled={isLocked || isBusy}
                      onClick={() => void handleLoopStatusChange('resolved')}
                    >
                      <CheckCircle2 size={12} />
                      手动回收
                    </button>
                  )}
                  {(event.openLoop.status === 'open' || event.openLoop.status === 'resolved') && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      disabled={isLocked || isBusy}
                      onClick={() => void handleLoopStatusChange('broken')}
                    >
                      <XCircle size={12} />
                      标记破灭
                    </button>
                  )}
                  {(event.openLoop.status === 'resolved' || event.openLoop.status === 'broken') && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--ghost"
                      disabled={isLocked || isBusy}
                      onClick={() => void handleLoopStatusChange('open')}
                    >
                      <RotateCcw size={12} />
                      重新打开
                    </button>
                  )}
                </div>
                {isLocked && (
                  <div class="mg-hint mg-loop-lock-hint">
                    已锁定防覆写，请先解锁再变更伏笔状态
                  </div>
                )}
                {loopError && (
                  <div class="mg-hint" style={{ color: 'var(--mg-danger)' }} role="alert">
                    {loopError}
                  </div>
                )}
              </div>
            )}

            {/* Covenant Creation CTA & Linked Covenants / Alerts for Event */}
            <div class="mg-inspector-covenant-cta">
              <div class="mg-row-between" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <div class="mg-row" style={{ gap: '6px', minWidth: 0 }}>
                  <KeyRound size={14} style={{ color: 'var(--mg-loop)', flexShrink: 0 }} />
                  <span style={{ fontSize: '12.5px', fontWeight: 600 }}>
                    {relatedCovenantsAndAlerts.covenants.length > 0
                      ? '已关联私人默契'
                      : '将此事件升格为私人默契'}
                  </span>
                </div>
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  {controller.createCovenantFromEvent && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs mg-btn--accent"
                      disabled={isBusy}
                      onClick={() => void handleCreateCovenantFromEvent()}
                    >
                      {creatingCovenant ? (
                        <Loader2 size={12} class="mg-spin" />
                      ) : (
                        <Sparkles size={12} />
                      )}
                      {creatingCovenant
                        ? '缔结中…'
                        : relatedCovenantsAndAlerts.covenants.length > 0
                          ? '重新缔结默契'
                          : '缔结为私人默契'}
                    </button>
                  )}
                  {(covenantCreated || relatedCovenantsAndAlerts.covenants.length > 0) && (
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      onClick={goToCovenantStage}
                    >
                      前往默契与舞台
                      <ArrowRight size={11} />
                    </button>
                  )}
                </div>
              </div>
              {covenantCreated && (
                <div class="mg-hint" style={{ color: 'var(--mg-success)' }}>
                  已从本事件缔结为私人默契，可点击「前往默契与舞台」细化暗号、参与人与触发语境。
                </div>
              )}
              {covenantError && (
                <div class="mg-hint" style={{ color: 'var(--mg-danger)' }} role="alert">
                  {covenantError}
                </div>
              )}
              {relatedCovenantsAndAlerts.covenants.map((cov) => (
                <div key={cov.id} class="mg-inspector-link-card" style={{ marginTop: '4px' }}>
                  <div class="mg-row-between" style={{ gap: '5px', flexWrap: 'wrap' }}>
                    <strong class="mg-serif" style={{ fontSize: '12.5px' }}>
                      {cov.title}
                    </strong>
                    <div class="mg-row" style={{ gap: '4px' }}>
                      <span class="mg-badge mg-badge--loop">
                        {COVENANT_KIND_LABELS[cov.kind]}
                      </span>
                      <span class="mg-badge">{COVENANT_LIFECYCLE_LABELS[cov.lifecycle]}</span>
                    </div>
                  </div>
                  <div class="mg-hint" style={{ fontSize: '11.5px' }}>
                    暗号：{cov.signal}
                  </div>
                </div>
              ))}
            </div>

            {relatedCovenantsAndAlerts.alerts.length > 0 && (
              <div class="mg-col" style={{ gap: '6px' }}>
                <div class="mg-row-between">
                  <span class="mg-label mg-row" style={{ gap: '5px', color: 'var(--mg-danger)' }}>
                    <ShieldAlert size={12} />
                    关联哨兵告警 ({relatedCovenantsAndAlerts.alerts.length})
                  </span>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--ghost"
                    onClick={goToCovenantStage}
                  >
                    去裁决
                    <ArrowRight size={11} />
                  </button>
                </div>
                {relatedCovenantsAndAlerts.alerts.map((alert) => (
                  <div
                    key={alert.id}
                    class={`mg-inspector-link-card mg-inspector-link-card--alert-${alert.severity}`}
                  >
                    <div class="mg-row-between" style={{ gap: '5px', flexWrap: 'wrap' }}>
                      <div class="mg-row" style={{ gap: '4px' }}>
                        <span
                          class={`mg-badge ${
                            alert.severity === 'high'
                              ? 'mg-badge--danger'
                              : alert.severity === 'medium'
                                ? 'mg-badge--warning'
                                : 'mg-badge--entity'
                          }`}
                        >
                          {ALERT_SEVERITY_LABELS[alert.severity]}
                        </span>
                        <span class="mg-badge">{ALERT_KIND_LABELS[alert.kind]}</span>
                      </div>
                      <span class="mg-mono mg-hint">#{alert.floorId}</span>
                    </div>
                    <div style={{ fontSize: '12px', fontWeight: 600 }}>{alert.title}</div>
                    <div class="mg-hint" style={{ fontSize: '11.5px' }}>
                      {alert.summary}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div class="mg-form-grid">
              <div class="mg-field">
                <label class="mg-label">事件模态</label>
                <select
                  class="mg-select"
                  value={evModality}
                  onChange={(e) =>
                    setEvModality((e.target as HTMLSelectElement).value as EventModality)
                  }
                >
                  {(Object.keys(EVENT_MODALITY_LABELS) as EventModality[]).map((m) => (
                    <option key={m} value={m}>
                      {m} · {EVENT_MODALITY_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div class="mg-field">
                <label class="mg-label">场景短标记</label>
                <input
                  type="text"
                  class="mg-input"
                  placeholder="如：旧书房·雨夜"
                  value={evSceneTag}
                  onInput={(e) => setEvSceneTag((e.target as HTMLInputElement).value)}
                />
              </div>
            </div>

            <div class="mg-field">
              <label class="mg-label">事件内容</label>
              <textarea
                class="mg-textarea"
                rows={3}
                value={evAtom}
                onInput={(e) => setEvAtom((e.target as HTMLTextAreaElement).value)}
              />
            </div>

            <div class="mg-field">
              <label class="mg-label">因果说明</label>
              <textarea
                class="mg-textarea"
                rows={2}
                placeholder="补充此事件的因果脉络…"
                value={evCausal}
                onInput={(e) => setEvCausal((e.target as HTMLTextAreaElement).value)}
              />
            </div>

            {event.mvuDiffNotes && event.mvuDiffNotes.length > 0 && (
              <div class="mg-field">
                <label class="mg-label">关联 MVU 变量变动</label>
                <div class="mg-tag-list">
                  {event.mvuDiffNotes.map((note, idx) => (
                    <span key={idx} class="mg-tag-pill mg-mono" style={{ fontSize: '11.5px' }}>
                      {note}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Verbatim Quotes in Archival Serif Block */}
            <div class="mg-field">
              <label class="mg-label">
                <span class="mg-row" style={{ gap: '5px' }}>
                  <Quote size={13} />
                  原文引文
                </span>
                <span class="mg-mono mg-hint">{evQuotes.length} 句</span>
              </label>
              <div class="mg-col" style={{ gap: '8px' }}>
                {evQuotes.map((quote, idx) => (
                  <div key={idx} class="mg-quote-block">
                    <div style={{ paddingRight: '20px' }}>“{quote}”</div>
                    <button
                      type="button"
                      title="删除此引文"
                      style={{ position: 'absolute', top: '8px', right: '8px', color: 'var(--mg-ink-muted)' }}
                      onClick={() => setEvQuotes((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                {evQuotes.length === 0 && <span class="mg-hint">暂无原文引文</span>}
              </div>
              <div class="mg-row" style={{ marginTop: '4px' }}>
                <input
                  type="text"
                  class="mg-input"
                  placeholder="补充一句关键原话…"
                  value={newQuote}
                  onInput={(e) => setNewQuote((e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  onClick={() => {
                    if (newQuote.trim()) {
                      setEvQuotes((prev) => [...prev, newQuote.trim()]);
                      setNewQuote('');
                    }
                  }}
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>
          </>
        )}

        {/* ================= EDGE INSPECTOR ================= */}
        {edge && (
          <>
            <div class="mg-card" style={{ padding: '10px 12px' }}>
              <div class="mg-hint" style={{ marginBottom: '6px' }}>
                连接节点（点击查看）
              </div>
              <div class="mg-row" style={{ flexWrap: 'wrap', gap: '6px' }}>
                {(() => {
                  const from = resolveNodeLabel(edge.fromId);
                  const to = resolveNodeLabel(edge.toId);
                  return (
                    <>
                      <button
                        type="button"
                        class={`mg-badge ${from.kind === 'entity' ? 'mg-badge--entity' : 'mg-badge--event'}`}
                        onClick={() => onSelect({ kind: from.kind, id: edge.fromId })}
                      >
                        {from.label}
                      </button>
                      <ArrowRight size={13} style={{ color: 'var(--mg-ink-muted)' }} />
                      <button
                        type="button"
                        class={`mg-badge ${to.kind === 'entity' ? 'mg-badge--entity' : 'mg-badge--event'}`}
                        onClick={() => onSelect({ kind: to.kind, id: edge.toId })}
                      >
                        {to.label}
                      </button>
                    </>
                  );
                })()}
              </div>
            </div>

            <div class="mg-form-grid">
              <div class="mg-field">
                <label class="mg-label">关系类型</label>
                <select
                  class="mg-select"
                  value={edgeKind}
                  onChange={(e) => setEdgeKind((e.target as HTMLSelectElement).value as EdgeKind)}
                >
                  {(Object.keys(EDGE_KIND_LABELS) as EdgeKind[]).map((k) => (
                    <option key={k} value={k}>
                      {EDGE_KIND_LABELS[k]} ({k})
                    </option>
                  ))}
                </select>
              </div>
              <div class="mg-field">
                <label class="mg-label">失效楼层（留空=仍有效）</label>
                <input
                  type="number"
                  class="mg-input mg-mono"
                  placeholder="仍有效"
                  value={edgeInvalidFloor}
                  onInput={(e) => setEdgeInvalidFloor((e.target as HTMLInputElement).value)}
                />
                {(() => {
                  const baseEdge = getEdgeBeforeAlertGrant(edge);
                  return edge.invalidAtFloor !== undefined &&
                    edge.invalidAtFloor !== baseEdge.invalidAtFloor ? (
                    <span class="mg-hint">
                      当前受「确认已知情」派生效力于 #{edge.invalidAtFloor} 楼失效（撤销裁决后自动恢复）
                    </span>
                  ) : null;
                })()}
              </div>
            </div>

            <div class="mg-field">
              <label class="mg-label">关系标签</label>
              <input
                type="text"
                class="mg-input"
                value={edgeLabel}
                onInput={(e) => setEdgeLabel((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field">
              <label class="mg-label">详细说明</label>
              <textarea
                class="mg-textarea"
                rows={3}
                placeholder="可选：补充该关系的详细背景…"
                value={edgeDetail}
                onInput={(e) => setEdgeDetail((e.target as HTMLTextAreaElement).value)}
              />
            </div>

            <div class="mg-row-between mg-hint mg-mono">
              <span>生效区间：#{edge.validFromFloor} → {edge.invalidAtFloor ?? '∞'}</span>
              <span>来源楼层：#{edge.sourceFloor} (权重 {edge.weight.toFixed(2)})</span>
            </div>
          </>
        )}
      </div>

      {/* Footer Actions: Lock / Save / Delete */}
      <div class="mg-inspector-footer">
        <div class="mg-row" style={{ gap: '6px' }}>
          <button
            type="button"
            class={`mg-btn mg-btn--sm ${isLocked ? 'mg-btn--xray' : ''}`}
            disabled={isBusy}
            title="锁定后，后续重抽楼层不会覆写此条目"
            onClick={handleToggleLock}
          >
            {isLocked ? <Lock size={13} /> : <Unlock size={13} />}
            {isLocked ? '已防覆写' : '锁定'}
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm mg-btn--danger"
            disabled={isBusy}
            onClick={handleDelete}
          >
            <Trash2 size={13} />
            {confirmDelete ? '确认删除' : '删除'}
          </button>
        </div>

        <button
          type="button"
          class="mg-btn mg-btn--sm mg-btn--primary"
          disabled={isBusy}
          onClick={handleSave}
        >
          <Save size={13} />
          {saving ? '保存中…' : '保存修改'}
        </button>
      </div>
    </aside>
  );
}
