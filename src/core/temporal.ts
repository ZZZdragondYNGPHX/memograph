import { createEmptyManualOverrides } from '../types/graph';
import type { EntityNode, EventNode, FloorDelta, GraphEdge, ManualGraphOverrides, ProjectedGraph } from '../types/graph';
import { collectDeletedEventFloors, collectRedactedEventIds, getProjectionSource, inheritProjectionSource, projectGraph, type PathLocked, type ProjectionOptions } from './ledger';
import { replayTimeline } from './timeline';

function assertFloor(floor: number): void {
  if (!Number.isInteger(floor) || floor < 0) throw new RangeError('asOfFloor must be a non-negative integer');
}

/**
 * Untimestamped manual edits cannot establish when they became true. When replaying
 * a past prefix, only complete, floor-scoped patches/snapshots are admissible;
 * unscoped deletions and merges are omitted by default. Recall can preserve current
 * deletions so a historical query still respects manual redactions.
 */
function scopeOverrides(overrides: ManualGraphOverrides, floor: number, historical: boolean, preserveDeletions = false): ManualGraphOverrides {
  const scoped = structuredClone(overrides);
  if (scoped.alertKnowledgeGrants) scoped.alertKnowledgeGrants = scoped.alertKnowledgeGrants.filter(grant => !grant.edge || grant.edge.sourceFloor <= floor);
  scoped.floorTimeMarks = Object.fromEntries(Object.entries(scoped.floorTimeMarks ?? {}).filter(([key]) => Number(key.split(':')[0]) <= floor));
  if (scoped.deletedEventPaths) {
    if (!historical || preserveDeletions) scoped.deletedEventPaths = scoped.deletedEventPaths.filter(key => Number(key.split(':')[0]) <= floor);
    else delete scoped.deletedEventPaths;
  }
  if (historical && !preserveDeletions) delete scoped.deletedEventRedactions;
  else if (scoped.deletedEventRedactions) scoped.deletedEventRedactions = scoped.deletedEventRedactions.filter(redaction => redaction.floorId === undefined || redaction.floorId <= floor);
  const entitySafe = (node: Partial<EntityNode>) => node.firstFloor !== undefined && node.lastFloor !== undefined && node.firstFloor <= floor && node.lastFloor <= floor;
  const eventSafe = (node: Partial<EventNode>) => node.floorId !== undefined && node.floorId <= floor && (node.openLoop?.resolvedAtFloor ?? 0) <= floor;
  const edgeSafe = (node: Partial<GraphEdge>) => node.sourceFloor !== undefined && node.validFromFloor !== undefined
    && node.sourceFloor <= floor && node.validFromFloor <= floor && (node.invalidAtFloor ?? 0) <= floor;
  const safePath = (node: object) => (node as PathLocked<object>).lockPath?.every(path => path.floorId <= floor) ?? true;
  scoped.entityPatches = Object.fromEntries(Object.entries(scoped.entityPatches).filter(([, node]) => (historical ? entitySafe(node) : (node.firstFloor ?? 0) <= floor && (node.lastFloor ?? 0) <= floor) && safePath(node)));
  scoped.eventPatches = Object.fromEntries(Object.entries(scoped.eventPatches).filter(([, node]) => (historical ? eventSafe(node) : (node.floorId ?? 0) <= floor && (node.openLoop?.resolvedAtFloor ?? 0) <= floor) && safePath(node)));
  scoped.edgePatches = Object.fromEntries(Object.entries(scoped.edgePatches).filter(([, node]) => (historical ? edgeSafe(node) : (node.sourceFloor ?? 0) <= floor && (node.validFromFloor ?? 0) <= floor && (node.invalidAtFloor ?? 0) <= floor) && safePath(node)));
  scoped.lockedSnapshots = {
    entities: Object.fromEntries(Object.entries(scoped.lockedSnapshots?.entities ?? {}).filter(([, node]) => entitySafe(node) && safePath(node))),
    events: Object.fromEntries(Object.entries(scoped.lockedSnapshots?.events ?? {}).filter(([, node]) => eventSafe(node) && safePath(node))),
    edges: Object.fromEntries(Object.entries(scoped.lockedSnapshots?.edges ?? {}).filter(([, node]) => edgeSafe(node) && safePath(node))),
  };
  if (historical) {
    if (!preserveDeletions) { scoped.deletedEntityIds = []; scoped.deletedEventIds = []; scoped.deletedEdgeIds = []; }
    else {
      const deleted = new Set(scoped.deletedEntityIds);
      for (const sourceId of Object.keys(scoped.mergedEntities)) {
        let targetId = sourceId;
        const visited = new Set<string>();
        while (scoped.mergedEntities[targetId] && !visited.has(targetId)) { visited.add(targetId); targetId = scoped.mergedEntities[targetId]; }
        if (deleted.has(targetId)) deleted.add(sourceId);
      }
      scoped.deletedEntityIds = [...deleted];
    }
    scoped.mergedEntities = {};
  }
  return scoped;
}

