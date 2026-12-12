import {
  createEmptyManualCovenantOverrides, type ActiveCovenantOpportunity, type ContinuityAlert, type CovenantDeltaUpdate,
  type CovenantDraftInput, type CovenantHistoryEntry, type CovenantParticipantKnowledge, type CovenantRecord,
  type ManualCovenantOverrides, type ProjectedCovenantState, type StageDeliveryRecord,
} from '../types/covenant';
import type { EntityNode, EventNode, FloorDelta, GraphEdge, ProjectedGraph } from '../types/graph';
import type { RecallPerspective } from '../types/recall';
import type { SimulationSource } from '../types/simulation';
import { tokenize } from './bm25';
import { filterByPerspective } from './epistemic';
import { isFloorDeltaValid } from './ledger';
import { normalizeForIndex } from './tokenizer';

export function matchesBranchSourcePath(
  path: readonly SimulationSource[] | undefined,
  activeSwipeMap: ReadonlyMap<number, number>,
  activeProseHashes?: ReadonlyMap<number, string>,
): boolean {
  return !path || path.every(({ floorId, swipeId, proseHash }) => {
    const activeHash = activeProseHashes?.get(floorId);
    return activeSwipeMap.get(floorId) === swipeId && (!proseHash || activeHash === undefined || activeHash === proseHash);
  });
}

export function buildCovenantDraftFromEvent(event: EventNode, graph: ProjectedGraph): CovenantDraftInput {
  const characters = (ids: string[]) => ids.filter(id => graph.entities.get(id)?.kind === 'character');
  const actors = characters(event.actorIds);
  const participants = [...new Set([...actors, ...characters(event.targetIds)])];
  const quotes = event.verbatimQuotes.filter(text => text.trim());
  const sceneCues = [...new Set([event.sceneTag, ...(event.retrievalCues?.implicitCues ?? []),
    ...(event.retrievalCues?.concepts ?? [])].filter((text): text is string => !!text?.trim()))];
  return {
    id: `covenant::${event.id}`, kind: 'secret_signal', title: (event.openLoop?.description || event.atom).slice(0, 32),
    signal: quotes[0] || event.atom, meaning: event.causalNotes || event.atom,
    expectedResponse: quotes[1] || event.openLoop?.description || '按约定回应',
    triggerContext: event.openLoop?.triggerCondition || event.retrievalCues?.contextHint || event.sceneTag || event.atom,
    sceneCues, initiatorIds: actors.length ? actors : participants.slice(0, 1), participantIds: participants,
    sourceEventId: event.id, originQuote: quotes[0] || event.atom,
  };
}

export function createCovenantRecord(draft: CovenantDraftInput, sourcePath: SimulationSource[], createdAt: number): CovenantRecord {
  const { participantIds, sourceEventId, ...fields } = structuredClone(draft);
  const source = sourcePath.at(-1);
  const participants = [...new Set([...participantIds, ...fields.initiatorIds])].map(entityId => ({
    entityId, status: 'originator' as const, acquiredAtFloor: source?.floorId ?? 0, acquiredAtSwipeId: source?.swipeId,
    sourceEventId, sourcePath,
  }));
  return {
    ...fields, sceneCues: fields.sceneCues ?? [], participants, history: [], lifecycle: 'dormant',
    source, sourcePath, sourceEventIds: sourceEventId ? [sourceEventId] : [],
    allowProactiveInitiation: fields.allowProactiveInitiation ?? true, cooldownFloors: fields.cooldownFloors ?? 3,
    createdAt, updatedAt: createdAt,
  };
}

function upsertParticipant(record: CovenantRecord, participant: CovenantParticipantKnowledge) {
  const index = record.participants.findIndex(item => item.entityId === participant.entityId);
  if (index < 0) record.participants.push(participant);
  else record.participants[index] = participant;
}

export function canRelearnCovenant(participant: CovenantParticipantKnowledge | undefined, evidence?: EventNode): boolean {
  if (participant?.status !== 'revoked') return true;
  const revokedAt = Math.max(participant.acquiredAtFloor, participant.sourcePath?.at(-1)?.floorId ?? -1);
  return !!evidence && evidence.floorId > revokedAt;
}

