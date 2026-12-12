import { version } from '../../manifest.json';
import { compileCognitiveStage, resolvePerspectiveView } from '../core/cognitiveStage';
import { isPlayerEntity, visibleCovenantSignal } from '../core/covenantEngine';
import { DevLogger, redactText } from '../core/devLogger';
import { assessActorKnowledge, containsSecretText, filterByPerspective, normalizeSecretText } from '../core/epistemic';
import { recall } from '../core/recall';
import { encodeSimulationInjection } from '../core/simulationInjector';
import { buildStateSlotIndex, describeEventTemporalMeta, sliceProjectedGraphAsOfFloor, type StateSlot } from '../core/temporal';
import { formatFloorRangeTimeSpan } from '../core/timeline';
import { normalizeForIndex } from '../core/tokenizer';
import { estimateTokens } from '../core/wireEncoder';
import { ChronoWeaveApiError, type ApiGraph, type ApiPlayerItem, type ApiSnapshot, type ApiTurnOptions,
  type ApiValue, type ApiViewOptions, type ChronoWeaveAPI, type ChronoWeaveEvent, type ChronoWeaveEventName } from '../types/openApi';
import type { ProjectedGraph } from '../types/graph';
import type { RecallPerspective, TruncationPlan } from '../types/recall';
import type { MemoGraphRuntimeState } from '../types/runtime';
import { isCovenantStageEnabledForChat } from '../types/settings';
import { collectSimulationEntityIds, isSimulationEnabledForChat, type CausalBeat } from '../types/simulation';
import type { MemoGraphRuntimeController } from './controller';

const eventNames: ChronoWeaveEventName[] = ['ready', 'disposed', 'chat_changed', 'graph_updated', 'covenants_updated',
  'simulation_updated', 'recall_completed', 'stage_compiled', 'extraction_status'];
const privateKey = /^(?:embedding|api[-_]?key|authorization|x-api-key|x-goog-api-key|settings|devLogs|controller|storage)$/i;

// Copy only at the boundary. Projection replay and epistemic checks need the original WeakMap keys.
function snapshot<T>(value: T): ApiValue<T> {
  function copy(item: unknown): unknown {
    if (typeof item === 'string') return redactText(item);
    if (typeof item === 'number' && !Number.isFinite(item)) return null;
    if (!item || typeof item !== 'object') return item;
    if (item instanceof Map || item instanceof Set) return Object.freeze(Array.from(item.values(), copy));
    if (Array.isArray(item)) return Object.freeze(item.map(copy));
    return Object.freeze(Object.fromEntries(Object.entries(item)
      .filter(([key, child]) => child !== undefined && typeof child !== 'function' && !privateKey.test(key))
      .map(([key, child]) => [key, copy(child)])));
  }
  return copy(value) as ApiValue<T>;
}

function invalid(): never { throw new ChronoWeaveApiError('INVALID_ARGUMENT', '参数无效'); }
function required<T>(value: T | null | undefined): T {
  if (value == null) throw new ChronoWeaveApiError('NOT_FOUND', '找不到可见记录');
  return value;
}
function string(value: string, allowEmpty = false) {
  if (typeof value !== 'string' || !allowEmpty && !value.trim()) invalid();
  return value;
}
function floor(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function slot(value?: StateSlot['slotPredicate']) {
  if (value !== undefined && !['holder', 'location', 'life', 'faction', 'health'].includes(value)) invalid();
  return value;
}
function validate(options: ApiViewOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) invalid();
  if (options.asOfFloor !== undefined) floor(options.asOfFloor);
  const p = options.perspective;
  if (p === undefined) return;
  if (!p || !['character', 'omniscient'].includes(p.mode)) invalid();
  if (p.entityIds !== undefined && (!Array.isArray(p.entityIds) || !p.entityIds.every(id => typeof id === 'string' && id.trim()))) invalid();
  if (p.mode === 'character' && !p.entityIds?.length) invalid();
}
function asOf(graph: ProjectedGraph, id?: number) {
  return id === undefined ? graph : sliceProjectedGraphAsOfFloor(graph, floor(id), { preserveDeletions: true });
}
function planThrough(plan: TruncationPlan, end?: number): TruncationPlan {
  if (end === undefined) return plan;
  const through = (ids: number[]) => ids.filter(id => id <= end);
  return { totalFloors: Math.min(end + 1, plan.totalFloors), alwaysKeptFloor0: plan.alwaysKeptFloor0,
    sentFloorIds: through(plan.sentFloorIds), truncatedFloorIds: through(plan.truncatedFloorIds),
    hiddenFloorIds: through(plan.hiddenFloorIds), bridgeFloorIds: through(plan.bridgeFloorIds),
    farTruncatedFloorIds: through(plan.farTruncatedFloorIds) };
}