export function projectGraphAsOfFloor(
  chatId: string,
  activeFloorSwipes: ProjectedGraph['activeFloorSwipes'],
  deltas: FloorDelta[],
  asOfFloor: number,
  manualOverrides: ManualGraphOverrides = createEmptyManualOverrides(),
  options: ProjectionOptions & { historical?: boolean; preserveDeletions?: boolean } = {},
): ProjectedGraph {
  assertFloor(asOfFloor);
  const { historical: requestedHistorical, preserveDeletions, ...projectionOptions } = options;
  const historical = requestedHistorical ?? (activeFloorSwipes.some(path => path.floorId > asOfFloor) || deltas.some(delta => delta.chatId === chatId && delta.floorId > asOfFloor));
  if (manualOverrides.alertKnowledgeGrants?.length) {
    // A future decision still depends on the text of that Swipe. Never replay the future nodes.
    const later = new Map<string, FloorDelta>();
    for (const delta of deltas) {
      if (delta.chatId !== chatId || delta.floorId <= asOfFloor) continue;
      const key = `${delta.floorId}:${delta.swipeId}`;
      if ((later.get(key)?.extractedAt ?? -Infinity) <= delta.extractedAt) later.set(key, delta);
    }
    if (later.size) {
      const hashes = new Map(options.branchDeltaHashes);
      for (const [key, delta] of later) hashes.set(key, delta.proseHash);
      projectionOptions.branchDeltaHashes = hashes;
    }
  }
  const graph = projectGraph(chatId, activeFloorSwipes.filter(path => path.floorId <= asOfFloor), deltas.filter(delta => delta.floorId <= asOfFloor),
    scopeOverrides(manualOverrides, asOfFloor, historical, preserveDeletions),
    { ...projectionOptions, branchFloorSwipes: projectionOptions.branchFloorSwipes ?? activeFloorSwipes });
  // Imported deltas may already carry later invalidation / resolution metadata.
  return sliceNodes(graph, asOfFloor, {
    historical,
    preserveDeletions,
    ...(preserveDeletions ? { mergedEntities: manualOverrides.mergedEntities } : {}),
  });
}

