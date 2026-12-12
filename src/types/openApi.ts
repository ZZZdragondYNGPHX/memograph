import type { ActorKnowledge } from '../core/epistemic';
import type { StateSlot, describeEventTemporalMeta } from '../core/temporal';
import type { CognitiveStageSnapshot, ContinuityAlert, CovenantRecord, SwipeBranchDiffReport } from './covenant';
import type { ChapterSummaryNode, EntityNode, EventNode, EvidenceSpan, FloorClockInfo, GraphEdge, OpenLoopInfo, ProjectedGraph, ProjectedTimeline } from './graph';
import type { RecallPerspective, RecallSnapshot, TruncationPlan } from './recall';
import type { ExtractionJobInfo, FloorChronicleItem } from './runtime';
import type { CleanResult } from './settings';
import type { ProjectedSimulation, SimulationInjectionSnapshot, SimulationItemGroup } from './simulation';

export type ChronoWeaveApiErrorCode = 'DISPOSED' | 'NOT_READY' | 'NO_ACTIVE_CHAT' | 'INVALID_ARGUMENT' | 'FEATURE_DISABLED' | 'NOT_FOUND';

export class ChronoWeaveApiError extends Error {
  readonly name = 'ChronoWeaveApiError';
  constructor(readonly code: ChronoWeaveApiErrorCode, message: string) { super(message); }
}

export type ApiValue<T> = T extends ReadonlyMap<unknown, infer V> ? readonly ApiValue<V>[]
  : T extends readonly (infer V)[] ? readonly ApiValue<V>[]
  : T extends object ? { readonly [K in keyof T as K extends 'embedding' ? never : K]: ApiValue<T[K]> }
  : T;

export interface ApiMetadata {
  readonly chatId: string | null;
  readonly branchSignature: string;
  readonly revision: number;
}
export interface ApiSnapshot<T> extends ApiMetadata {
  readonly chatId: string;
  readonly data: ApiValue<T>;
}
export interface ApiViewOptions {
  asOfFloor?: number;
  perspective?: RecallPerspective;
}
export interface ApiRecallOptions extends ApiViewOptions {
  scope?: 'all' | 'truncated';
  useStoredEmbeddings?: boolean;
  totalTokens?: number;
}
export interface ApiTurnOptions extends ApiViewOptions { queryText?: string }
export type ApiWorldOptions = ({ fogOfWar?: 'player' } & ApiViewOptions)
  | { fogOfWar: 'god'; asOfFloor?: number; perspective?: { mode: 'omniscient' } };

export type ApiGraph = Pick<ProjectedGraph, 'activeFloorSwipes' | 'entities' | 'events' | 'edges' | 'spans' | 'timeline'> & {
  chapters: ChapterSummaryNode[];
};
export interface ApiTurnContext {
  effectiveMaxFloor: number;
  asOfFloor?: number;
  perspective: RecallPerspective;
  speakerEntityId?: string;
  speakerName?: string;
  onstageEntityIds: string[];
  playerEntityIds: string[];
}
export interface ApiPlayerItem {
  id: string;
  visibility: 'rumor' | 'surfaced';
  status: 'active';
  observableSummary: string;
}
export type ApiWorld = ({ fogOfWar: 'player' } & Record<SimulationItemGroup, ApiPlayerItem[]>)
  | ({ fogOfWar: 'god' } & ProjectedSimulation);

export type ChronoWeaveEventName = 'ready' | 'disposed' | 'chat_changed' | 'graph_updated' | 'covenants_updated'
  | 'simulation_updated' | 'recall_completed' | 'stage_compiled' | 'extraction_status';
export interface ChronoWeaveEvent extends ApiMetadata {
  readonly type: ChronoWeaveEventName;
  readonly activeJobs?: ApiValue<ExtractionJobInfo[]>;
}
export interface ChronoWeaveApiStatus extends ApiMetadata {
  readonly ready: boolean;
  readonly enabled: boolean;
  readonly activeJobs: ApiValue<ExtractionJobInfo[]>;
}