function startOffer(record: CovenantRecord, offeredByEntityId: string, floorId: number, swipeId: number,
  sourcePath?: SimulationSource[], signalText = record.signal) {
  record.lifecycle = 'awaiting_response';
  record.lastTriggeredFloor = floorId;
  record.pendingOffer = { offeredAtFloor: floorId, offeredAtSwipeId: swipeId, offeredByEntityId,
    signalText, expiresAfterFloors: 2, sourcePath };
}

function recordOutcome(record: CovenantRecord, entry: CovenantHistoryEntry, update?: CovenantDeltaUpdate) {
  if (record.history.some(item => item.id === entry.id)) return;
  const { outcome, floorId, swipeId, sourcePath, actorId, responderId } = entry;
  const entityId = responderId?.trim() || actorId?.trim();
  if (!entityId && ['answered', 'intercepted', 'learned', 'revoked'].includes(outcome)) return;
  if (outcome === 'modified') entry.signalBefore = record.signal;
  record.history.push(entry);
  record.updatedAt = Math.max(record.updatedAt, entry.createdAt);
  const status = update?.newKnowledgeStatus ?? (outcome === 'learned' || outcome === 'revoked' ? outcome : undefined);
  if (entityId && status && !(status === 'learned' && record.participants.some(item => item.entityId === entityId && item.status === 'originator'))) {
    upsertParticipant(record, { entityId, status, acquiredAtFloor: floorId, acquiredAtSwipeId: swipeId,
      sourceEventId: entry.evidenceEventId, detail: entry.note, sourcePath });
  }
  if (outcome === 'initiated') {
    const offeredByEntityId = actorId ?? record.initiatorIds[0];
    if (!offeredByEntityId) return;
    startOffer(record, offeredByEntityId, floorId, swipeId, sourcePath, update?.signalText || record.signal);
  } else if (outcome === 'answered' || outcome === 'intercepted' || outcome === 'missed' || outcome === 'refused') {
    record.lifecycle = outcome === 'refused' ? 'missed' : outcome;
    delete record.pendingOffer;
  } else if (outcome === 'modified' && update?.signalText) {
    record.signal = update.signalText;
  }
}

export interface CovenantProjectionInput {
  chatId?: string;
  activeFloorSwipes?: SimulationSource[];
  activeProseHashes?: ReadonlyMap<number, string>;
  /** Re-extraction can see later decisions about earlier alerts, but never later story events. */
  alertResolutionPath?: readonly SimulationSource[];
  hiddenFloorIds?: ReadonlySet<number>;
  pairedUserHash?: (floorId: number) => string | undefined;
  deltas: FloorDelta[];
  graph: ProjectedGraph;
  manualOverrides?: ManualCovenantOverrides;
}

