import { replayTimeline } from './timeline';
import { hashJson } from './hash';
import { createEmptyManualOverrides } from '../types/graph';
import type { AlertKnowledgeGrant, DeletedEventRedaction, EntityNode, EventNode, FloorDelta, FloorDeltaStatus, GraphEdge, ManualGraphOverrides, ProjectedGraph } from '../types/graph';

export function isFloorDeltaValid<T extends Pick<FloorDelta, 'proseHash' | 'status'>>(delta: T | null | undefined): delta is T {
  return !!delta && delta.proseHash !== '' && delta.status !== 'error' && delta.status !== 'pending';
}

export function effectiveFloorDeltaStatus(delta: Pick<FloorDelta, 'proseHash' | 'status'> | null | undefined): FloorDeltaStatus {
  if (!delta) return 'unextracted';
  if (delta.status === 'error' || delta.status === 'pending') return delta.status;
  if (delta.proseHash === '') return 'stale_edit';
  return 'ok';
}

type LockKind = 'entities' | 'events' | 'edges';
type LockNode = EntityNode | EventNode | GraphEdge;
type LockPath = ProjectedGraph['activeFloorSwipes'];
export type PathLocked<T> = T & { lockPath?: LockPath };
// A lock taken after confirmation must capture the restriction before the derived expiry.
const beforeGrant = new WeakMap<GraphEdge, GraphEdge>();
export function getEdgeBeforeAlertGrant(edge: GraphEdge): GraphEdge {
  return beforeGrant.get(edge) ?? edge;
}
const updatesNode = (delta: FloorDelta, kind: LockKind, id: string): boolean => kind === 'entities'
  ? delta.upsertEntities.some(node => node.id === id)
  : kind === 'events' ? delta.upsertEvents.some(node => node.id === id) || delta.resolveLoopIds.some(patch => patch.eventId === id)
    : delta.upsertEdges.some(node => node.id === id) || delta.invalidateEdgeIds.some(patch => patch.edgeId === id);
function snapshotFloors(kind: LockKind, node: LockNode): number[] {
  if (kind === 'entities') { const entity = node as EntityNode; return [entity.firstFloor, entity.lastFloor]; }
  if (kind === 'events') { const event = node as EventNode; return [event.floorId, event.openLoop?.resolvedAtFloor ?? event.floorId]; }
  const edge = node as GraphEdge; return [edge.sourceFloor, edge.invalidAtFloor ?? edge.sourceFloor];
}
/** Keep provenance with the saved snapshot, without adding runtime fields to graph nodes. */
export function captureLockedSnapshot<T extends LockNode>(kind: LockKind, node: T, paths: LockPath, deltas: FloorDelta[], mergedEntities: ManualGraphOverrides['mergedEntities'] = {}): PathLocked<T> {
  if ('sourceFloor' in node) node = getEdgeBeforeAlertGrant(node) as T;
  const floors = new Set(snapshotFloors(kind, node));
  const entityIds = new Set([node.id]);
  if (kind === 'entities') for (const sourceId of Object.keys(mergedEntities)) {
    let targetId = sourceId;
    const visited = new Set<string>();
    while (mergedEntities[targetId] && !visited.has(targetId)) { visited.add(targetId); targetId = mergedEntities[targetId]; }
    if (targetId === node.id) entityIds.add(sourceId);
  }
  const activePaths = new Map(paths.map(path => [path.floorId, path.swipeId]));
  for (const delta of deltas) {
    if (activePaths.get(delta.floorId) !== delta.swipeId) continue;
    if (kind === 'entities' && (delta.floorId < (node as EntityNode).firstFloor || delta.floorId > (node as EntityNode).lastFloor)) continue;
    if (kind === 'entities' ? delta.upsertEntities.some(entity => entityIds.has(entity.id)) : updatesNode(delta, kind, node.id)) floors.add(delta.floorId);
  }
  return structuredClone({ ...node, locked: true, lockPath: paths.filter(path => floors.has(path.floorId)) });
}

export interface ProjectionOptions {
  currentProseHashes?: ReadonlyMap<number, string>;
  currentPairedUserProseHashes?: ReadonlyMap<number, string>;
  hiddenFloorIds?: ReadonlySet<number>;
  entityOnlyFloors?: ReadonlySet<number>;
  branchFloorSwipes?: ProjectedGraph['activeFloorSwipes'];
  /** Delta provenance outside a historical slice, keyed by floor and Swipe. */
  branchDeltaHashes?: ReadonlyMap<string, string>;
}

