import type { ChapterSummaryNode, EntityNode, EventNode, EvidenceSpan, FloorClockInfo, GraphEdge, ProjectedGraph, ProjectedTimeline } from '../types/graph';
import type { RecallExcludedItem, RecallPerspective, WireEncodeInput } from '../types/recall';
import { buildEventRedaction, collectDeletedEventFloors, getProjectionSource, isFloorDeltaValid, normalizeEventAtom, resolveSourceEvent } from './ledger';

export type KnowledgeStatus = 'KNOWN' | 'BELIEVED' | 'MISBELIEVED' | 'UNAWARE' | 'UNKNOWN' | 'CONFLICTED';
export interface ActorKnowledge {
  status: KnowledgeStatus;
  evidenceEdgeIds: string[];
  evidenceEventIds: string[];
  acquiredAtFloor?: number;
  rationale: string;
}
const cognitiveKinds = new Set(['KNOWS', 'UNAWARE_OF', 'MISBELIEVES']);
export const normalizeSecretText = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ')
  .toLowerCase().toUpperCase().toLowerCase().replace(/ς/g, 'σ');

export function containsSecretText(terms: ReadonlySet<string>, text: string): boolean {
  const normalized = normalizeSecretText(text);
  for (const term of terms) if (normalized.includes(term)) return true;
  return false;
}
const currentFloor = (graph: ProjectedGraph) => Math.max(0, ...graph.activeFloorSwipes.map(path => path.floorId),
  ...[...graph.events.values()].map(event => event.floorId), ...[...graph.edges.values()].map(edge => edge.sourceFloor));
const active = (edge: GraphEdge, floor = Infinity) => edge.sourceFloor <= floor && edge.validFromFloor <= floor
  && (edge.invalidAtFloor === undefined || floor < edge.invalidAtFloor);

// Participation cannot restore forgotten knowledge or override ignorance at the time of the event.
function suppressesDirectFact(history: GraphEdge[], floor: number, event: EventNode | undefined): boolean {
  return history.some(edge => edge.sourceFloor <= floor && edge.validFromFloor <= floor && (
    (edge.kind === 'KNOWS' && edge.invalidAtFloor !== undefined && edge.invalidAtFloor <= floor)
    || (edge.kind === 'UNAWARE_OF' && edge.validFromFloor <= (event?.floorId ?? Infinity))
  ));
}

export function assessActorKnowledge(graph: ProjectedGraph, actorId: string, targetId: string, options: { asOfFloor?: number } = {}): ActorKnowledge {
  const floor = options.asOfFloor ?? currentFloor(graph);
  const history = [...graph.edges.values()].filter(edge => edge.fromId === actorId && edge.toId === targetId && cognitiveKinds.has(edge.kind));
  const secret = [...graph.edges.values()].some(edge => edge.kind === 'CONCEALS' && edge.toId === targetId && active(edge, floor));
  return actorKnowledge(graph, actorId, targetId, floor, history, secret);
}