function sliceNodes(
  graph: ProjectedGraph,
  floor: number,
  options: { historical?: boolean; preserveDeletions?: boolean; mergedEntities?: Readonly<Record<string, string>> } = {},
): ProjectedGraph {
  const overrides = scopeOverrides(graph.manualOverrides, floor, options.historical ?? graph.activeFloorSwipes.some(path => path.floorId > floor), options.preserveDeletions);
  const omitted = (before: object, after: object) => Object.keys(before).filter(id => !Object.hasOwn(after, id));
  const unsafeEntities = new Set([
    ...omitted(graph.manualOverrides.entityPatches, overrides.entityPatches),
    ...omitted(graph.manualOverrides.lockedSnapshots?.entities ?? {}, overrides.lockedSnapshots?.entities ?? {}),
    ...Object.entries(graph.manualOverrides.mergedEntities).filter(([id]) => !Object.hasOwn(overrides.mergedEntities, id)).flat(),
  ]);
  const unsafeEvents = new Set([...(options.preserveDeletions ? overrides.deletedEventIds : []),
    ...omitted(graph.manualOverrides.eventPatches, overrides.eventPatches),
    ...omitted(graph.manualOverrides.lockedSnapshots?.events ?? {}, overrides.lockedSnapshots?.events ?? {})]);
  const unsafeEdges = new Set([...(options.preserveDeletions ? overrides.deletedEdgeIds : []),
    ...omitted(graph.manualOverrides.edgePatches, overrides.edgePatches),
    ...omitted(graph.manualOverrides.lockedSnapshots?.edges ?? {}, overrides.lockedSnapshots?.edges ?? {})]);
  const source = getProjectionSource(graph);
  // Scoped decisions already resolved these edges during replay, including branch-local revocations.
  for (const id of unsafeEdges) if (source?.activeAlertGrants?.has(id)) unsafeEdges.delete(id);
  const paths = graph.activeFloorSwipes.filter(path => path.floorId <= floor);
  const floorProseHashes = graph.floorProseHashes
    ? new Map([...graph.floorProseHashes].filter(([id]) => id <= floor))
    : undefined;
  const floorActiveEntityIds = graph.floorActiveEntityIds
    ? new Map([...graph.floorActiveEntityIds].filter(([id]) => id <= floor))
    : undefined;
  const scopedGraph: ProjectedGraph = { ...graph, activeFloorSwipes: paths, ...(floorProseHashes ? { floorProseHashes } : {}), ...(floorActiveEntityIds ? { floorActiveEntityIds } : {}), manualOverrides: overrides };
  const deletedEventFloors = collectDeletedEventFloors(scopedGraph, source?.deltas, source?.options.currentProseHashes);
  if (options.preserveDeletions) {
    const mergedEntitiesOverride = options.mergedEntities ?? source?.manualOverrides.mergedEntities ?? graph.manualOverrides.mergedEntities;
    for (const id of collectRedactedEventIds(scopedGraph, source?.deltas ?? [], deletedEventFloors, source?.options.currentProseHashes, mergedEntitiesOverride)) unsafeEvents.add(id);
  }
  const entities = new Map([...graph.entities].filter(([id, entity]) => entity.firstFloor <= floor
    && !(options.preserveDeletions && overrides.deletedEntityIds.includes(id))).map(([id, entity]) =>
    [id, entity.lastFloor <= floor && !unsafeEntities.has(id) ? entity : { ...entity, name: id, aliases: [], summary: '', embedding: undefined, lastFloor: Math.min(entity.lastFloor, floor) }] as const));
  const events = new Map([...graph.events].filter(([id, event]) => event.floorId <= floor && !unsafeEvents.has(id)).map(([id, event]) => {
    const scopedEvent = deletedEventFloors.has(event.floorId) ? { ...event, verbatimQuotes: [] } : event;
    if (event.openLoop?.resolvedAtFloor !== undefined && event.openLoop.resolvedAtFloor > floor) {
      const { resolvedAtFloor: _, ...loop } = event.openLoop;
      return [id, { ...scopedEvent, openLoop: { ...loop, status: 'open' as const } }] as const;
    }
    return [id, scopedEvent] as const;
  }));
  const exists = (id: string) => entities.has(id) || events.has(id);
  const edges = new Map([...graph.edges].filter(([id, edge]) => !unsafeEdges.has(id) && edge.sourceFloor <= floor && edge.validFromFloor <= floor && exists(edge.fromId) && exists(edge.toId))
    .map(([id, edge]) => {
      if (edge.invalidAtFloor !== undefined && edge.invalidAtFloor > floor) {
        const { invalidAtFloor: _, ...active } = edge; return [id, active] as const;
      }
      return [id, edge] as const;
    }));
  // Replaying marks, instead of just retaining clock labels, avoids retroactively
  // activating clocks before the first (future) mark or retaining a future anchor.
  const clockDeltas = new Map<string, FloorDelta>();
  for (const path of paths) {
    const clock = graph.timeline?.floorClocks.get(path.floorId);
    if (clock) clockDeltas.set(`${path.floorId}:${path.swipeId}`, { ...path, proseHash: 'clock', status: 'ok', timeMark: clock.mark } as FloorDelta);
  }
  const timeline = replayTimeline(paths, clockDeltas, new Set(), new Set(), overrides.floorTimeMarks);
  const sliced: ProjectedGraph = { ...graph, entities, events, edges,
    activeFloorSwipes: paths,
    spans: new Map([...graph.spans].filter(([, span]) => span.floorId <= floor && !deletedEventFloors.has(span.floorId) && span.eventIds.every(id => events.has(id)))
      .map(([id, span]) => [id, { ...span, eventIds: span.eventIds.filter(id => events.has(id)), entityIds: span.entityIds.filter(id => entities.has(id)) }])),
    floorDeltaStatus: new Map([...graph.floorDeltaStatus].filter(([id]) => id <= floor)),
    ...(floorProseHashes ? { floorProseHashes } : {}),
    ...(floorActiveEntityIds ? { floorActiveEntityIds: new Map([...floorActiveEntityIds].map(([id, ids]) => [id, ids.filter(entityId => entities.has(entityId))])) } : {}),
    manualOverrides: overrides,
    timeline,
  };
  inheritProjectionSource(sliced, graph);
  return sliced;
}

/** Exact replay when runtime provenance exists; conservative redaction otherwise. */
export function sliceProjectedGraphAsOfFloor(graph: ProjectedGraph, asOfFloor: number, options: {
  historical?: boolean; preserveDeletions?: boolean; hiddenFloorIds?: ReadonlySet<number>;
} = {}): ProjectedGraph {
  assertFloor(asOfFloor);
  const source = getProjectionSource(graph);
  return source
    ? projectGraphAsOfFloor(source.chatId, source.activeFloorSwipes, source.deltas, asOfFloor, source.manualOverrides, { ...source.options, ...options })
    : sliceNodes(graph, asOfFloor, options);
}

export interface StateSlot {
  subjectId: string;
  slotPredicate: 'holder' | 'location' | 'life' | 'faction' | 'health';
  scope: string;
  valueId: string;
  edge: GraphEdge;
  validFromFloor: number;
  invalidAtFloor?: number;
}