// Runtime-only provenance permits exact historical replay without changing persisted nodes.
const projectionSources = new WeakMap<ProjectedGraph, {
  chatId: string; activeFloorSwipes: ProjectedGraph['activeFloorSwipes']; deltas: FloorDelta[];
  manualOverrides: ManualGraphOverrides; options: ProjectionOptions;
  activeAlertGrants?: Map<string, AlertKnowledgeGrant>;
  projectedFloorEventIds?: Map<number, Set<string>>;
  skippedEventFloors?: Set<number>;
}>();
export const getProjectionSource = (graph: ProjectedGraph) => projectionSources.get(graph);
export function inheritProjectionSource(target: ProjectedGraph, source: ProjectedGraph): void {
  const provenance = projectionSources.get(source);
  if (provenance) projectionSources.set(target, provenance);
}

export function resolveSourceEvent(
  eventId: string,
  deltas: readonly FloorDelta[],
  overrides: ManualGraphOverrides,
  activePaths?: ReadonlyMap<number, number>,
): { event: EventNode; proseHash?: string } | undefined {
  const latestByPath = new Map<string, FloorDelta>();
  for (const delta of deltas) {
    const key = `${delta.floorId}:${delta.swipeId}`;
    const existing = latestByPath.get(key);
    if (!existing || existing.extractedAt <= delta.extractedAt) latestByPath.set(key, delta);
  }
  const snapshotValidForPath = (node: PathLocked<Partial<EventNode>>): boolean => {
    if (node.floorId === undefined || node.swipeId === undefined) return false;
    if (latestByPath.get(`${node.floorId}:${node.swipeId}`)?.proseHash === '') return false;
    if (node.lockPath) {
      return node.lockPath.every(path =>
        (!activePaths || activePaths.get(path.floorId) === path.swipeId)
        && latestByPath.get(`${path.floorId}:${path.swipeId}`)?.proseHash !== '');
    }
    return true;
  };
  const snapshot = overrides.lockedSnapshots?.events?.[eventId] as PathLocked<EventNode> | undefined;
  if (snapshot && (!activePaths || activePaths.get(snapshot.floorId) === snapshot.swipeId) && snapshotValidForPath(snapshot)) {
    const { lockPath: _lockPath, ...cleanSnapshot } = snapshot;
    const delta = latestByPath.get(`${snapshot.floorId}:${snapshot.swipeId}`);
    return {
      event: structuredClone(cleanSnapshot as EventNode),
      ...(delta?.proseHash ? { proseHash: delta.proseHash } : {}),
    };
  }
  const matchingDeltas: Array<{ delta: FloorDelta; event: EventNode }> = [];
  for (const delta of latestByPath.values()) {
    if (delta.proseHash === '') continue;
    const found = delta.upsertEvents.find(event => event.id === eventId);
    if (found) matchingDeltas.push({ delta, event: found });
  }
  if (matchingDeltas.length) {
    const preferred = activePaths
      ? matchingDeltas.filter(({ delta }) => activePaths.get(delta.floorId) === delta.swipeId)
      : [];
    const pool = preferred.length ? preferred : matchingDeltas;
    const best = pool.reduce((latest, candidate) =>
      candidate.delta.extractedAt > latest.delta.extractedAt
      || (candidate.delta.extractedAt === latest.delta.extractedAt && candidate.delta.floorId >= latest.delta.floorId)
        ? candidate : latest);
    const patch = overrides.eventPatches?.[eventId] as PathLocked<Partial<EventNode>> | undefined;
    const applyPatch = patch && !(patch.locked && patch.floorId !== undefined && patch.swipeId !== undefined && !snapshotValidForPath(patch));
    const merged: EventNode = applyPatch
      ? { ...structuredClone(best.event), ...structuredClone(patch), id: eventId }
      : structuredClone(best.event);
    delete (merged as PathLocked<EventNode>).lockPath;
    merged.actorIds = [...(merged.actorIds ?? [])];
    merged.targetIds = [...(merged.targetIds ?? [])];
    merged.verbatimQuotes = [...(merged.verbatimQuotes ?? [])];
    return { event: merged, proseHash: best.delta.proseHash };
  }
  const patch = overrides.eventPatches?.[eventId] as PathLocked<Partial<EventNode>> | undefined;
  if (patch && patch.floorId !== undefined && patch.swipeId !== undefined && typeof patch.atom === 'string'
    && (!activePaths || activePaths.get(patch.floorId) === patch.swipeId) && snapshotValidForPath(patch)) {
    const { lockPath: _lockPath, ...cleanPatch } = patch;
    const delta = latestByPath.get(`${patch.floorId}:${patch.swipeId}`);
    const event: EventNode = {
      ...structuredClone(cleanPatch),
      id: eventId,
      floorId: patch.floorId,
      swipeId: patch.swipeId,
      modality: patch.modality ?? 'FACT',
      actorIds: [...(patch.actorIds ?? [])],
      targetIds: [...(patch.targetIds ?? [])],
      atom: patch.atom,
      verbatimQuotes: [...(patch.verbatimQuotes ?? [])],
      salience: patch.salience ?? 1,
    };
    return {
      event,
      ...(delta?.proseHash ? { proseHash: delta.proseHash } : {}),
    };
  }
  return undefined;
}