export function projectCovenants(input: CovenantProjectionInput): ProjectedCovenantState {
  const { graph, chatId = graph.chatId } = input;
  const activeFloorSwipes: SimulationSource[] = input.activeFloorSwipes ?? graph.activeFloorSwipes;
  const active = new Map(activeFloorSwipes.map(source => [source.floorId, source.swipeId]));
  const newest = new Map<number, FloorDelta>();
  for (const delta of input.deltas) {
    if (delta.chatId !== chatId || active.get(delta.floorId) !== delta.swipeId) continue;
    if ((newest.get(delta.floorId)?.extractedAt ?? -Infinity) <= delta.extractedAt) newest.set(delta.floorId, delta);
  }
  const hashes = new Map<number, string>();
  const paths = [...activeFloorSwipes].sort((a, b) => a.floorId - b.floorId).map(({ floorId, swipeId, proseHash }) => {
    const hash = input.activeProseHashes?.get(floorId) ?? proseHash ?? graph.floorProseHashes?.get(floorId) ?? newest.get(floorId)?.proseHash;
    if (hash !== undefined) hashes.set(floorId, hash);
    return { floorId, swipeId, ...(hash ? { proseHash: hash } : {}) };
  });
  const matches = (path?: SimulationSource[]) => matchesBranchSourcePath(path, active, hashes);
  const unavailable = new Set(input.hiddenFloorIds);
  for (const delta of newest.values()) {
    const userFloor = delta.floorId - 1;
    const hiddenPair = input.hiddenFloorIds?.has(userFloor) && (delta.pairedUserProseHash
      || delta.evidenceSpans.some(span => span.role === 'user' && span.floorId === userFloor));
    const stalePair = delta.pairedUserProseHash && (!active.has(userFloor)
      || (input.pairedUserHash && input.pairedUserHash(userFloor) !== delta.pairedUserProseHash));
    if (hiddenPair || stalePair) unavailable.add(delta.floorId);
  }
  // The generation graph has already omitted hidden events. Resolve their IDs against the active Delta.
  const hiddenEvents = new Set<string>();
  for (const floorId of unavailable) {
    for (const event of newest.get(floorId)?.upsertEvents ?? []) hiddenEvents.add(event.id);
  }
  const visibleSource = (record: CovenantRecord) => {
    const source = record.source ?? record.sourcePath?.at(-1);
    return (!source || (!unavailable.has(source.floorId) && matches([source])))
      && !record.sourceEventIds.some(id => hiddenEvents.has(id))
      && !record.history.some(entry => unavailable.has(entry.floorId))
      && (!record.pendingOffer || !unavailable.has(record.pendingOffer.offeredAtFloor));
  };
  const validFloor = (floorId: number) => {
    if (unavailable.has(floorId)) return false;
    const delta = newest.get(floorId);
    return !delta || (isFloorDeltaValid(delta) && delta.proseHash === hashes.get(floorId));
  };
  const latestFloor = paths.at(-1)?.floorId ?? -1;
  const manualOverrides = input.manualOverrides ? structuredClone(input.manualOverrides) : createEmptyManualCovenantOverrides();
  const covenants = new Map<string, CovenantRecord>(), alerts = new Map<string, ContinuityAlert>();
  const knowledge = new Map<string, GraphEdge[]>(), contradicted = new Set<string>();
  const validEdge = (edge: GraphEdge) => edge.invalidAtFloor === undefined && edge.validFromFloor <= latestFloor
    && active.get(edge.sourceFloor) === edge.sourceSwipeId && validFloor(edge.sourceFloor);
  for (const edge of graph.edges.values()) {
    if (!validEdge(edge)) continue;
    if (edge.kind === 'KNOWS') {
      const edges = knowledge.get(edge.toId) ?? [];
      edges.push(edge);
      knowledge.set(edge.toId, edges);
    } else if (edge.kind === 'CONTRADICTS') {
      const from = graph.events.get(edge.fromId), to = graph.events.get(edge.toId);
      if (from?.modality === 'FACT' && to && from.floorId >= to.floorId) contradicted.add(to.id);
      if (to?.modality === 'FACT' && from && to.floorId > from.floorId) contradicted.add(from.id);
    }
  }
  const syncKnowledge = (record: CovenantRecord, throughFloor: number) => {
    if (record.locked || record.vetoed) return;
    for (const sourceEventId of record.sourceEventIds) {
      for (const edge of knowledge.get(sourceEventId) ?? []) {
        if (Math.max(edge.validFromFloor, edge.sourceFloor) > throughFloor) continue;
        if (record.participants.some(item => item.entityId === edge.fromId)) continue;
        upsertParticipant(record, {
          entityId: edge.fromId, status: 'learned', acquiredAtFloor: edge.validFromFloor,
          acquiredAtSwipeId: edge.sourceSwipeId, sourceEventId, sourcePath: paths.filter(path => path.floorId <= edge.sourceFloor),
        });
      }
    }
  };

  const expireOffer = (record: CovenantRecord, throughFloor: number, index: number) => {
    const offer = record.pendingOffer;
    if (record.locked || record.vetoed || !offer || throughFloor <= offer.offeredAtFloor + offer.expiresAfterFloors) return;
    const { floorId, swipeId } = paths[index];
    recordOutcome(record, {
      id: `missed::${record.id}::${offer.offeredAtFloor}::${offer.offeredAtSwipeId}::${floorId}::${swipeId}`,
      floorId, swipeId, outcome: 'missed', actorId: offer.offeredByEntityId, note: `「${offer.signalText}」未在约定时间内获得回应`,
      createdAt: newest.get(floorId)?.extractedAt ?? record.updatedAt, sourcePath: paths.slice(0, index + 1),
    });
  };

  // Manual creations must be available to later floors. Keep one write order across all operation kinds.
  const operations = [
    ...manualOverrides.creations, ...manualOverrides.patches, ...manualOverrides.locks, ...manualOverrides.vetoes,
    ...manualOverrides.participantUpdates, ...manualOverrides.outcomeOverrides,
    ...manualOverrides.deletions.map(op => ({ ...op, deleted: true })),
  ].filter(op => matches(op.sourcePath)).sort((a, b) => a.createdAt - b.createdAt).map(op => ({
    op, floorId: op.sourcePath?.length ? op.sourcePath.reduce((last, source) => Math.max(last, source.floorId), -1)
      : 'participants' in op ? op.source?.floorId ?? -1 : latestFloor,
  }));
  const deleted = new Set<string>();
  let cursor = 0;
  const applyThrough = (floor: number) => {
    while (cursor < operations.length) {
      const { op, floorId } = operations[cursor];
      if (floorId > floor) break;
      cursor++;
      if ('participants' in op) {
        if (visibleSource(op)) {
          deleted.delete(op.id);
          covenants.set(op.id, structuredClone(op));
        }
        continue;
      }
      const id = 'covenantId' in op ? op.covenantId : op.id;
      if ('deleted' in op) {
        deleted.add(id);
        covenants.delete(id);
        continue;
      }
      if ('locked' in op && op.locked && op.snapshot) {
        if (deleted.has(id) || !matches(op.snapshot.sourcePath) || !visibleSource(op.snapshot)) continue;
        // A re-extraction may have removed the draft or changed optional fields.
        covenants.set(id, { ...structuredClone(op.snapshot), id, locked: true, updatedAt: op.createdAt });
        continue;
      }
      const record = covenants.get(id);
      if (!record) continue;
      if ('patch' in op) {
        const { id: _id, source: _source, sourcePath: _path, createdAt: _created, ...fields } = structuredClone(op.patch);
        Object.assign(record, fields);
        if (fields.lifecycle && fields.lifecycle !== 'awaiting_response') delete record.pendingOffer;
        if (record.lifecycle === 'awaiting_response' && !record.pendingOffer) {
          const eligible = record.participants.filter(person => person.entityId.trim() && person.acquiredAtFloor <= floorId
            && (person.status === 'originator' || person.status === 'learned'));
          const actor = record.initiatorIds.find(id => eligible.some(person => person.entityId === id)) ?? eligible[0]?.entityId;
          const swipeId = active.get(floorId);
          if (actor && swipeId !== undefined) startOffer(record, actor, floorId, swipeId, op.sourcePath);
          else record.lifecycle = 'dormant';
        }
      } else if ('locked' in op) {
        record.locked = op.locked;
      } else if ('vetoed' in op) {
        record.vetoed = op.vetoed;
      } else if ('participant' in op) {
        if (matches(op.participant.sourcePath)) upsertParticipant(record, { ...op.participant, sourcePath: op.sourcePath });
      } else if ('entry' in op) {
        if (matches(op.entry.sourcePath)) recordOutcome(record, { ...op.entry, sourcePath: op.sourcePath, createdAt: op.createdAt });
      }
      record.updatedAt = op.createdAt;
    }
  };
  applyThrough(-1);
  for (const [index, source] of paths.entries()) {
    const { floorId, swipeId } = source;
    const delta = newest.get(floorId);
    if (delta && validFloor(floorId)) {
      for (const draft of delta.upsertCovenants ?? []) {
        const prior = covenants.get(draft.id);
        if (deleted.has(draft.id) || prior?.locked || prior?.vetoed) continue;
        if (draft.sourceEventId && hiddenEvents.has(draft.sourceEventId)) continue;
        if (draft.sourceEventId && !graph.events.has(draft.sourceEventId)
          && (!delta.upsertEvents.some(event => event.id === draft.sourceEventId && event.floorId === floorId)
            || graph.manualOverrides.deletedEventIds.includes(draft.sourceEventId))) continue;
        const record = createCovenantRecord(draft, paths.slice(0, index + 1), delta.extractedAt);
        if (!prior) covenants.set(record.id, record);
        else {
          const { participantIds, sourceEventId, ...fields } = structuredClone(draft);
          Object.assign(prior, fields, { updatedAt: delta.extractedAt });
          if (sourceEventId && !prior.sourceEventIds.includes(sourceEventId)) prior.sourceEventIds.push(sourceEventId);
          for (const person of record.participants) {
            if (!prior.participants.some(item => item.entityId === person.entityId)) prior.participants.push(person);
          }
        }
      }
      for (const [order, update] of (delta.covenantUpdates ?? []).entries()) {
        const record = covenants.get(update.covenantId);
        if (!record || record.locked || record.vetoed || record.lifecycle === 'retired') continue;
        const { actorId, responderId, outcome, evidenceEventId } = update;
        const evidence = evidenceEventId ? graph.events.get(evidenceEventId) : undefined;
        if (evidenceEventId && (!evidence || evidence.floorId > floorId || unavailable.has(evidence.floorId))) continue;
        const response = outcome === 'answered' || outcome === 'intercepted';
        const offer = record.pendingOffer;
        if (response && (!offer || record.lifecycle !== 'awaiting_response' || floorId < offer.offeredAtFloor)) continue;
        if ((response || outcome === 'refused') && (record.lifecycle === 'missed'
          || (offer && floorId > offer.offeredAtFloor + offer.expiresAfterFloors))) continue;
        syncKnowledge(record, floorId);
        const responder = responderId?.trim() || actorId?.trim();
        const participant = record.participants.find(person => person.entityId === responder);
        if (response && (!responder || !participant || participant.acquiredAtFloor > floorId
          || (participant.status !== 'originator' && participant.status !== 'learned'))) continue;
        if ((outcome === 'learned' || update.newKnowledgeStatus === 'learned') && !canRelearnCovenant(participant, evidence)) continue;
        recordOutcome(record, {
          id: `${record.id}::${floorId}::${swipeId}::${order}`, floorId, swipeId, outcome, actorId, responderId,
          evidenceEventId, note: update.detail ?? '', createdAt: delta.extractedAt, sourcePath: paths.slice(0, index + 1),
        }, update);
      }
      for (const alert of delta.continuityAlerts ?? []) {
        if (alert.floorId === floorId && alert.swipeId === swipeId && matches(alert.sourcePath)) {
          alerts.set(alert.id, { ...structuredClone(alert), sourcePath: paths.slice(0, index + 1) });
        }
      }
    }
    applyThrough(floorId);
    // An extracted floor is closed only after its updates. An unextracted deadline stays open until the next floor.
    const throughFloor = delta && validFloor(floorId) ? floorId + 1 : floorId;
    for (const record of covenants.values()) {
      if (!record.pendingOffer) continue;
      // A paired response rejected on this branch cannot close its own deadline.
      const rejectedReply = delta?.pairedUserProseHash && delta.covenantUpdates?.some(update => update.covenantId === record.id
        && (update.outcome === 'intercepted' || update.outcome === 'answered'));
      expireOffer(record, rejectedReply ? floorId : throughFloor, index);
    }
  }
  if (alerts.size && manualOverrides.alertResolutions.length) {
    const branch = input.alertResolutionPath;
    const swipes = branch ? new Map(branch.map(s => [s.floorId, s.swipeId])) : active;
    const prose = branch ? new Map(branch.map(s => [s.floorId, s.proseHash ?? ''])) : hashes;
    for (const op of [...manualOverrides.alertResolutions].sort((a, b) => a.createdAt - b.createdAt)) {
      const alert = alerts.get(op.alertId);
      if (!alert || !matchesBranchSourcePath(op.sourcePath, swipes, prose)) continue;
      alert.resolution = op.resolution;
      alert.resolutionNote = op.note;
      alert.resolvedAt = op.resolution === 'open' ? undefined : op.createdAt;
    }
  }
  for (const record of covenants.values()) {
    if (record.locked || record.vetoed) continue;
    syncKnowledge(record, latestFloor);
    const invalidState = record.requiredStateEdgeIds?.some(id => {
      const edge = graph.edges.get(id);
      return !edge || edge.kind !== 'STATE' || !validEdge(edge);
    });
    if (invalidState || record.sourceEventIds.some(id => contradicted.has(id))) record.lifecycle = 'broken';
  }
  const deliveries = manualOverrides.deliveries.filter(item => active.get(item.floorId) === item.swipeId && matches(item.sourcePath))
    .sort((a, b) => a.createdAt - b.createdAt);
  return { chatId, activeFloorSwipes: paths, covenants, alerts: [...alerts.values()], deliveries, manualOverrides };
}