function actorKnowledge(graph: ProjectedGraph, actorId: string, targetId: string, floor: number, history: GraphEdge[], secret: boolean): ActorKnowledge {
  if ((graph.events.get(targetId)?.floorId ?? graph.entities.get(targetId)?.firstFloor ?? 0) > floor) {
    return { status: 'UNKNOWN', evidenceEdgeIds: [], evidenceEventIds: [], rationale: '目标尚未出现在该叙事切面' };
  }
  const evidence = history.filter(edge => active(edge, floor));
  const kinds = new Set(evidence.map(edge => edge.kind));
  const event = graph.events.get(targetId);
  const eligibleEvent = event && event.floorId <= floor ? event : undefined;
  const suppressedDirectFact = suppressesDirectFact(history, floor, eligibleEvent);
  const directFact = eligibleEvent?.modality === 'FACT' && eligibleEvent.actorIds.includes(actorId) && !secret && !suppressedDirectFact;
  let status: KnowledgeStatus = 'UNKNOWN';
  // Explicit negative or mistaken evidence suppresses implicit participation.
  if (kinds.size > 1) status = 'CONFLICTED';
  else if (kinds.has('UNAWARE_OF')) status = 'UNAWARE';
  else if (kinds.has('MISBELIEVES')) status = 'MISBELIEVED';
  else if (kinds.has('KNOWS') || directFact) status = 'KNOWN';
  else if (eligibleEvent?.modality === 'BELIEF' && eligibleEvent.actorIds.includes(actorId)) status = 'BELIEVED';
  const acquired = evidence.filter(edge => edge.kind === 'KNOWS').map(edge => edge.validFromFloor);
  if (!acquired.length && directFact && status === 'KNOWN') acquired.push(eligibleEvent!.floorId);
  const explanations: Record<KnowledgeStatus, string> = {
    KNOWN: '有效 KNOWS 证据或非秘密 FACT 的直接执行者',
    BELIEVED: '角色自身的 BELIEF 记录，不等同客观事实',
    MISBELIEVED: '存在有效 MISBELIEVES 证据',
    UNAWARE: '存在有效 UNAWARE_OF 证据',
    UNKNOWN: '缺少角色自身的有效认知证据；共现与他人隐瞒不证明知情或不知',
    CONFLICTED: '存在相互冲突的有效认知证据',
  };
  return { status, evidenceEdgeIds: evidence.map(edge => edge.id).sort(),
    evidenceEventIds: eligibleEvent && (evidence.length || status === 'KNOWN' || status === 'BELIEVED') ? [eligibleEvent.id] : [],
    ...(acquired.length ? { acquiredAtFloor: Math.min(...acquired) } : {}), rationale: explanations[status] };
}

export interface PerspectiveInput {
  events?: EventNode[];
  bridgeEvents?: EventNode[];
  recalledEvents?: EventNode[];
  edges?: GraphEdge[];
  spans?: EvidenceSpan[];
  verbatimQuotes?: WireEncodeInput['verbatimQuotes'];
  chapters?: ChapterSummaryNode[];
  entities?: EntityNode[];
  protectedEvents?: Set<string>;
  protectedEdges?: GraphEdge[];
  asOfFloor?: number;
  timeline?: ProjectedTimeline;
}

/**
 * Every listed actor must be authorized: a multi-actor restricted view represents
 * shared knowledge, never the union of individually private facts.
 */