export function buildEventRedaction(event: EventNode, proseHash?: string): DeletedEventRedaction {
  const secretTexts = [...new Set([event.causalNotes, event.sceneTag, ...event.verbatimQuotes,
    event.openLoop?.description, ...(event.mvuDiffNotes ?? []), event.mvuDiscrepancy]
    .map(text => text?.trim()).filter((text): text is string => !!text))];
  const triggerCondition = event.openLoop?.triggerCondition.trim();
  return {
    eventId: event.id, floorId: event.floorId, swipeId: event.swipeId, atom: event.atom,
    actorIds: [...event.actorIds], targetIds: [...event.targetIds],
    ...(proseHash ? { proseHash } : {}), secretTexts,
    ...(triggerCondition ? { triggerCondition } : {}),
  };
}

export function collectDeletedEventFloors(graph: ProjectedGraph, deltas: readonly FloorDelta[] = [], currentProseHashes?: ReadonlyMap<number, string>): Set<number> {
  const paths = new Map(graph.activeFloorSwipes.map(path => [path.floorId, path.swipeId]));
  const overrides = graph.manualOverrides, deletedIds = new Set(overrides.deletedEventIds), floors = new Set<number>();
  const effectiveProseHashes = currentProseHashes ?? getProjectionSource(graph)?.options.currentProseHashes ?? graph.floorProseHashes;
  const latest = new Map<number, FloorDelta>(), latestNonempty = new Map<number, FloorDelta>();
  for (const delta of deltas) {
    if (delta.chatId !== graph.chatId || paths.get(delta.floorId) !== delta.swipeId) continue;
    if (!latest.has(delta.floorId) || latest.get(delta.floorId)!.extractedAt <= delta.extractedAt) latest.set(delta.floorId, delta);
    if (delta.proseHash && (!latestNonempty.has(delta.floorId) || latestNonempty.get(delta.floorId)!.extractedAt <= delta.extractedAt)) latestNonempty.set(delta.floorId, delta);
  }
  for (const delta of latest.values()) {
    if (delta.proseHash !== '' && delta.upsertEvents.some(event => deletedIds.has(event.id))) floors.add(delta.floorId);
  }
  for (const id of deletedIds) {
    const event = graph.events.get(id);
    if (event && paths.get(event.floorId) === event.swipeId) floors.add(event.floorId);
    for (const node of [overrides.lockedSnapshots?.events?.[id], overrides.eventPatches[id]]) {
      if (node?.floorId !== undefined && node.swipeId !== undefined && paths.get(node.floorId) === node.swipeId
        && latest.get(node.floorId)?.proseHash !== '') floors.add(node.floorId);
    }
    const path = id.match(/^EV_(\d+)_(\d+)_/);
    if (path && paths.get(Number(path[1])) === Number(path[2])) floors.add(Number(path[1]));
  }
  for (const key of overrides.deletedEventPaths ?? []) {
    const path = key.match(/^(\d+):(\d+)$/);
    if (path && paths.get(Number(path[1])) === Number(path[2])) floors.add(Number(path[1]));
  }
  for (const redaction of overrides.deletedEventRedactions ?? []) {
    if (redaction.floorId !== undefined) {
      if (paths.has(redaction.floorId) && paths.get(redaction.floorId) === (redaction.swipeId ?? paths.get(redaction.floorId))) floors.add(redaction.floorId);
    } else if (redaction.proseHash) {
      for (const floorId of paths.keys()) {
        if ((effectiveProseHashes?.get(floorId) ?? latestNonempty.get(floorId)?.proseHash) === redaction.proseHash) floors.add(floorId);
      }
    }
  }
  return floors;
}