export interface ForegroundCovenantInput {
  covenants: ProjectedCovenantState | ReadonlyMap<string, CovenantRecord>;
  graph: ProjectedGraph;
  currentFloor: number;
  onstageEntityIds: Iterable<string>;
  speakerEntityId?: string;
  userName?: string;
  playerEntityIds?: ReadonlySet<string>;
  currentFloorDeliveries?: readonly StageDeliveryRecord[];
  epistemicHiddenIds?: ReadonlySet<string>;
  queryText: string;
  recentTexts: readonly string[];
  perspective: RecallPerspective;
  proactiveInitiation: boolean;
}

export function isPlayerEntity(entity: EntityNode, userName?: string): boolean {
  const user = normalizeForIndex(userName?.trim() ?? '');
  return [entity.id, entity.name, ...entity.aliases].some(value => {
    const key = normalizeForIndex(value.trim());
    return (user !== '' && key === user) || /^(?:(?:e|ent)[_:.-])?(?:user|player|玩家|我|\{\{user\}\})$/.test(key);
  });
}

/** Rewind private revisions until the latest change known by the whole audience. */
export function visibleCovenantSignal(record: CovenantRecord, viewers: readonly string[], canSeeEvent: (id: string) => boolean,
  offer?: CovenantRecord['pendingOffer']) {
  let signal = offer?.signalText || record.signal;
  let end = record.history.length;
  if (offer) {
    for (let index = end - 1; index >= 0; index--) {
      const entry = record.history[index];
      if (entry.floorId < offer.offeredAtFloor) break;
      if (entry.floorId > offer.offeredAtFloor) end = index;
      else if (entry.outcome === 'initiated') { end = index; break; }
    }
  }
  for (let index = end - 1; index >= 0; index--) {
    const entry = record.history[index];
    if (entry.outcome !== 'modified') continue;
    if (entry.evidenceEventId ? canSeeEvent(entry.evidenceEventId)
      : viewers.every(id => id === entry.actorId || id === entry.responderId)) break;
    if (!entry.signalBefore) return;
    signal = entry.signalBefore;
  }
  return signal;
}