export function filterByPerspective(graph: ProjectedGraph, perspective: RecallPerspective = { mode: 'omniscient' }, input: PerspectiveInput) {
  const floor = input.asOfFloor ?? currentFloor(graph);
  const actors = [...new Set(perspective.entityIds ?? [])];
  const epistemicHighlights: NonNullable<WireEncodeInput['epistemicHighlights']> = [];
  const targets = new Set<string>(), cognitiveByPair = new Map<string, Map<string, GraphEdge[]>>(), concealersByTarget = new Map<string, Set<string>>();
  for (const edge of graph.edges.values()) {
    if (edge.sourceFloor > floor || edge.validFromFloor > floor) continue;
    if (cognitiveKinds.has(edge.kind)) {
      const byTarget = cognitiveByPair.get(edge.fromId) ?? new Map<string, GraphEdge[]>();
      const history = byTarget.get(edge.toId) ?? [];
      history.push(edge); byTarget.set(edge.toId, history); cognitiveByPair.set(edge.fromId, byTarget);
      if (active(edge, floor)) targets.add(edge.toId);
    } else if (edge.kind === 'CONCEALS' && active(edge, floor)) {
      const concealers = concealersByTarget.get(edge.toId) ?? new Set<string>();
      concealers.add(edge.fromId); concealersByTarget.set(edge.toId, concealers); targets.add(edge.toId);
    }
  }
  const knowledgeByPair = new Map<string, Map<string, ActorKnowledge>>();
  const knowledgeOf = (actor: string, target: string): ActorKnowledge => {
    const byTarget = knowledgeByPair.get(actor) ?? new Map<string, ActorKnowledge>();
    let knowledge = byTarget.get(target);
    if (!knowledge) {
      knowledge = actorKnowledge(graph, actor, target, floor, cognitiveByPair.get(actor)?.get(target) ?? [], !!concealersByTarget.get(target)?.size);
      byTarget.set(target, knowledge); knowledgeByPair.set(actor, byTarget);
    }
    return knowledge;
  };
  const audience = actors.length || perspective.mode === 'character' ? actors
    : [...graph.entities.values()].filter(entity => entity.kind === 'character').map(entity => entity.id);
  for (const targetId of targets) {
    for (const actorId of audience) {
      const knowledge = knowledgeOf(actorId, targetId);
      if (knowledge.status !== 'UNKNOWN') epistemicHighlights.push({ actorId, targetId, status: knowledge.status });
    }
  }
  const excludedItems: RecallExcludedItem[] = [];
  if (perspective.mode === 'omniscient') return { ...input, excludedItems, epistemicHighlights,
    secretTerms: new Set<string>(), secretFloors: new Set<number>() };
  const hidden = new Map<string, string>();
  if (!actors.length) for (const id of graph.entities.keys()) hidden.set(id, 'character perspective has no audience');
  const denied = (targetId: string, event?: EventNode): string | undefined => {
    if (!actors.length) return 'character perspective has no audience';
    for (const actor of actors) {
      const knowledge = knowledgeOf(actor, targetId);
      // A character may recall their own erroneous belief as BELIEF, never as FACT.
      const ownBelief = event?.modality === 'BELIEF' && event.actorIds.includes(actor);
      if (!ownBelief && ['UNAWARE', 'MISBELIEVED', 'CONFLICTED'].includes(knowledge.status)) return `${actor}: ${knowledge.status}`;
      const concealers = concealersByTarget.get(targetId);
      const concealed = !!concealers && (concealers.size > 1 || !concealers.has(actor));
      const history = cognitiveByPair.get(actor)?.get(targetId) ?? [];
      const explicitKnows = history.some(edge => edge.kind === 'KNOWS' && active(edge, floor));
      const executor = event?.actorIds.includes(actor) && !(event.modality === 'FACT' && suppressesDirectFact(history, floor, event));
      if (concealed && !explicitKnows && !executor) return `${actor}: concealed source without KNOWS`;
      if (event && knowledge.status === 'UNKNOWN' && !executor) return `${actor}: UNKNOWN without personal evidence`;
    }
    return;
  };
  for (const event of graph.events.values()) {
    const reason = denied(event.id, event);
    if (reason) hidden.set(event.id, reason);
  }
  for (const target of targets) {
    const reason = denied(target, graph.events.get(target));
    if (reason) hidden.set(target, reason);
  }
  // A fact about a protected secret entity is itself protected.
  for (const event of graph.events.values()) if ([...event.actorIds, ...event.targetIds].some(id => hidden.has(id))) hidden.set(event.id, 'references inaccessible secret');
  const secretEvents = [...graph.events.values()].filter(event => hidden.has(event.id));
  const secretFloors = new Set(secretEvents.map(event => event.floorId));
  const eventOtherText = (event: EventNode) => [
    event.causalNotes ?? '',
    event.sceneTag ?? '',
    ...event.verbatimQuotes,
    event.openLoop?.description ?? '',
    event.openLoop?.triggerCondition ?? '',
    ...(event.mvuDiffNotes ?? []),
    event.mvuDiscrepancy ?? '',
  ].join(' ');
  const secretTexts = new Set<string>();
  const triggerSecrets: Array<{ text: string; floorId: number }> = [];
  const addSecretTexts = (texts: string[]) => {
    for (const text of texts) if (text.trim()) secretTexts.add(normalizeSecretText(text));
  };
  const addSecrets = (event: EventNode) => {
    addSecretTexts([event.atom, event.causalNotes ?? '', event.sceneTag ?? '', ...event.verbatimQuotes,
      event.openLoop?.description ?? '', ...(event.mvuDiffNotes ?? []), event.mvuDiscrepancy ?? '']);
    if (event.openLoop?.triggerCondition.trim()) triggerSecrets.push({ text: normalizeSecretText(event.openLoop.triggerCondition), floorId: event.floorId });
  };
  secretEvents.forEach(addSecrets);
  const source = getProjectionSource(graph);
  const activePaths = new Map(graph.activeFloorSwipes.filter(path => path.floorId <= floor).map(path => [path.floorId, path.swipeId]));
  const latest = new Map<number, NonNullable<typeof source>['deltas'][number]>();
  if (source) {
    for (const delta of source.deltas) {
      if (delta.chatId !== source.chatId || activePaths.get(delta.floorId) !== delta.swipeId) continue;
      if (!latest.has(delta.floorId) || latest.get(delta.floorId)!.extractedAt <= delta.extractedAt) latest.set(delta.floorId, delta);
    }
  }
  const activeSwipeDeltas = [...latest.values()].filter(delta => delta.proseHash !== '').sort((a, b) => a.floorId - b.floorId);
  const effectiveProseHashes = source?.options.currentProseHashes ?? graph.floorProseHashes;
  const deletedFloors = new Set([...collectDeletedEventFloors(graph, [...latest.values()], effectiveProseHashes)].filter(floorId => floorId <= floor));
  for (const floorId of deletedFloors) secretFloors.add(floorId);
  const deletedAtomSecrets: Array<{ text: string; rawAtom: string; floorId: number; actorIds?: string[]; targetIds?: string[] }> = [];
  const addDeletedAtomSecret = (atom: string | undefined, floorId: number, actorIds?: string[], targetIds?: string[]) => {
    if (atom?.trim()) deletedAtomSecrets.push({ text: normalizeSecretText(atom), rawAtom: atom, floorId, actorIds, targetIds });
  };
  const addDeletedSecrets = (event: EventNode) => {
    const redaction = buildEventRedaction(event);
    addSecretTexts(redaction.secretTexts!);
    addDeletedAtomSecret(redaction.atom, event.floorId, redaction.actorIds, redaction.targetIds);
    if (redaction.triggerCondition?.trim()) triggerSecrets.push({ text: normalizeSecretText(redaction.triggerCondition), floorId: event.floorId });
  };
  const addPropagatedSecrets = (event: EventNode) => {
    const redaction = buildEventRedaction(event);
    const isAlreadyDeletedAtom = (text: string) => {
      const normalizedAtom = normalizeEventAtom(text);
      return !!normalizedAtom && deletedAtomSecrets.some(secret => normalizeEventAtom(secret.rawAtom) === normalizedAtom);
    };
    addSecretTexts(redaction.secretTexts!.filter(text => !isAlreadyDeletedAtom(text)));
    for (const text of [redaction.atom, redaction.triggerCondition]) {
      if (text?.trim() && !isAlreadyDeletedAtom(text)) triggerSecrets.push({ text: normalizeSecretText(text), floorId: event.floorId });
    }
  };
  const deletedIds = new Set(graph.manualOverrides.deletedEventIds);
  if (deletedIds.size) {
    const eligibleDeltas = [...latest.values()];
    for (const id of deletedIds) {
      const resolved = resolveSourceEvent(id, eligibleDeltas, graph.manualOverrides, activePaths);
      if (resolved && resolved.event.floorId <= floor && activePaths.get(resolved.event.floorId) === resolved.event.swipeId) {
        addDeletedSecrets(resolved.event);
      }
    }
  }
  for (const redaction of graph.manualOverrides.deletedEventRedactions ?? []) {
    const redactionFloors = redaction.floorId !== undefined
      ? redaction.floorId <= floor && activePaths.has(redaction.floorId)
        && (redaction.swipeId === undefined || activePaths.get(redaction.floorId) === redaction.swipeId) ? [redaction.floorId] : []
      : redaction.proseHash !== undefined
        ? redaction.proseHash === ''
          ? []
          : effectiveProseHashes !== undefined || latest.size > 0
            ? [...activePaths.keys()].filter(floorId => (effectiveProseHashes?.get(floorId) ?? latest.get(floorId)?.proseHash) === redaction.proseHash)
            : [...deletedFloors]
        : [...deletedFloors];
    if (!redactionFloors.length) continue;
    addSecretTexts(redaction.secretTexts ?? []);
    for (const redactionFloor of redactionFloors) {
      addDeletedAtomSecret(redaction.atom, redactionFloor, redaction.actorIds, redaction.targetIds);
      if (redaction.triggerCondition?.trim()) triggerSecrets.push({ text: normalizeSecretText(redaction.triggerCondition), floorId: redactionFloor });
    }
  }
  const verifiedActiveDeltas = activeSwipeDeltas.filter(isFloorDeltaValid);
  for (const entity of graph.entities.values()) {
    if (hidden.has(entity.id)) addSecretTexts([entity.name, ...entity.aliases]);
  }
  if (source) for (const delta of activeSwipeDeltas) {
    for (const entity of delta.upsertEntities) {
      let id = entity.id;
      const visited = new Set<string>();
      while (source.manualOverrides.mergedEntities[id] && !visited.has(id)) { visited.add(id); id = source.manualOverrides.mergedEntities[id]; }
      if (hidden.has(entity.id) || hidden.has(id)) addSecretTexts([entity.name, ...entity.aliases]);
    }
  }
  const sourceTimeline = input.timeline ?? graph.timeline;
  const addClockSecrets = (floorId: number) => {
    // Candidate preparation may already have redacted the supplied timeline;
    // authoritative clocks must still guard subsequent filtering passes.
    for (const timeline of new Set([sourceTimeline, graph.timeline])) {
      const clocks = [timeline?.floorClocks.get(floorId), ...(timeline?.milestones.filter(clock => clock.floorId === floorId) ?? [])];
      for (const clock of clocks) for (const text of [clock?.anchor, clock?.mark?.anchor, clock?.mark?.jump]) {
        if (text?.trim()) secretTexts.add(normalizeSecretText(text));
      }
    }
  };
  secretFloors.forEach(addClockSecrets);
  const mergedEntities = source?.manualOverrides.mergedEntities ?? graph.manualOverrides.mergedEntities;
  const resolveMerged = (id: string): string => {
    const visited: string[] = [];
    while (mergedEntities[id] && !visited.includes(id)) { visited.push(id); id = mergedEntities[id]; }
    return visited.includes(id) ? [...visited.slice(visited.indexOf(id))].sort()[0] : id;
  };
  const deletedEntities = new Set(graph.manualOverrides.deletedEntityIds.flatMap(id => [id, resolveMerged(id)]));
  for (const sourceId of Object.keys(mergedEntities)) {
    if (deletedEntities.has(resolveMerged(sourceId))) deletedEntities.add(sourceId);
  }
  const entitySet = (ids: string[]) => JSON.stringify([...new Set(ids.map(resolveMerged).filter(id => !deletedEntities.has(id)))].sort());
  const containsSecret = (text: string, atomFloor?: number) => {
    const normalized = normalizeSecretText(text);
    for (const secret of secretTexts) if (normalized.includes(secret)) return true;
    if (triggerSecrets.some(secret => (atomFloor === undefined || atomFloor >= secret.floorId) && normalized.includes(secret.text))) return true;
    return deletedAtomSecrets.some(secret => (atomFloor === undefined || atomFloor >= secret.floorId) && normalized.includes(secret.text));
  };
  const atomContainsSecret = (event: EventNode) => {
    const normalized = normalizeSecretText(event.atom);
    for (const secret of secretTexts) if (normalized.includes(secret)) return true;
    if (triggerSecrets.some(secret => event.floorId >= secret.floorId && normalized.includes(secret.text))) return true;
    const isAudienceExecutor = actors.length > 0 && actors.every(actor => event.actorIds.includes(actor));
    let eventActors: string | undefined;
    let normalizedEventAtom: string | undefined;
    return deletedAtomSecrets.some(secret => {
      if (event.floorId < secret.floorId || !normalized.includes(secret.text)) return false;
      if (isAudienceExecutor && secret.actorIds?.length) {
        eventActors ??= entitySet(event.actorIds);
        normalizedEventAtom ??= normalizeEventAtom(event.atom);
        if (entitySet(secret.actorIds) !== eventActors && normalizedEventAtom === normalizeEventAtom(secret.rawAtom)) return false;
      }
      return true;
    });
  };
  const eventContainsSecret = (event: EventNode) => atomContainsSecret(event) || containsSecret(eventOtherText(event));
  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const event of graph.events.values()) {
      if (hidden.has(event.id)) continue;
      const secretReference = [...event.actorIds, ...event.targetIds].some(id => hidden.has(id));
      if (secretReference || eventContainsSecret(event)) {
        hidden.set(event.id, secretReference ? 'references inaccessible secret' : 'event repeats inaccessible secret');
        secretFloors.add(event.floorId);
        addClockSecrets(event.floorId);
        secretEvents.push(event);
        addPropagatedSecrets(event);
        propagated = true;
      }
    }
  }
  const exclude = (id: string, nodeType: RecallExcludedItem['nodeType'], reason: string) => {
    if (!excludedItems.some(item => item.id === id && item.nodeType === nodeType)) excludedItems.push({ id, nodeType, reason });
    return false;
  };
  const eventAllowed = (event: EventNode) => {
    if (!actors.length) return exclude(event.id, 'event', 'character perspective has no audience');
    if (hidden.has(event.id)) return exclude(event.id, 'event', hidden.get(event.id)!);
    if (eventContainsSecret(event)) return exclude(event.id, 'event', 'event repeats inaccessible secret');
    return true;
  };
  const edgeAllowed = (edge: GraphEdge) => {
    if (!actors.length) return exclude(edge.id, 'edge', 'character perspective has no audience');
    if ((cognitiveKinds.has(edge.kind) || edge.kind === 'CONCEALS') && !actors.includes(edge.fromId)
      && !actors.every(id => knowledgeOf(id, edge.id).status === 'KNOWN')) {
      return exclude(edge.id, 'edge', 'third-party knowledge without personal evidence');
    }
    const reason = hidden.get(edge.fromId) ?? hidden.get(edge.toId)
      ?? (secretFloors.has(edge.sourceFloor) ? 'edge sourced from inaccessible secret floor' : undefined)
      ?? (containsSecret(`${edge.label} ${edge.detail ?? ''}`) ? 'edge repeats inaccessible secret' : undefined);
    return !reason || exclude(edge.id, 'edge', reason);
  };
  const spanAllowed = (span: EvidenceSpan) => {
    const reason = secretFloors.has(span.floorId) || !span.eventIds.length || !span.eventIds.every(id => graph.events.has(id) && !hidden.has(id))
      || span.entityIds.some(id => hidden.has(id)) || containsSecret(span.text) || !!span.speaker && containsSecret(span.speaker);
    return !reason || exclude(span.id, 'span', 'span covers inaccessible secret');
  };
  const chapterAllowed = (chapter: ChapterSummaryNode) => {
    const reason = !actors.length || chapter.milestoneEventIds.some(id => hidden.has(id)) || chapter.keyEntityIds.some(id => hidden.has(id))
      || secretEvents.some(event => event.floorId >= chapter.floorStart && event.floorId <= chapter.floorEnd)
      || containsSecret(`${chapter.title} ${chapter.storyTimeSpan ?? ''} ${chapter.summary} ${chapter.netStateChanges.join(' ')}`);
    return !reason || exclude(chapter.id, 'chapter', 'chapter covers inaccessible secret');
  };
  const redactClock = (clock: FloorClockInfo): FloorClockInfo => {
    const secretFloor = secretFloors.has(clock.floorId);
    const sensitive = secretFloor || containsSecret(`${clock.anchor ?? ''} ${clock.mark?.anchor ?? ''} ${clock.mark?.jump ?? ''} ${clock.spanLabel ?? ''}`);
    if (!sensitive) return clock;
    return { ...clock, anchor: undefined,
      spanLabel: secretFloor || containsSecret(clock.spanLabel ?? '') ? undefined : clock.spanLabel,
      ...(clock.mark ? { mark: { ...clock.mark, anchor: undefined,
        jump: secretFloor || containsSecret(clock.mark.jump ?? '') ? undefined : clock.mark.jump } } : {}),
    };
  };
  let timeline = actors.length ? sourceTimeline : undefined;
  if (timeline) {
    const floorClocks = new Map([...timeline.floorClocks].map(([id, clock]) => [id, redactClock(clock)]));
    const milestones = timeline.milestones.map(redactClock);
    const latestAnchor = [...milestones].reverse().find(clock => clock.anchor);
    timeline = { ...timeline, floorClocks, milestones,
      currentAnchor: latestAnchor ? `${latestAnchor.phase > 1 ? `P${latestAnchor.phase}·` : ''}D${latestAnchor.day}=${latestAnchor.anchor}` : undefined,
      currentAnchorLabel: latestAnchor?.anchor,
    };
  }
  const safeNames = new Map<string, string>();
  if (source && input.entities?.some(entity => containsSecret(entity.name) || secretFloors.has(entity.lastFloor))) {
    for (const delta of verifiedActiveDeltas) {
      if (secretFloors.has(delta.floorId)) continue;
      for (const entity of delta.upsertEntities) {
        if (!entity.name.trim() || containsSecret(entity.name)) continue;
        let id = entity.id;
        const visited = new Set<string>();
        while (source.manualOverrides.mergedEntities[id] && !visited.has(id)) { visited.add(id); id = source.manualOverrides.mergedEntities[id]; }
        safeNames.set(id, entity.name);
      }
    }
  }
  const redactEvent = (event: EventNode): EventNode => ({ ...event,
    ...(event.openLoop?.resolvedAtFloor !== undefined && secretFloors.has(event.openLoop.resolvedAtFloor)
      ? { openLoop: { ...event.openLoop, status: 'open', resolvedAtFloor: undefined } } : {}),
    verbatimQuotes: secretFloors.has(event.floorId) ? [] : event.verbatimQuotes.filter(quote => !containsSecret(quote)),
  });
  const redactEdge = (edge: GraphEdge): GraphEdge => edge.kind === 'STATE' && edge.invalidAtFloor !== undefined
    && secretFloors.has(edge.invalidAtFloor) ? { ...edge, invalidAtFloor: undefined } : edge;
  const secretTerms = new Set([...secretTexts, ...triggerSecrets.map(item => item.text), ...deletedAtomSecrets.map(item => item.text)]);
  const entities = input.entities?.filter(entity => actors.length && !hidden.has(entity.id)).map(entity => {
    const name = containsSecret(entity.name) || secretFloors.has(entity.lastFloor) ? safeNames.get(entity.id) ?? entity.id : entity.name;
    if (name !== entity.name && entity.name.trim()) secretTerms.add(normalizeSecretText(entity.name));
    return { ...entity, name, summary: '', aliases: [] };
  });
  return { ...input, timeline, secretTerms, secretFloors,
    events: input.events?.filter(eventAllowed).map(redactEvent),
    bridgeEvents: input.bridgeEvents?.filter(eventAllowed).map(redactEvent),
    recalledEvents: input.recalledEvents?.filter(eventAllowed).map(redactEvent),
    edges: input.edges?.filter(edgeAllowed).map(redactEdge),
    spans: input.spans?.filter(spanAllowed),
    chapters: input.chapters?.filter(chapterAllowed),
    verbatimQuotes: input.verbatimQuotes?.filter((quote, index) => (actors.length && !secretFloors.has(quote.floorId)
      && !containsSecret(quote.text) && (!quote.speaker || !containsSecret(quote.speaker)))
      || exclude(`quote:${quote.floorId}:${index}`, 'span', 'quote covers inaccessible secret')),
    // Free-form entity summaries may themselves repeat secrets with no source link.
    entities,
    protectedEvents: input.protectedEvents ? new Set([...input.protectedEvents].filter(id => (actors.length && !hidden.has(id))
      || exclude(id, 'event', hidden.get(id) ?? 'character perspective has no audience'))) : undefined,
    protectedEdges: input.protectedEdges?.filter(edgeAllowed).map(redactEdge),
    excludedItems,
    epistemicHighlights: epistemicHighlights.filter(item => !hidden.has(item.targetId)),
  };
}