export const normalizeEventAtom = (atom: string): string => atom.normalize('NFKC').replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function collectRedactedEventIds(
  graph: ProjectedGraph,
  deltas: readonly FloorDelta[],
  deletedFloors: ReadonlySet<number>,
  currentProseHashes?: ReadonlyMap<number, string>,
  mergedEntitiesOverride?: Readonly<Record<string, string>>,
): Set<string> {
  const mergedEntities = mergedEntitiesOverride
    ?? getProjectionSource(graph)?.manualOverrides.mergedEntities
    ?? graph.manualOverrides.mergedEntities;
  const canonical = (id: string): string => {
    const visited: string[] = [];
    while (mergedEntities[id] && !visited.includes(id)) { visited.push(id); id = mergedEntities[id]; }
    return visited.includes(id) ? [...visited.slice(visited.indexOf(id))].sort()[0] : id;
  };
  const deletedEntities = new Set(graph.manualOverrides.deletedEntityIds.flatMap(id => [id, canonical(id)]));
  for (const sourceId of Object.keys(mergedEntities)) {
    if (deletedEntities.has(canonical(sourceId))) deletedEntities.add(sourceId);
  }
  const entitySet = (ids: string[]) => JSON.stringify([...new Set(ids.map(canonical).filter(id => !deletedEntities.has(id)))].sort());
  const redactions = (graph.manualOverrides.deletedEventRedactions ?? [])
    .filter(redaction => !!redaction.atom?.trim()).map(redaction => ({ ...redaction, atom: normalizeEventAtom(redaction.atom!),
      actors: redaction.actorIds !== undefined ? entitySet(redaction.actorIds) : undefined,
      targets: redaction.targetIds !== undefined ? entitySet(redaction.targetIds) : undefined }));
  if (!redactions.length) return new Set();
  const effectiveProseHashes = currentProseHashes ?? getProjectionSource(graph)?.options.currentProseHashes ?? graph.floorProseHashes;
  const paths = new Map(graph.activeFloorSwipes.map(path => [path.floorId, path.swipeId]));
  const latest = new Map<number, FloorDelta>();
  for (const delta of deltas) {
    if (delta.chatId !== graph.chatId || paths.get(delta.floorId) !== delta.swipeId) continue;
    if (!latest.has(delta.floorId) || latest.get(delta.floorId)!.extractedAt <= delta.extractedAt) latest.set(delta.floorId, delta);
  }
  const ids = new Set<string>();
  for (const event of graph.events.values()) {
    const atom = normalizeEventAtom(event.atom);
    if (redactions.some(redaction => {
      if (redaction.atom !== atom || redaction.actors !== undefined && redaction.actors !== entitySet(event.actorIds)
        || redaction.targets !== undefined && redaction.targets !== entitySet(event.targetIds)) return false;
      if (redaction.floorId !== undefined) return event.floorId === redaction.floorId && (redaction.swipeId === undefined || event.swipeId === redaction.swipeId);
      if (redaction.proseHash !== undefined) {
        if (redaction.proseHash === '') return false;
        if (effectiveProseHashes !== undefined || deltas.length > 0) {
          const floorHash = effectiveProseHashes?.get(event.floorId) ?? latest.get(event.floorId)?.proseHash;
          return !!floorHash && floorHash === redaction.proseHash;
        }
        return deletedFloors.has(event.floorId);
      }
      return deletedFloors.has(event.floorId);
    })) ids.add(event.id);
  }
  return ids;
}

export function resolveMergedEntityId(id: string, merged: ManualGraphOverrides['mergedEntities']): string {
  const visited: string[] = [];
  while (merged[id] && !visited.includes(id)) { visited.push(id); id = merged[id]; }
  // A malformed imported cycle has one deterministic representative.
  return visited.includes(id) ? [...visited.slice(visited.indexOf(id))].sort()[0] : id;
}

const alertKnowledgePrefix = 'R_ALERT_KNOWS_';
export function alertKnowledgeEdgeId(alertId: string): string {
  return alertKnowledgePrefix + hashJson([alertId]);
}
export const isAlertKnowledgeId = (id: string): boolean => id.startsWith(alertKnowledgePrefix);
export const isAlertKnowledge = (edge: GraphEdge) => isAlertKnowledgeId(edge.id);
export function hasValidAlertKnowledgeId({ id, alertId }: AlertKnowledgeGrant): boolean {
  return id === alertKnowledgeEdgeId(alertId);
}

export function removeAddedEdge(overrides: ManualGraphOverrides, id: string) {
  delete overrides.addedEdges?.[id];
  delete overrides.edgePatches[id];
  if (overrides.lockedSnapshots) delete overrides.lockedSnapshots.edges[id];
}