function playerHandledOffer(query: string, expected: string): boolean {
  const negated = /(?:没(?:有)?|未|不|拒绝)(?:再|曾|去|肯|愿意?|打算|按(?:照)?约定|选择|要|故意|\s)*$/;
  const avoidance = /(?:转移|岔开)(?:了)?话题|换个话题|避而不谈|回避|顾左右而言他|故意(?:避开|无视)|不予回应|拒绝回应|别提了|说点别的|change the subject/gi;
  for (const match of query.matchAll(avoidance)) if (!negated.test(query.slice(0, match.index))) return true;
  const action = (value: string) => normalizeForIndex(value).replace(/[\p{P}\s]/gu, '')
    .replace(/轻轻地?/g, '轻').replace(/了/g, '')
    .replace(/[一二两三四五六七八九](?=下|次|声|遍|回)/g, digit => String('零一二三四五六七八九'.indexOf(digit === '两' ? '二' : digit)));
  const response = action(expected);
  if (!response) return false;
  const count = response.match(/\d+(?:下|次|声|遍|回)$/)?.[0];
  return query.split(/[，。！？；,!?;\n]/).some(clause => {
    const text = action(clause);
    let index = text.indexOf(response);
    // Both “敲杯沿两下” and “敲两下杯沿” must bind the count to this action.
    if (index < 0 && count && text.includes(count)) {
      const core = response.slice(0, -count.length);
      index = text.replace(count, '').indexOf(core);
      const position = text.indexOf(count);
      if (position <= index || position >= index + core.length) return false;
    }
    return index >= 0 && !negated.test(text.slice(0, index));
  });
}