function graphView(source: ProjectedGraph, state: MemoGraphRuntimeState, options: ApiViewOptions = {}) {
  validate(options);
  const { perspective = { mode: 'omniscient' }, asOfFloor } = options;
  const graph = asOf(source, asOfFloor);
  const view = resolvePerspectiveView(source, perspective, asOfFloor, graph);
  const restricted = perspective.mode === 'character';
  const chapters = state.chapters.filter(item => item.chatId === graph.chatId && item.status === 'ok'
    && (asOfFloor === undefined || item.floorEnd <= asOfFloor));
  const extra = restricted ? filterByPerspective(graph, perspective, {
    asOfFloor, spans: [...graph.spans.values()], chapters,
  }) : undefined;
  // Retrieval hints are derived from unfiltered prose and have no independent visibility evidence.
  const events = restricted ? new Map([...view.events].map(([id, { retrievalCues: _, ...event }]) => [id, event])) : view.events;
  const data: ApiGraph = { activeFloorSwipes: graph.activeFloorSwipes, entities: view.sanitizedEntities,
    events, edges: view.edges, timeline: view.timeline, chapters: extra?.chapters ?? chapters,
    spans: extra ? new Map(extra.spans!.map(span => [span.id, span])) : graph.spans };
  return { graph, data, view, restricted, perspective };
}

// Refresh rebuilds the projection maps even when their contents did not change.
function changed(before: unknown, after: unknown) {
  if (before === after) return false;
  const serialize = (value: unknown) => JSON.stringify(value, (key, item) =>
    item instanceof Map || item instanceof Set ? [...item] : key === 'embedding' ? undefined : item);
  return serialize(before) !== serialize(after);
}
function updates(prev: MemoGraphRuntimeState, next: MemoGraphRuntimeState) {
  const names: ChronoWeaveEventName[] = [];
  if (prev.chatId !== next.chatId) names.push('chat_changed');
  if (changed(prev.projectedGraph, next.projectedGraph) || changed(prev.chapters, next.chapters)) names.push('graph_updated');
  const a = prev.projectedCovenants, b = next.projectedCovenants;
  if (changed(a?.covenants, b?.covenants) || changed(a?.deliveries, b?.deliveries)
    || changed(prev.continuityAlerts, next.continuityAlerts)) names.push('covenants_updated');
  if (changed(prev.projectedSimulation, next.projectedSimulation)) names.push('simulation_updated');
  if (next.lastRecall && prev.chatId === next.chatId && changed(prev.lastRecall, next.lastRecall)) names.push('recall_completed');
  if (next.lastStageBriefing && changed(prev.lastStageBriefing, next.lastStageBriefing)) names.push('stage_compiled');
  if (changed(prev.activeJobs, next.activeJobs)) names.push('extraction_status');
  if (!prev.initialized && next.initialized) names.push('ready');
  return names;
}