export function projectGraph(chatId: string, activeFloorSwipes: ProjectedGraph['activeFloorSwipes'], deltas: FloorDelta[], manualOverrides: ManualGraphOverrides = createEmptyManualOverrides(), options: ProjectionOptions = {}): ProjectedGraph {
  const embeddingKeys = new Map<string, string>(), embeddingVersions = new Map<string, number>(), invalidatedEmbeddingIds = new Set<string>();
  const graph: ProjectedGraph = { chatId, activeFloorSwipes: [...activeFloorSwipes].sort((a, b) => a.floorId - b.floorId), entities: new Map(), events: new Map(), edges: new Map(), spans: new Map(), floorDeltaStatus: new Map(), manualOverrides: structuredClone(manualOverrides), embeddingKeys, embeddingVersions, invalidatedEmbeddingIds };
  const newest = new Map<string, FloorDelta>();
  for (const delta of deltas.filter(d => d.chatId === chatId)) {
    const key = `${delta.floorId}:${delta.swipeId}`;
    if (!newest.has(key) || newest.get(key)!.extractedAt <= delta.extractedAt) newest.set(key, delta);
  }
  function upsert<T extends LockNode>(map: Map<string, T>, values: T[]) {
    for (const value of values) {
      // Deltas can invalidate a grant, but cannot create or replace its reserved ID.
      if ('sourceFloor' in value && isAlertKnowledgeId(value.id)) continue;
      const existing = map.get(value.id);
      if (existing && 'aliases' in existing && 'aliases' in value) {
        const mergedAliases = [...new Set([...existing.aliases, ...value.aliases])];
        map.set(value.id, { ...value, ...(value.embedding !== undefined ? { embedding: [...value.embedding] } : {}), aliases: mergedAliases, firstFloor: Math.min(existing.firstFloor, value.firstFloor), locked: value.locked ?? false });
      } else {
        const node = { ...value, locked: value.locked ?? false };
        if ('embedding' in node && node.embedding !== undefined) node.embedding = [...node.embedding];
        if ('aliases' in node) node.aliases = [...node.aliases];
        if ('actorIds' in node) {
          node.actorIds = [...node.actorIds]; node.targetIds = [...node.targetIds]; node.verbatimQuotes = [...node.verbatimQuotes];
          if (node.openLoop) node.openLoop = { ...node.openLoop };
          if (node.mvuDiffNotes) node.mvuDiffNotes = [...node.mvuDiffNotes];
          if (node.retrievalCues) {
            node.retrievalCues = {
              version: node.retrievalCues.version,
              ...(node.retrievalCues.concepts ? { concepts: [...node.retrievalCues.concepts] } : {}),
              ...(node.retrievalCues.searchAliases ? { searchAliases: [...node.retrievalCues.searchAliases] } : {}),
              ...(node.retrievalCues.implicitCues ? { implicitCues: [...node.retrievalCues.implicitCues] } : {}),
              ...(node.retrievalCues.contextHint !== undefined ? { contextHint: node.retrievalCues.contextHint } : {}),
            };
          }
        }
        map.set(value.id, node);
      }
    }
  }
  const activePaths = new Map(activeFloorSwipes.map(path => [path.floorId, path.swipeId]));
  const branchPaths = options.branchFloorSwipes ? new Map(options.branchFloorSwipes.map(path => [path.floorId, path.swipeId])) : activePaths;
  const floorProseHashes = new Map<number, string>(), blockedFloors = new Set<number>();
  for (const path of graph.activeFloorSwipes) {
    const delta = newest.get(`${path.floorId}:${path.swipeId}`);
    if (delta?.proseHash === '') blockedFloors.add(path.floorId);
    const proseHash = options.currentProseHashes?.get(path.floorId) ?? (delta?.proseHash || undefined);
    if (proseHash) floorProseHashes.set(path.floorId, proseHash);
  }
  graph.floorProseHashes = floorProseHashes;
  // A decision can be made after the historical cut. Only its branch identity crosses the cut.
  const matchesBranch = (path: AlertKnowledgeGrant['sourcePath']) => path.every(({ floorId, swipeId, proseHash }) => {
    if (branchPaths.get(floorId) !== swipeId || blockedFloors.has(floorId)) return false;
    const key = `${floorId}:${swipeId}`;
    const deltaHash = newest.get(key)?.proseHash ?? options.branchDeltaHashes?.get(key);
    if (deltaHash === '') return false;
    const hash = floorProseHashes.get(floorId) ?? (options.currentProseHashes ? options.currentProseHashes.get(floorId) : deltaHash);
    return !proseHash || (hash === undefined ? options.currentProseHashes === undefined : hash === proseHash);
  });
  const additions = new Map(Object.entries(manualOverrides.addedEdges ?? {}));
  const activeAlertGrants = new Map<string, AlertKnowledgeGrant>();
  const decisions = (graph.manualOverrides.alertKnowledgeGrants ?? []).filter(grant => matchesBranch(grant.sourcePath))
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const grant of decisions) {
    if (!hasValidAlertKnowledgeId(grant)) continue;
    // The path selects the latest decision. Floor invalidations always target the same edge ID.
    if (grant.active && grant.edge) {
      activeAlertGrants.set(grant.id, grant);
      additions.set(grant.id, grant.edge);
    } else {
      activeAlertGrants.delete(grant.id);
      additions.delete(grant.id);
    }
  }
  const additionsByFloor = new Map<number, GraphEdge[]>();
  for (const [id, edge] of additions) {
    if (activePaths.get(edge.sourceFloor) !== edge.sourceSwipeId || blockedFloors.has(edge.sourceFloor)
      || options.entityOnlyFloors?.has(edge.sourceFloor)) continue;
    if (isAlertKnowledgeId(id)) {
      const grant = activeAlertGrants.get(id);
      const delta = newest.get(`${edge.sourceFloor}:${edge.sourceSwipeId}`);
      const hidden = options.hiddenFloorIds;
      if (hidden?.has(edge.sourceFloor) || !isFloorDeltaValid(delta) || delta.proseHash !== floorProseHashes.get(edge.sourceFloor)) continue;
      if (delta.pairedUserProseHash && (!activePaths.has(delta.floorId - 1) || hidden?.has(delta.floorId - 1))) continue;
      if (hidden?.size && delta.evidenceSpans.some(span => span.role === 'user' && hidden.has(span.floorId))) continue;
      const alert = delta.continuityAlerts?.find(item => item.kind === 'epistemic_leak'
        && item.floorId === edge.sourceFloor && item.swipeId === edge.sourceSwipeId
        && (grant ? item.id === grant.alertId : alertKnowledgeEdgeId(item.id) === id));
      if (!alert || (alert.sourcePath && !matchesBranch(alert.sourcePath))) continue;
      if (grant && (edge.id !== id
        || edge.fromId !== alert.involvedEntityIds[0] || edge.toId !== alert.relatedEventIds[0])) continue;
    }
    const group = additionsByFloor.get(edge.sourceFloor) ?? [];
    group.push({ ...edge, id });
    additionsByFloor.set(edge.sourceFloor, group);
  }
  const deletedEventFloors = collectDeletedEventFloors(graph, [...newest.values()], options.currentProseHashes);
  const projectedFloorEventIds = new Map<number, Set<string>>(), skippedEventFloors = new Set<number>();
  for (const path of graph.activeFloorSwipes) {
    const delta = newest.get(`${path.floorId}:${path.swipeId}`);
    graph.floorDeltaStatus.set(path.floorId, effectiveFloorDeltaStatus(delta));
    const added = additionsByFloor.get(path.floorId);
    if (!delta) {
      for (const edge of added ?? []) graph.edges.set(edge.id, edge);
      continue;
    }
    projectedFloorEventIds.set(path.floorId, new Set(delta.upsertEvents.map(event => event.id)));
    if (blockedFloors.has(path.floorId)) { skippedEventFloors.add(path.floorId); continue; }
    upsert(graph.entities, delta.upsertEntities);
    for (const entity of delta.upsertEntities) { embeddingKeys.set(entity.id, `${path.floorId}::${path.swipeId}::entity::${entity.id}`); embeddingVersions.set(entity.id, delta.extractedAt); }
    if (options.entityOnlyFloors?.has(path.floorId)) { skippedEventFloors.add(path.floorId); continue; }
    upsert(graph.events, delta.upsertEvents);
    for (const event of delta.upsertEvents) { embeddingKeys.set(event.id, `${path.floorId}::${path.swipeId}::event::${event.id}`); embeddingVersions.set(event.id, delta.extractedAt); }
    upsert(graph.edges, delta.upsertEdges);
    for (const edge of added ?? []) graph.edges.set(edge.id, edge);
    for (const span of delta.evidenceSpans) {
      graph.spans.set(span.id, { ...span, ...(span.embedding !== undefined ? { embedding: [...span.embedding] } : {}), entityIds: [...span.entityIds], eventIds: [...span.eventIds] });
      embeddingKeys.set(span.id, `${path.floorId}::${path.swipeId}::span::${span.id}`);
      embeddingVersions.set(span.id, delta.extractedAt);
    }
    for (const patch of delta.invalidateEdgeIds) {
      const edge = graph.edges.get(patch.edgeId);
      if (edge && !(edge.locked && isAlertKnowledgeId(edge.id))) edge.invalidAtFloor = patch.invalidAtFloor;
    }
    for (const patch of delta.resolveLoopIds) {
      const event = graph.events.get(patch.eventId);
      if (event?.openLoop) Object.assign(event.openLoop, { status: patch.status, resolvedAtFloor: patch.resolvedAtFloor });
    }
  }
  const pathValid = (path: LockPath[number], kind: LockKind) => activePaths.get(path.floorId) === path.swipeId
    && newest.has(`${path.floorId}:${path.swipeId}`) && !blockedFloors.has(path.floorId)
    && (kind === 'entities' || !options.entityOnlyFloors?.has(path.floorId));
  const mergedSourcesOf = (targetId: string): Set<string> => {
    const ids = new Set([targetId]);
    for (const sourceId of Object.keys(manualOverrides.mergedEntities)) {
      let current = sourceId;
      const visited = new Set<string>();
      while (manualOverrides.mergedEntities[current] && !visited.has(current)) { visited.add(current); current = manualOverrides.mergedEntities[current]; }
      if (current === targetId) ids.add(sourceId);
    }
    return ids;
  };
  function snapshotValid(kind: LockKind, node: LockNode): boolean {
    const floors = snapshotFloors(kind, node);
    const recorded = (node as PathLocked<LockNode>).lockPath;
    const min = Math.min(...floors), max = Math.max(...floors);
    const mergedSourceFloorsOk = (): boolean => {
      if (kind !== 'entities') return true;
      const sourceIds = mergedSourcesOf(node.id);
      if (sourceIds.size <= 1) return true;
      return deltas
        .filter(delta => delta.chatId === chatId && delta.floorId >= min && delta.floorId <= max && delta.upsertEntities.some(entity => entity.id !== node.id && sourceIds.has(entity.id)))
        .every(delta => pathValid(delta, kind));
    };
    if (recorded) return floors.every(floor => recorded.some(path => path.floorId === floor)) && recorded.every(path => pathValid(path, kind)) && mergedSourceFloorsOk();
    // Legacy snapshots have no provenance. Reject ambiguous swipe histories rather than
    // letting an update from another swipe overwrite the current projection.
    if (!floors.every(floor => activePaths.has(floor) && pathValid({ floorId: floor, swipeId: activePaths.get(floor)! }, kind))) return false;
    const entityIds = kind === 'entities' ? mergedSourcesOf(node.id) : new Set([node.id]);
    return deltas.filter(delta => delta.chatId === chatId && delta.floorId >= min && delta.floorId <= max && (kind === 'entities' ? delta.upsertEntities.some(entity => entityIds.has(entity.id)) : updatesNode(delta, kind, node.id))).every(delta => pathValid(delta, kind));
  }
  function patches<T extends LockNode>(map: Map<string, T>, patchMap: Record<string, Partial<T>>, kind: LockKind) {
    for (const [id, patch] of Object.entries(patchMap)) if (map.has(id)) {
      if (kind === 'edges' && isAlertKnowledgeId(id)) continue;
      const complete = kind === 'entities' ? 'firstFloor' in patch && 'lastFloor' in patch : kind === 'events' ? 'floorId' in patch && 'swipeId' in patch : 'sourceFloor' in patch && 'sourceSwipeId' in patch;
      if (patch.locked && complete && !snapshotValid(kind, patch as T)) continue;
      const merged = { ...map.get(id)!, ...structuredClone(patch), id };
      if (kind === 'entities') {
        const previous = map.get(id)! as EntityNode;
        const entity = merged as EntityNode;
        const embeddingTextChanged = previous.name !== entity.name || previous.summary !== entity.summary
          || JSON.stringify(previous.aliases) !== JSON.stringify(entity.aliases);
        if (embeddingTextChanged && !Object.prototype.hasOwnProperty.call(patch, 'embedding')) { delete entity.embedding; invalidatedEmbeddingIds.add(id); }
        if (Object.prototype.hasOwnProperty.call(patch, 'embedding') && !(patch as Partial<EntityNode>).embedding) invalidatedEmbeddingIds.add(id);
      }
      if (kind === 'events') {
        const previous = map.get(id)! as EventNode;
        const event = merged as EventNode;
        const embeddingTextChanged = previous.atom !== event.atom
          || (previous.causalNotes ?? '') !== (event.causalNotes ?? '');
        if (embeddingTextChanged && !Object.prototype.hasOwnProperty.call(patch, 'embedding')) { delete event.embedding; invalidatedEmbeddingIds.add(id); }
        if (Object.prototype.hasOwnProperty.call(patch, 'embedding') && !(patch as Partial<EventNode>).embedding) invalidatedEmbeddingIds.add(id);
      }
      map.set(id, merged);
    }
  }
  patches(graph.entities, manualOverrides.entityPatches, 'entities');
  patches(graph.events, manualOverrides.eventPatches, 'events');
  patches(graph.edges, manualOverrides.edgePatches, 'edges');
  const restore = <T extends LockNode>(map: Map<string, T>, snapshot: T) => {
    const { lockPath: _path, ...value } = snapshot as PathLocked<T>;
    const node = value as T;
    const previous = map.get(snapshot.id);
    if (previous && 'atom' in previous && 'atom' in node && !node.embedding && (previous.atom !== node.atom || (previous.causalNotes ?? '') !== (node.causalNotes ?? ''))) invalidatedEmbeddingIds.add(snapshot.id);
    if (previous && 'summary' in previous && 'summary' in node && !node.embedding && (previous.name !== node.name || previous.summary !== node.summary)) invalidatedEmbeddingIds.add(snapshot.id);
    map.set(snapshot.id, structuredClone({ ...node, locked: true }) as T);
  };
  for (const snapshot of Object.values(manualOverrides.lockedSnapshots?.entities ?? {})) {
    if (snapshotValid('entities', snapshot)) restore(graph.entities, snapshot);
  }
  for (const snapshot of Object.values(manualOverrides.lockedSnapshots?.events ?? {})) {
    if (activePaths.get(snapshot.floorId) === snapshot.swipeId && snapshotValid('events', snapshot)) restore(graph.events, snapshot);
  }
  for (const snapshot of Object.values(manualOverrides.lockedSnapshots?.edges ?? {})) {
    if (isAlertKnowledgeId(snapshot.id) || activePaths.get(snapshot.sourceFloor) !== snapshot.sourceSwipeId || !snapshotValid('edges', snapshot)) continue;
    restore(graph.edges, snapshot);
  }

  const resolveMergedTarget = (id: string) => resolveMergedEntityId(id, manualOverrides.mergedEntities);
  const canonical = (originalId: string): string => {
    const resolved = resolveMergedTarget(originalId);
    return graph.entities.has(resolved) ? resolved : originalId;
  };
  for (const [id, entity] of graph.entities) {
    const targetId = canonical(id);
    if (targetId === id) continue;
    const target = graph.entities.get(targetId);
    if (!target) continue;
    target.aliases = [...new Set([...target.aliases, entity.name, ...entity.aliases])].filter(a => a !== target.name);
    target.firstFloor = Math.min(target.firstFloor, entity.firstFloor);
    target.lastFloor = Math.max(target.lastFloor, entity.lastFloor);
    graph.entities.delete(id);
  }
  const deletedEntities = new Set(manualOverrides.deletedEntityIds.flatMap(id => [id, resolveMergedTarget(id)]));
  for (const sourceId of Object.keys(manualOverrides.mergedEntities)) {
    if (deletedEntities.has(resolveMergedTarget(sourceId))) deletedEntities.add(sourceId);
  }
  for (const id of deletedEntities) graph.entities.delete(id);
  for (const id of manualOverrides.deletedEventIds) graph.events.delete(id);
  for (const id of collectRedactedEventIds(graph, [...newest.values()], deletedEventFloors, options.currentProseHashes)) graph.events.delete(id);
  for (const event of graph.events.values()) {
    delete (event as EventNode & { storyTime?: unknown }).storyTime;
    if (deletedEventFloors.has(event.floorId)) event.verbatimQuotes = [];
    event.actorIds = [...new Set(event.actorIds.map(canonical))].filter(id => graph.entities.has(id));
    event.targetIds = [...new Set(event.targetIds.map(canonical))].filter(id => graph.entities.has(id));
  }
  const exists = (id: string) => graph.entities.has(id) || graph.events.has(id);
  const grants = new Map<string, number[]>();
  const pair = (edge: GraphEdge) => JSON.stringify([edge.fromId, edge.toId]);
  for (const [id, edge] of graph.edges) {
    edge.fromId = canonical(edge.fromId); edge.toId = canonical(edge.toId);
    if ((manualOverrides.deletedEdgeIds.includes(id) && !activeAlertGrants.has(id)) || !exists(edge.fromId) || !exists(edge.toId)) graph.edges.delete(id);
    else if (edge.kind === 'KNOWS' && isAlertKnowledgeId(id) && (edge.invalidAtFloor ?? Infinity) > Math.max(edge.sourceFloor, edge.validFromFloor)) {
      const key = pair(edge), floors = grants.get(key) ?? [];
      floors.push(edge.validFromFloor);
      grants.set(key, floors);
    }
  }
  // Derive expiry from this projection only, after locks, merges and deletions.
  if (grants.size) for (const edge of graph.edges.values()) {
    if (edge.kind !== 'UNAWARE_OF' && edge.kind !== 'MISBELIEVES') continue;
    const start = Math.max(edge.sourceFloor, edge.validFromFloor);
    let expiry = edge.invalidAtFloor ?? Infinity;
    for (const floor of grants.get(pair(edge)) ?? []) if (floor >= start) expiry = Math.min(expiry, floor);
    if (expiry < (edge.invalidAtFloor ?? Infinity)) {
      const projected = { ...edge, invalidAtFloor: expiry };
      beforeGrant.set(projected, edge);
      graph.edges.set(edge.id, projected);
    }
  }
  for (const [id, span] of graph.spans) {
    span.entityIds = [...new Set(span.entityIds.map(canonical))].filter(id => graph.entities.has(id));
    // Raw evidence cannot be split safely when any referenced event disappears.
    if (span.eventIds.some(id => !graph.events.has(id)) || deletedEventFloors.has(span.floorId)) graph.spans.delete(id);
  }
  const floorActiveEntityIds = new Map<number, string[]>();
  for (const path of graph.activeFloorSwipes) {
    if (skippedEventFloors.has(path.floorId)) continue;
    const delta = newest.get(`${path.floorId}:${path.swipeId}`);
    if (!delta?.nextTurnHooks?.activeEntityIds?.length) continue;
    floorActiveEntityIds.set(path.floorId, [...new Set(delta.nextTurnHooks.activeEntityIds.map(canonical))].filter(id => graph.entities.has(id)));
  }
  graph.floorActiveEntityIds = floorActiveEntityIds;
  graph.timeline = replayTimeline(graph.activeFloorSwipes, newest, blockedFloors, options.entityOnlyFloors, manualOverrides.floorTimeMarks);
  projectionSources.set(graph, { chatId, activeFloorSwipes: graph.activeFloorSwipes, deltas, manualOverrides: graph.manualOverrides, options, activeAlertGrants, projectedFloorEventIds, skippedEventFloors });
  return graph;
}