export interface ChronoWeaveAPI {
  readonly apiVersion: '1.0.0';
  readonly schemaVersion: 1;
  readonly pluginVersion: string;
  readonly capabilities: Readonly<Record<'memory' | 'cognition' | 'temporal' | 'world' | 'events' | 'utils' | 'readOnly' | 'localRecall', true>>;
  isReady(): boolean;
  ready(): Promise<void>;
  getStatus(): ChronoWeaveApiStatus;
  readonly memory: {
    getSnapshot(options?: ApiViewOptions): ApiSnapshot<ApiGraph>;
    listEntities(options?: ApiViewOptions): ApiSnapshot<EntityNode[]>;
    getEntity(entityId: string, options?: ApiViewOptions): ApiSnapshot<EntityNode>;
    resolveEntity(nameOrAlias: string, options?: ApiViewOptions): ApiSnapshot<EntityNode>;
    listEvents(options?: ApiViewOptions): ApiSnapshot<EventNode[]>;
    listEdges(options?: ApiViewOptions): ApiSnapshot<GraphEdge[]>;
    listOpenLoops(options?: ApiViewOptions): ApiSnapshot<Array<OpenLoopInfo & { eventId: string }>>;
    listChapters(options?: ApiViewOptions): ApiSnapshot<ChapterSummaryNode[]>;
    listSpans(options?: ApiViewOptions): ApiSnapshot<EvidenceSpan[]>;
    getChronicle(options?: ApiViewOptions): ApiSnapshot<FloorChronicleItem[]>;
    getTruncationPlan(): ApiSnapshot<TruncationPlan>;
    getLastRecall(): ApiSnapshot<RecallSnapshot | null>;
    recall(queryText: string, options?: ApiRecallOptions): ApiSnapshot<RecallSnapshot>;
  };
  readonly cognition: {
    assessKnowledge(actorId: string, targetId: string, options?: Pick<ApiViewOptions, 'asOfFloor'>): ApiSnapshot<ActorKnowledge>;
    getCharacterProfile(actorId: string, options?: Pick<ApiViewOptions, 'asOfFloor'>): ApiSnapshot<{
      entity: EntityNode; events: EventNode[]; edges: GraphEdge[]; states: StateSlot[];
    }>;
    getPerspectiveView(perspective: RecallPerspective, options?: Pick<ApiViewOptions, 'asOfFloor'>): ApiSnapshot<ApiGraph>;
    getTurnContext(options?: ApiTurnOptions): ApiSnapshot<ApiTurnContext>;
    compileStage(options?: ApiTurnOptions): ApiSnapshot<CognitiveStageSnapshot>;
    getLastStageBriefing(): ApiSnapshot<CognitiveStageSnapshot | null>;
    listCovenants(options?: ApiViewOptions): ApiSnapshot<CovenantRecord[]>;
    listContinuityAlerts(options?: ApiViewOptions): ApiSnapshot<ContinuityAlert[]>;
  };
  readonly temporal: {
    getTimeline(options?: ApiViewOptions): ApiSnapshot<ProjectedTimeline | null>;
    getFloorClock(floorId: number, options?: ApiViewOptions): ApiSnapshot<FloorClockInfo | null>;
    getTimeSpan(floorStart: number, floorEnd: number, options?: ApiViewOptions): ApiSnapshot<string | null>;
    getEntityStateHistory(entityId: string, options?: ApiViewOptions & { slot?: StateSlot['slotPredicate'] }): ApiSnapshot<StateSlot[]>;
    getStatesAtFloor(entityId: string, floorId: number, options?: Pick<ApiViewOptions, 'perspective'> & { slot?: StateSlot['slotPredicate'] }): ApiSnapshot<StateSlot[]>;
    getEventTemporalMeta(eventId: string, options?: ApiViewOptions): ApiSnapshot<ReturnType<typeof describeEventTemporalMeta>>;
    getSnapshotAsOf(floorId: number, options?: Pick<ApiViewOptions, 'perspective'>): ApiSnapshot<ApiGraph>;
    diffSwipes(floorId: number): ApiSnapshot<SwipeBranchDiffReport>;
  };
  readonly world: {
    getStatus(): ApiSnapshot<{ enabled: boolean; available: boolean; running: boolean }>;
    getSnapshot(options?: ApiWorldOptions): ApiSnapshot<ApiWorld>;
    getInjectionPreview(options?: ApiTurnOptions): ApiSnapshot<SimulationInjectionSnapshot>;
  };
  readonly events: {
    on(eventName: ChronoWeaveEventName, listener: (event: ChronoWeaveEvent) => void): () => void;
  };
  readonly utils: {
    cleanTags(text: string): ApiValue<CleanResult>;
    estimateTokens(text: string): number;
  };
}

declare global {
  var ChronoWeaveAPI: ChronoWeaveAPI | undefined;
}