function contextualScore(record: CovenantRecord, text: string, tokens: Set<string>): number {
  const cues = [record.triggerContext, ...record.sceneCues].map(cue => normalizeForIndex(cue).trim()).filter(Boolean);
  const phrases = cues.filter(cue => cue.length >= 2 && text.includes(cue));
  const terms = new Set(tokenize(cues.join(' ')).filter(term => term.length > 1));
  const hits = [...terms].filter(term => tokens.has(term)).length;
  const ratio = hits / Math.max(1, terms.size);
  if (!phrases.length && hits < 2 && ratio < 0.25) return 0;
  return Math.min(1, ratio * 0.6 + Math.min(0.4, phrases.length * 0.25));
}

export function matchForegroundCovenant(input: ForegroundCovenantInput): ActiveCovenantOpportunity | null {
  const { covenants, currentFloor, graph, perspective, queryText, speakerEntityId } = input;
  const records = 'covenants' in covenants ? covenants.covenants : covenants;
  const delivered = new Set([...('deliveries' in covenants ? covenants.deliveries : []), ...(input.currentFloorDeliveries ?? [])]
    .filter(item => item.floorId === currentFloor).map(item => item.injectedCovenantId));
  const viewers = perspective.mode === 'character' ? [...new Set(perspective.entityIds)] : undefined;
  if (viewers && !viewers.length) return null;
  const onstage = new Set(input.onstageEntityIds);
  const name = (id: string) => graph.entities.get(id)?.name || id;
  const players = new Set(input.playerEntityIds);
  for (const entity of graph.entities.values()) {
    if (entity.kind === 'character' && isPlayerEntity(entity, input.userName)) players.add(entity.id);
  }
  const canAct = (id: string) => graph.entities.get(id)?.kind === 'character' && onstage.has(id) && !players.has(id)
    && (!speakerEntityId || speakerEntityId === id);
  const hidden = viewers ? input.epistemicHiddenIds ?? new Set(filterByPerspective(graph, perspective, {
    events: [...graph.events.values()], asOfFloor: currentFloor,
  }).excludedItems.map(item => item.id)) : undefined;
  const canSeeEvent = (id: string) => (graph.events.get(id)?.floorId ?? Infinity) <= currentFloor && !hidden?.has(id);
  const sceneTags: string[] = [];
  for (const event of graph.events.values()) {
    if (!hidden?.has(event.id) && event.sceneTag && event.floorId <= currentFloor && event.floorId >= currentFloor - 2) sceneTags.push(event.sceneTag);
  }
  const text = normalizeForIndex([queryText, ...input.recentTexts, ...sceneTags].join(' '));
  const tokens = new Set(tokenize(text));
  let best: ActiveCovenantOpportunity | null = null;
  const consider = (covenantId: string, mode: ActiveCovenantOpportunity['mode'], actorId: string, score: number, directiveText: string) => {
    if (!best || score > best.score || (score === best.score && covenantId < best.covenantId)) {
      best = { covenantId, mode, actorId, score, directiveText };
    }
  };
  for (const record of records.values()) {
    const { id, title, meaning, expectedResponse, lifecycle, participants, pendingOffer: offer } = record;
    if (delivered.has(id) || record.vetoed || lifecycle === 'broken' || lifecycle === 'retired') continue;
    const knowledge = (entityId: string) => participants.find(person => person.entityId === entityId && person.acquiredAtFloor <= currentFloor)?.status;
    if (viewers && !viewers.every(viewer => {
      const status = knowledge(viewer);
      return status === 'originator' || status === 'learned';
    })) continue;
    if (viewers && record.sourceEventIds.some(id => !canSeeEvent(id))) continue;
    const signal = viewers ? visibleCovenantSignal(record, viewers, canSeeEvent, offer) : offer?.signalText || record.signal;
    if (!signal) continue;
    // A restricted audience can act on its own learning, never another character's hidden acquisition.
    const visibleActor = (actor: string) => !viewers || knowledge(actor) === 'originator' || viewers.every(viewer => viewer === actor);
    if (offer) {
      const age = currentFloor - offer.offeredAtFloor;
      if (age < 0 || age > offer.expiresAfterFloors || playerHandledOffer(queryText, expectedResponse)
        || !visibleActor(offer.offeredByEntityId)) continue;
      const offeredByName = name(offer.offeredByEntityId);
      for (const { entityId } of participants) {
        if (entityId === offer.offeredByEntityId || !canAct(entityId) || !visibleActor(entityId)) continue;
        const actorName = name(entityId), status = knowledge(entityId);
        if (status === 'learned') {
          consider(id, 'intercept', entityId, 4 + 0.5 / (age + 1),
            `默契截胡契机【${title}】：${offeredByName}发出「${signal}」后尚未获预期回应；在场且已习得该约定的${actorName}看懂了暗号，可顺势接过暗号「${expectedResponse}」解围（注意：原缔结者可能尚不知情此人已学会该默契）。`);
        } else if (status === 'originator') {
          consider(id, 'respond', entityId, 3 + 0.5 / (age + 1),
            `待回应默契【${title}】：${offeredByName}已在前文发出「${signal}」（含义：${meaning}）；知情角色${actorName}可按约定做出「${expectedResponse}」或符合当下心境的自然回应。`);
        }
      }
      continue;
    }
    const elapsed = currentFloor - (record.lastTriggeredFloor ?? -999);
    const last = [...record.history].reverse().find(entry => ['intercepted', 'missed', 'answered', 'refused'].includes(entry.outcome));
    if (last && (last.outcome === 'intercepted' || last.outcome === 'missed') && elapsed > 0 && currentFloor >= last.floorId && currentFloor - last.floorId <= 3) {
      const actor = participants.find(person => knowledge(person.entityId) === 'originator' && canAct(person.entityId));
      if (actor) {
        const actorName = name(actor.entityId), score = 2 + 0.5 / (1 + currentFloor - last.floorId);
        if (last.outcome === 'missed') {
          consider(id, 'aftermath_missed', actor.entityId, score,
            `默契余波【${title}】：前文发出的「${signal}」未获回应而被错过；${actorName}不必强行说破，但可在神态、疏离感或自我防备中体现这次落空的余温。`);
        } else {
          const responder = last.responderId ?? last.actorId;
          if (responder && (!viewers || viewers.every(viewer => viewer === responder || (last.evidenceEventId &&
            [...graph.edges.values()].some(edge => edge.kind === 'KNOWS' && edge.fromId === viewer && edge.toId === last.evidenceEventId
              && edge.invalidAtFloor === undefined && edge.validFromFloor <= currentFloor))))) {
            const responderName = name(responder);
            consider(id, 'aftermath_intercepted', actor.entityId, score,
              `默契余波【${title}】：前文「${signal}」由非原约定方${responderName}接手；${actorName}已察觉专属默契可能外泄，可在言行间自然流露试探、疑虑或克制追问。`);
          }
        }
      }
    }
    if (!input.proactiveInitiation || !record.allowProactiveInitiation || !['dormant', 'armed', 'answered'].includes(lifecycle)
      || elapsed < record.cooldownFloors) continue;
    const actor = record.initiatorIds.find(entityId => canAct(entityId) && visibleActor(entityId)
      && ['originator', 'learned'].includes(knowledge(entityId) ?? ''));
    if (!actor) continue;
    const recipients = [...onstage].filter(other => other !== actor && graph.entities.get(other)?.kind === 'character'
      && visibleActor(other) && ['originator', 'learned'].includes(knowledge(other) ?? ''));
    const playerPresent = !players.size || recipients.some(id => players.has(id));
    if (!playerPresent && !recipients.length) continue;
    const score = contextualScore(record, text, tokens);
    if (!score) continue;
    const actorName = name(actor);
    const ending = playerPresent ? '随后停下来把回应权留给玩家，切勿强行替玩家接戏。' : '等待在场知情者回应，勿向旁人解释暗号。';
    consider(id, 'initiate', actor, 1 + score,
      `默契契机【${title}】：若当下场景令${actorName}感到适合动用你们的旧约定，可自然做出「${signal}」（含义：${meaning}），${ending}`);
  }
  return best;
}