function stateSlot(graph: ProjectedGraph, edge: GraphEdge): StateSlot | undefined {
  if (edge.kind !== 'STATE') return;
  const label = edge.label.normalize('NFKC').trim().toLowerCase();
  let predicate: StateSlot['slotPredicate'] | undefined;
  // Match relation predicates, never general identity, skill, or social labels.
  if (/^(持有|持有者|拥有|拥有者|归属|属于|保管|保管者|持有人|holder|owner|owned by|holds)(?:$|[：:\s（(])/.test(label)) predicate = 'holder';
  else if (/^(当前位置|当前所在|位于|所在|身处|location|located at)(?:$|[：:\s（(])/.test(label)) predicate = 'location';
  else if (/^(生死|存活|生命状态|已死|死亡|活着|life|alive|dead)(?:$|[：:\s（(])/.test(label)) predicate = 'life';
  else if (/^(当前阵营|阵营|立场|faction|allegiance)(?:$|[：:\s（(])/.test(label)) predicate = 'faction';
  else if (/^(健康|伤势|健康状态|伤病|health|injury)(?:$|[：:\s（(])/.test(label)) predicate = 'health';
  if (!predicate) return;
  if (predicate === 'holder' && graph.entities.get(edge.fromId)?.kind !== 'item' && graph.entities.get(edge.toId)?.kind !== 'item') return;
  // Possession may be written either person->item ("持有") or item->person ("归属").
  const reverse = predicate === 'holder' && graph.entities.get(edge.toId)?.kind === 'item' && graph.entities.get(edge.fromId)?.kind !== 'item';
  const scope = label.match(/(?:scope|范围)[=:：]\s*([^;；)）]+)/)?.[1]?.trim() ?? 'default';
  return { subjectId: reverse ? edge.toId : edge.fromId, slotPredicate: predicate, scope, valueId: reverse ? edge.fromId : edge.toId,
    edge, validFromFloor: edge.validFromFloor, ...(edge.invalidAtFloor !== undefined ? { invalidAtFloor: edge.invalidAtFloor } : {}) };
}

export function buildStateSlotIndex(graph: ProjectedGraph) {
  const groups = new Map<string, StateSlot[]>();
  for (const edge of graph.edges.values()) {
    const state = stateSlot(graph, edge);
    if (!state) continue;
    const key = JSON.stringify([state.subjectId, state.slotPredicate, state.scope]);
    const group = groups.get(key) ?? []; group.push(state); groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.validFromFloor - b.validFromFloor || a.edge.id.localeCompare(b.edge.id));
    for (const state of group) {
      const successor = group.find(next => next.validFromFloor > state.validFromFloor && next.valueId !== state.valueId);
      if (successor) state.invalidAtFloor = Math.min(state.invalidAtFloor ?? Infinity, successor.validFromFloor);
    }
  }
  const history = [...groups.values()].flat().sort((a, b) => a.validFromFloor - b.validFromFloor || a.edge.id.localeCompare(b.edge.id));
  const getStateHistory = (subjectId: string, slot?: string) => history.filter(state => state.subjectId === subjectId && (!slot || state.slotPredicate === slot));
  const getStatesAtFloor = (subjectId: string, floorId: number, slot?: string) => getStateHistory(subjectId, slot)
    .filter(state => state.validFromFloor <= floorId && (state.invalidAtFloor === undefined || floorId < state.invalidAtFloor));
  const currentFloor = Math.max(0, ...graph.activeFloorSwipes.map(path => path.floorId), ...history.map(state => state.validFromFloor));
  return { getStateHistory, getStatesAtFloor, getCurrentStates: (subjectId: string, slot?: string) => getStatesAtFloor(subjectId, currentFloor, slot) };
}

export function describeEventTemporalMeta(event: EventNode, graph: ProjectedGraph, edges: Iterable<GraphEdge>, deltas: FloorDelta[] = []) {
  const source = getProjectionSource(graph);
  const writes = (deltas.length ? deltas : source?.deltas ?? []).filter(delta => delta.chatId === graph.chatId && delta.floorId === event.floorId && delta.swipeId === event.swipeId && delta.upsertEvents.some(node => node.id === event.id));
  return {
    storyTime: graph.timeline?.floorClocks.get(event.floorId),
    recordedAtFloor: event.floorId,
    knowledgeAcquisitions: [...edges].filter(edge => edge.kind === 'KNOWS' && edge.toId === event.id)
      .map(edge => ({ actorId: edge.fromId, acquiredAtFloor: edge.validFromFloor, evidenceEdgeId: edge.id })),
    ...(writes.length ? { extractedAt: Math.max(...writes.map(delta => delta.extractedAt)) } : {}),
  };
}