export function createChronoWeaveAPI(controller: MemoGraphRuntimeController): ChronoWeaveAPI {
  let state = controller.getState(), revision = 0;
  const listeners = new Map<ChronoWeaveEventName, Set<(event: ChronoWeaveEvent) => void>>();
  const metadata = () => ({ chatId: state.chatId, branchSignature, revision });
  function emit(type: ChronoWeaveEventName) {
    const event = snapshot({ ...metadata(), type, ...(type === 'extraction_status' ? { activeJobs: state.activeJobs } : {}) });
    for (const listener of [...listeners.get(type) ?? []]) {
      if (!listeners.get(type)?.has(listener)) continue;
      try {
        const pending: unknown = listener(event);
        if (pending instanceof Promise) void pending.catch(() => {});
      } catch { /* An extension cannot interrupt other subscribers or the controller. */ }
    }
  }
  let notifyDisposed!: () => void;
  const disposal = new Promise<void>(resolve => { notifyDisposed = resolve; });
  const reader = controller.openApiReader(() => {
    unsubscribe();
    notifyDisposed();
    emit('disposed');
    listeners.clear();
  });
  let branchSignature = reader.branchSignature();
  function alive() {
    if (reader.disposed()) throw new ChronoWeaveApiError('DISPOSED', 'ChronoWeave API 已卸载');
  }
  alive();
  const unsubscribe = controller.subscribe(next => {
    if (reader.disposed() || state === next) return;
    const prev = state;
    state = next;
    const names = updates(prev, next);
    if (prev.projectedGraph !== next.projectedGraph) branchSignature = reader.branchSignature();
    if (names.length || (!!prev.lastRecall && !next.lastRecall) || (!!prev.lastStageBriefing && !next.lastStageBriefing)
      || changed(prev.chronicle, next.chronicle) || changed(prev.truncationPlan, next.truncationPlan) || prev.settings.enabled !== next.settings.enabled
      || changed(prev.settings.covenant, next.settings.covenant) || changed(prev.settings.simulation, next.settings.simulation)
      || changed(prev.settings.budget, next.settings.budget)
      || changed(prev.simulationJob, next.simulationJob) || prev.draftedSpeakerName !== next.draftedSpeakerName) revision++;
    for (const name of names) emit(name);
  });
  if (state.initialized) queueMicrotask(() => { if (!reader.disposed()) emit('ready'); });

  function checkReady() {
    alive();
    if (!state.initialized) throw new ChronoWeaveApiError('NOT_READY', 'ChronoWeave 尚未就绪');
  }
  function active() {
    checkReady();
    if (!state.chatId || !state.projectedGraph || state.projectedGraph.chatId !== state.chatId || !reader.currentChat()) {
      throw new ChronoWeaveApiError('NO_ACTIVE_CHAT', '没有已加载的活动聊天');
    }
    return state.projectedGraph;
  }
  function result<T>(data: T): ApiSnapshot<T> {
    return Object.freeze({ ...metadata(), chatId: redactText(state.chatId!), data: snapshot(data) });
  }
  const read = (options?: ApiViewOptions) => graphView(active(), state, options);
  function enabled(value: boolean) {
    if (!value) throw new ChronoWeaveApiError('FEATURE_DISABLED', '当前聊天未启用此功能');
  }
  const simulationEnabled = () => state.settings.enabled && isSimulationEnabledForChat(state.settings.simulation, state.chatId);
  function validateTurn(options: ApiViewOptions) {
    validate(options);
    if (options.perspective === undefined && reader.strictDraftUnavailable()) {
      throw new ChronoWeaveApiError('NOT_READY', '严格群聊模式下尚未确定发言人');
    }
  }
  function turn(options: ApiTurnOptions = {}) {
    const graph = active();
    validateTurn(options);
    const prepared = reader.turn(graph, planThrough(required(state.truncationPlan), options.asOfFloor),
      options.queryText === undefined ? undefined : string(options.queryText, true), options.perspective);
    const context = prepared.turnContext;
    const { mode, entityIds } = options.perspective ?? context.perspective;
    const perspective = { mode, entityIds };
    const asOfFloor = context.asOfFloor ?? options.asOfFloor;
    const view = resolvePerspectiveView(graph, perspective, asOfFloor, prepared.authorityForCheck);
    const speaker = context.speakerEntityId && view.sanitizedEntities.get(context.speakerEntityId);
    prepared.turnContext = { ...context, perspective, asOfFloor, perspectiveView: view, epistemicHiddenIds: view.excludedIds,
      speakerEntityId: speaker ? speaker.id : undefined, speakerName: speaker ? speaker.name : undefined,
      onstageEntityIds: context.onstageEntityIds.filter(id => view.sanitizedEntities.has(id)) };
    return prepared;
  }

  function records(options?: ApiViewOptions) {
    const { graph, view, restricted, perspective } = read(options);
    const projection = reader.covenants(graph);
    const covenants = [...projection?.covenants.values() ?? []], alerts = projection?.alerts ?? [];
    if (!restricted) return { covenants, alerts };
    const viewers = perspective.entityIds!;
    const through = options?.asOfFloor ?? graph.activeFloorSwipes.at(-1)?.floorId ?? -1;
    const canSeeEvent = (id: string) => view.events.has(id);
    const canSeeEntity = (id: string) => view.sanitizedEntities.has(id);
    // Private revisions can be absent from the graph and quoted even in unrelated alerts.
    const privateTerms = new Set<string>();
    function hide(...texts: (string | undefined)[]) {
      for (const text of texts) if (text?.trim()) privateTerms.add(normalizeSecretText(text));
    }
    function visible(value: unknown): boolean {
      if (typeof value === 'string') return !view.containsSecretText(value) && !containsSecretText(privateTerms, value);
      return !value || typeof value !== 'object' || Object.values(value).every(visible);
    }
    const trimmed = covenants.flatMap(record => {
      const known = viewers.every(id => canSeeEntity(id) && record.participants.some(person =>
        person.entityId === id && person.acquiredAtFloor <= through && (person.status === 'originator' || person.status === 'learned')))
        && record.sourceEventIds.every(canSeeEvent) && !record.requiredStateEdgeIds?.some(id => !view.edges.has(id));
      const signal = known ? visibleCovenantSignal(record, viewers, canSeeEvent) : undefined;
      const offer = record.pendingOffer;
      if (!signal) {
        hide(record.title, record.signal, record.meaning, record.expectedResponse, record.triggerContext,
          ...record.sceneCues, record.originQuote, offer?.signalText);
        for (const person of record.participants) hide(person.detail);
        for (const entry of record.history) hide(entry.note, entry.signalBefore);
        return [];
      }
      if (signal !== record.signal) hide(record.signal);
      if (offer?.signalText !== signal) hide(offer?.signalText);
      const participants = record.participants.flatMap(person => {
        const self = viewers.includes(person.entityId);
        const evidence = person.sourceEventId && canSeeEvent(person.sourceEventId);
        if (person.acquiredAtFloor > through || !canSeeEntity(person.entityId)
          || !self && (!evidence || view.containsSecretText(person.detail ?? ''))) {
          hide(person.detail);
          return [];
        }
        if (self && (!evidence || view.containsSecretText(person.detail ?? ''))) {
          hide(person.detail);
          return [{ ...person, sourceEventId: evidence ? person.sourceEventId : undefined, detail: undefined }];
        }
        return [person];
      });
      let previousPrivate = false;
      const history = record.history.flatMap(entry => {
        const witnessed = entry.evidenceEventId ? canSeeEvent(entry.evidenceEventId)
          : viewers.every(id => id === entry.actorId || id === entry.responderId);
        const keep = entry.floorId <= through && witnessed && !view.containsSecretText(entry.note)
          && (!entry.actorId || canSeeEntity(entry.actorId)) && (!entry.responderId || canSeeEntity(entry.responderId));
        // A private change can follow a public signal, and a public change can carry a private one.
        const omitBefore = previousPrivate && entry.signalBefore !== signal;
        if (omitBefore) hide(entry.signalBefore);
        if (entry.outcome === 'modified') previousPrivate = !keep;
        if (!keep) {
          hide(entry.note);
          return [];
        }
        return [omitBefore ? { ...entry, signalBefore: undefined } : entry];
      });
      return [{ record, signal, participants, history }];
    });
    const allowed = trimmed.flatMap(({ record, signal, participants: people, history: entries }) => {
      const participants = people.filter(visible);
      const included = (id: string) => participants.some(person => person.entityId === id);
      if (!viewers.every(included)) return [];
      const history = entries.filter(visible);
      const offer = record.pendingOffer;
      const pendingOffer = offer && offer.offeredAtFloor <= through && included(offer.offeredByEntityId)
        && offer.signalText === signal && visible(offer) && history.some(entry => entry.outcome === 'initiated'
          && entry.floorId === offer.offeredAtFloor && entry.swipeId === offer.offeredAtSwipeId
          && (!entry.actorId || entry.actorId === offer.offeredByEntityId)) ? offer : undefined;
      const safe = { ...record, signal, participants, initiatorIds: record.initiatorIds.filter(included), history, pendingOffer };
      if (history.length !== record.history.length || offer !== pendingOffer) {
        safe.lastTriggeredFloor = undefined;
        safe.lifecycle = pendingOffer ? 'awaiting_response'
          : record.lifecycle === 'broken' || record.lifecycle === 'retired' || record.lifecycle === 'dormant' ? record.lifecycle : 'armed';
        for (const { outcome, floorId } of history) {
          if (outcome === 'initiated') safe.lastTriggeredFloor = floorId;
          if (!pendingOffer && (outcome === 'answered' || outcome === 'intercepted' || outcome === 'missed' || outcome === 'refused')) {
            safe.lifecycle = outcome === 'refused' ? 'missed' : outcome;
          }
        }
      }
      return visible(safe) ? [safe] : [];
    });
    return { covenants: allowed, alerts: alerts.filter(alert => !view.secretFloors.has(alert.floorId)
      && alert.involvedEntityIds.every(canSeeEntity)
      && alert.relatedEventIds.every(id => view.events.has(id)) && !alert.relatedEdgeIds?.some(id => !view.edges.has(id))
      && (!alert.relatedCovenantId || allowed.some(record => record.id === alert.relatedCovenantId)) && visible(alert)) };
  }

  const api: ChronoWeaveAPI = {
    apiVersion: '1.0.0', schemaVersion: 1, pluginVersion: version,
    capabilities: { memory: true, cognition: true, temporal: true, world: true, events: true, utils: true, readOnly: true, localRecall: true },
    isReady() { alive(); return state.initialized; },
    ready() {
      alive();
      return Promise.race([controller.ready, disposal]).then(checkReady);
    },
    getStatus() {
      alive();
      const current = state.chatId && reader.currentChat();
      return snapshot({ chatId: current ? state.chatId : null, branchSignature: current ? branchSignature : '', revision,
        ready: state.initialized, enabled: state.settings.enabled, activeJobs: current ? state.activeJobs : [] });
    },
    memory: {
      getSnapshot(options) { return result(read(options).data); },
      listEntities(options) { return result([...read(options).data.entities.values()]); },
      getEntity(id, options) { return result(required(read(options).data.entities.get(string(id)))); },
      resolveEntity(name, options) {
        const { data } = read(options);
        const key = normalizeForIndex(string(name).trim());
        const exact = (text: string) => normalizeForIndex(text.trim()) === key;
        const matches = [...data.entities.values()].filter(entity => exact(entity.name) || entity.aliases.some(exact));
        if (!data.entities.has(name) && matches.length > 1) invalid();
        return result(required(data.entities.get(name) ?? matches[0]));
      },
      listEvents(options) { return result([...read(options).data.events.values()]); },
      listEdges(options) { return result([...read(options).data.edges.values()]); },
      listOpenLoops(options) {
        return result([...read(options).data.events.values()].flatMap(event =>
          event.openLoop?.status === 'open' ? [{ ...event.openLoop, eventId: event.id }] : []));
      },
      listChapters(options) { return result(read(options).data.chapters); },
      listSpans(options) { return result([...read(options).data.spans.values()]); },
      getChronicle(options) {
        const { graph, data, restricted, view } = read(options);
        const items = state.chronicle.slice(0, graph.activeFloorSwipes.length);
        const visibleFloors = new Set([...data.events.values()].map(event => event.floorId));
        return result(items.filter(item => !restricted || visibleFloors.has(item.floorId) && !view.secretFloors.has(item.floorId))
          .map(item => {
            const clock = data.timeline?.floorClocks.get(item.floorId);
            if (!restricted) return { ...item, timeMark: clock?.mark, storyClock: clock?.spanLabel ?? clock?.label };
            return { ...item, speaker: view.containsSecretText(item.speaker) ? '' : item.speaker, rawText: '', previewText: '',
              errorMessage: undefined, extractedTimeMark: undefined, timeMark: clock?.mark, storyClock: clock?.spanLabel ?? clock?.label };
          }));
      },
      getTruncationPlan() { active(); return result(required(state.truncationPlan)); },
      getLastRecall() { active(); return result(reader.lastRecall()); },
      recall(queryText, options = {}) {
        const source = active();
        validateTurn(options);
        string(queryText);
        const { scope = 'all', useStoredEmbeddings = false, totalTokens = state.settings.budget.totalTokens, asOfFloor } = options;
        if (!['all', 'truncated'].includes(scope) || typeof useStoredEmbeddings !== 'boolean'
          || !Number.isSafeInteger(totalTokens) || totalTokens <= 0) invalid();
        const base = planThrough(required(state.truncationPlan), asOfFloor);
        const hidden = new Set(base.hiddenFloorIds);
        const ids = source.activeFloorSwipes.map(path => path.floorId).filter(id => id < base.totalFloors && !hidden.has(id));
        const plan = scope === 'all' ? { ...base, sentFloorIds: [], truncatedFloorIds: ids,
          farTruncatedFloorIds: ids, bridgeFloorIds: [], alwaysKeptFloor0: false } : base;
        const { graph, authorityGraph, turnContext } = reader.turn(source, plan, queryText, options.perspective);
        const perspective = options.perspective ?? turnContext.perspective;
        const chapters = reader.recallChapters(plan);
        // Reuse resident vectors for MMR. An exact text match also supplies a local query vector.
        const nodeEmbeddings = useStoredEmbeddings && asOfFloor === undefined ? reader.vectors(source) : undefined;
        let queryEmbedding: number[] | undefined;
        if (useStoredEmbeddings && perspective.mode === 'omniscient' && asOfFloor === undefined && turnContext.asOfFloor === undefined) {
          const match = [...graph.events.values()].find(event => !event.causalNotes && event.atom === queryText)
            ?? [...graph.spans.values()].find(span => span.text === queryText);
          const vector = match && !graph.invalidatedEmbeddingIds?.has(match.id) && (match.embedding ?? nodeEmbeddings?.get(match.id));
          if (vector) queryEmbedding = Array.from(vector);
        }
        const output = recall(graph, { queryText, recentTexts: [], truncationPlan: plan, chapters, nodeEmbeddings, queryEmbedding,
          budget: { ...state.settings.budget, totalTokens },
          nextOptions: { perspective, authorityGraph, asOfFloor, useProspective: true, pprMode: 'relation' },
        }, new DevLogger({ mirrorToConsole: false }));
        if (perspective.mode === 'character') delete output.excludedItems;
        return result(output);
      },
    },
    cognition: {
      assessKnowledge(actorId, targetId, options = {}) {
        const graph = active();
        validate(options);
        const cut = asOf(graph, options.asOfFloor);
        required(cut.entities.get(string(actorId)));
        string(targetId);
        required(cut.events.get(targetId) ?? cut.entities.get(targetId) ?? cut.edges.get(targetId));
        return result(assessActorKnowledge(cut, actorId, targetId, options));
      },
      getCharacterProfile(actorId, options) {
        const { graph, data } = read({ ...options, perspective: { mode: 'character', entityIds: [actorId] } });
        const entity = required(data.entities.get(actorId));
        if (entity.kind !== 'character') invalid();
        const states = buildStateSlotIndex({ ...graph, ...data }).getCurrentStates(actorId);
        return result({ entity, events: [...data.events.values()], edges: [...data.edges.values()], states });
      },
      getPerspectiveView(perspective, options) {
        alive();
        if (!perspective) invalid();
        return result(read({ ...options, perspective }).data);
      },
      getTurnContext(options) {
        const { effectiveMaxFloor, asOfFloor, perspective, speakerEntityId, speakerName, onstageEntityIds,
          playerEntityIds, perspectiveView } = turn(options).turnContext;
        return result({ effectiveMaxFloor, asOfFloor, perspective, speakerEntityId, speakerName, onstageEntityIds,
          playerEntityIds: [...playerEntityIds].filter(id => perspectiveView.sanitizedEntities.has(id)) });
      },
      compileStage(options) {
        const prepared = turn(options);
        const { chatId, authorityForCheck, projectedCovenants, currentFloorDeliveries, queryText, recentTexts, turnContext } = prepared;
        const { settings } = state;
        enabled(settings.enabled && settings.covenant.stageBriefingEnabled && isCovenantStageEnabledForChat(settings.covenant, chatId));
        return result(compileCognitiveStage({ chatId, turnContext, authorityGraph: authorityForCheck, covenants: projectedCovenants,
          recallSnapshot: reader.lastRecall(prepared), currentFloorDeliveries, queryText, recentTexts, covenantSettings: settings.covenant }));
      },
      getLastStageBriefing() {
        active();
        return result(reader.lastStage());
      },
      listCovenants(options) { return result(records(options).covenants); },
      listContinuityAlerts(options) { return result(records(options).alerts); },
    },
    temporal: {
      getTimeline(options) { return result(read(options).data.timeline ?? null); },
      getFloorClock(id, options) { return result(read(options).data.timeline?.floorClocks.get(floor(id)) ?? null); },
      getTimeSpan(start, end, options) {
        const { data } = read(options);
        if (floor(start) > floor(end)) invalid();
        return result(formatFloorRangeTimeSpan(data.timeline, start, end) ?? null);
      },
      getEntityStateHistory(id, options) {
        const { graph, data } = read(options);
        return result(buildStateSlotIndex({ ...graph, ...data }).getStateHistory(string(id), slot(options?.slot)));
      },
      getStatesAtFloor(id, at, options) {
        const { graph, data } = read({ ...options, asOfFloor: at });
        return result(buildStateSlotIndex({ ...graph, ...data }).getStatesAtFloor(string(id), floor(at), slot(options?.slot)));
      },
      getEventTemporalMeta(id, options) {
        const { graph, data } = read(options);
        const meta = describeEventTemporalMeta(required(data.events.get(string(id))), graph, data.edges.values());
        return result({ ...meta, storyTime: data.timeline?.floorClocks.get(meta.recordedAtFloor) });
      },
      getSnapshotAsOf(at, options) {
        alive();
        return result(read({ ...options, asOfFloor: floor(at) }).data);
      },
      diffSwipes(id) {
        checkReady();
        if (!reader.diffReady(floor(id))) throw new ChronoWeaveApiError('NOT_READY', '分支账本尚未同步');
        active();
        return result(required(reader.diff(id)));
      },
    },
    world: {
      getStatus() {
        active();
        return result({ enabled: simulationEnabled(), available: !!state.projectedSimulation, running: !!state.simulationJob });
      },
      getSnapshot(options = {}) {
        const source = active();
        validate(options);
        const { fogOfWar = 'player', asOfFloor } = options;
        if (fogOfWar !== 'player' && fogOfWar !== 'god') invalid();
        if (fogOfWar === 'god' && options.perspective?.mode === 'character') invalid();
        const graph = asOf(source, asOfFloor);
        const simulation = required(reader.world(graph));
        if (fogOfWar === 'god') return result({ fogOfWar, ...simulation });
        const userName = reader.userName();
        const players = [...graph.entities.values()].filter(entity => entity.kind === 'character' && isPlayerEntity(entity, userName));
        const perspective: RecallPerspective = options.perspective?.mode === 'character' ? options.perspective
          : { mode: 'character', entityIds: players.map(entity => entity.id) };
        const view = resolvePerspectiveView(source, perspective, asOfFloor, graph);
        const loops = new Set([...view.events.values()].flatMap(event => event.openLoop ? [event.openLoop.id] : []));
        const publicItems = (items: Iterable<CausalBeat>) => {
          const visible: ApiPlayerItem[] = [];
          for (const item of items) {
            const { id, status, visibility, observableSummary, linkedOpenLoopId } = item;
            if (status !== 'active' || (visibility !== 'rumor' && visibility !== 'surfaced') || !observableSummary?.trim()
              || view.containsSecretText(observableSummary) || view.containsSecretText(id)
              || collectSimulationEntityIds(item).some(ref => !view.sanitizedEntities.has(ref))
              || [...item.sourceEventIds ?? [], ...item.causeEventIds ?? []].some(ref => !view.events.has(ref))
              || item.requiredStateEdgeIds?.some(ref => !view.edges.has(ref))
              || linkedOpenLoopId && !loops.has(linkedOpenLoopId) && !view.events.has(linkedOpenLoopId)) continue;
            visible.push({ id, status, visibility, observableSummary });
          }
          return visible;
        };
        return result({ fogOfWar, npcAgendas: publicItems(simulation.npcAgendas.values()),
          factionStates: publicItems(simulation.factionStates.values()), causalBeats: publicItems(simulation.causalBeats.values()),
          eventClocks: publicItems(simulation.eventClocks.values()) });
      },
      getInjectionPreview(options) {
        const { chatId, authorityForCheck: graph, projectedSimulation, turnContext } = turn(options);
        enabled(simulationEnabled());
        return result(encodeSimulationInjection({ chatId, graph, simulation: required(projectedSimulation),
          settings: state.settings.simulation, perspective: turnContext.perspective, asOfFloor: turnContext.asOfFloor,
          activeEntityIds: turnContext.onstageEntityIds, epistemicHiddenIds: turnContext.epistemicHiddenIds,
          secretTextGuard: turnContext.perspectiveView.containsSecretText, bodyClockLabel: graph.timeline?.currentClock }));
      },
    },
    events: {
      on(name, listener) {
        alive();
        if (!eventNames.includes(name) || typeof listener !== 'function') invalid();
        const group = listeners.get(name) ?? new Set();
        listeners.set(name, group);
        group.add(listener);
        return () => { group.delete(listener); };
      },
    },
    utils: {
      cleanTags(text) { alive(); return snapshot(controller.previewTagCleaning(string(text, true))); },
      estimateTokens(text) { alive(); return estimateTokens(string(text, true)); },
    },
  };
  for (const value of Object.values(api)) if (typeof value === 'object') Object.freeze(value);
  return Object.freeze(api);
}
