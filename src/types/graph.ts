import type { SimulationExportSlice } from './simulation';
import type { ContinuityAlert, CovenantDeltaUpdate, CovenantDraftInput, CovenantExportSlice } from './covenant';

export type EntityKind = 'character' | 'item' | 'location' | 'faction' | 'concept';

export type EventModality = 'FACT' | 'CLAIM' | 'BELIEF' | 'PLAN';

export type EdgeKind =
  | 'STATE'
  | 'CAUSES'
  | 'ENABLES'
  | 'FULFILLS'
  | 'CONTRADICTS'
  | 'KNOWS'
  | 'UNAWARE_OF'
  | 'MISBELIEVES'
  | 'CONCEALS'
  | 'SYNONYM';

export interface EntityNode {
  id: string;
  name: string;
  kind: EntityKind;
  aliases: string[];
  summary: string;
  firstFloor: number;
  lastFloor: number;
  locked?: boolean;
  embedding?: number[];
}

export interface OpenLoopInfo {
  id: string;
  description: string;
  triggerCondition: string;
  status: 'open' | 'resolved' | 'broken';
  resolvedAtFloor?: number;
}

export interface RetrievalCuesV1 {
  version: 1;
  concepts?: string[];
  searchAliases?: string[];
  implicitCues?: string[];
  contextHint?: string;
}

export interface EventNode {
  id: string;
  floorId: number;
  swipeId: number;
  modality: EventModality;
  actorIds: string[];
  targetIds: string[];
  atom: string;
  causalNotes?: string;
  sceneTag?: string;
  verbatimQuotes: string[];
  openLoop?: OpenLoopInfo;
  mvuDiffNotes?: string[];
  mvuDiscrepancy?: string;
  retrievalCues?: RetrievalCuesV1;
  salience: number;
  locked?: boolean;
  embedding?: number[];
}

export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  fromId: string;
  toId: string;
  label: string;
  detail?: string;
  validFromFloor: number;
  invalidAtFloor?: number;
  sourceFloor: number;
  sourceSwipeId: number;
  weight: number;
  locked?: boolean;
}

export interface EvidenceSpan {
  id: string;
  floorId: number;
  swipeId: number;
  role: 'user' | 'assistant';
  speaker: string;
  text: string;
  entityIds: string[];
  eventIds: string[];
  embedding?: number[];
}

export type FloorDeltaStatus =
  | 'unextracted'
  | 'pending'
  | 'ok'
  | 'stale_mvu'
  | 'stale_edit'
  | 'error';

export type TimeSlot = '晨' | '午' | '暮' | '夜';

export interface FloorTimeMark {
  days?: number;
  slot?: TimeSlot;
  jump?: string;
  anchor?: string;
}

export interface FloorClockInfo {
  floorId: number;
  phase: number;
  day: number;
  slot?: TimeSlot;
  label: string;
  spanLabel?: string;
  anchor?: string;
  mark?: FloorTimeMark;
  overridden?: boolean;
}

export interface ProjectedTimeline {
  active: boolean;
  floorClocks: Map<number, FloorClockInfo>;
  milestones: FloorClockInfo[];
  currentClock?: string;
  currentAnchor?: string;
  currentAnchorLabel?: string;
}

export interface FloorDelta {
  timeMark?: FloorTimeMark;
  key: string; // `${chatId}::${floorId}::${swipeId}`
  chatId: string;
  floorId: number;
  swipeId: number;
  inputHash: string;
  proseHash: string;
  pairedUserProseHash?: string;
  mvuHash: string;
  extractedAt: number;
  status: Exclude<FloorDeltaStatus, 'unextracted'>;
  errorMessage?: string;
  upsertEntities: EntityNode[];
  upsertEvents: EventNode[];
  upsertEdges: GraphEdge[];
  upsertCovenants?: CovenantDraftInput[];
  covenantUpdates?: CovenantDeltaUpdate[];
  continuityAlerts?: ContinuityAlert[];
  invalidateEdgeIds: Array<{ edgeId: string; invalidAtFloor: number }>;
  resolveLoopIds: Array<{
    eventId: string;
    status: 'resolved' | 'broken';
    resolvedAtFloor: number;
  }>;
  evidenceSpans: EvidenceSpan[];
  nextTurnHooks?: { activeEntityIds: string[]; cues: string[] };
}

export interface LockedSnapshots {
  entities: Record<string, EntityNode>;
  events: Record<string, EventNode>;
  edges: Record<string, GraphEdge>;
}

export interface DeletedEventRedaction {
  eventId?: string;
  proseHash?: string;
  floorId?: number;
  swipeId?: number;
  atom?: string;
  actorIds?: string[];
  targetIds?: string[];
  secretTexts?: string[];
  triggerCondition?: string;
}

export interface AlertKnowledgeGrant {
  id: string;
  alertId: string;
  active: boolean;
  /** Active grants retain the actor ID from the original alert, before any merge. */
  edge?: GraphEdge;
  sourcePath: Array<{ floorId: number; swipeId: number; proseHash?: string }>;
  createdAt: number;
}

export interface ManualGraphOverrides {
  floorTimeMarks?: Record<string, FloorTimeMark | null>;
  entityPatches: Record<string, Partial<EntityNode>>;
  eventPatches: Record<string, Partial<EventNode>>;
  addedEdges?: Record<string, GraphEdge>;
  alertKnowledgeGrants?: AlertKnowledgeGrant[];
  edgePatches: Record<string, Partial<GraphEdge>>;
  lockedSnapshots?: LockedSnapshots;
  deletedEntityIds: string[];
  deletedEventIds: string[];
  deletedEventPaths?: string[]; // `${floorId}:${swipeId}`
  deletedEventRedactions?: DeletedEventRedaction[];
  deletedEdgeIds: string[];
  mergedEntities: Record<string, string>; // sourceEntityId -> canonicalEntityId
}

export function createEmptyManualOverrides(): ManualGraphOverrides {
  return {
    floorTimeMarks: {},
    entityPatches: {},
    eventPatches: {},
    edgePatches: {},
    lockedSnapshots: { entities: {}, events: {}, edges: {} },
    deletedEntityIds: [],
    deletedEventIds: [],
    deletedEdgeIds: [],
    mergedEntities: {},
  };
}

export interface ProjectedGraph {
  timeline?: ProjectedTimeline;
  chatId: string;
  activeFloorSwipes: Array<{ floorId: number; swipeId: number }>;
  entities: Map<string, EntityNode>;
  events: Map<string, EventNode>;
  edges: Map<string, GraphEdge>;
  spans: Map<string, EvidenceSpan>;
  floorDeltaStatus: Map<number, FloorDeltaStatus>;
  floorProseHashes?: Map<number, string>;
  floorActiveEntityIds?: Map<number, string[]>;
  manualOverrides: ManualGraphOverrides;
  embeddingKeys?: Map<string, string>;
  embeddingVersions?: Map<string, number>;
  invalidatedEmbeddingIds?: Set<string>;
}

export interface ChapterSummaryNode {
  id: string;
  chatId: string;
  floorStart: number;
  floorEnd: number;
  swipeSignature: string;
  sourceDeltaHash: string;
  title: string;
  storyTimeSpan?: string;
  summary: string;
  keyEntityIds: string[];
  milestoneEventIds: string[];
  netStateChanges: string[];
  status: 'ok' | 'stale';
  createdAt: number;
  embedding?: number[];
}

export interface GraphExportBundle {
  simulation?: SimulationExportSlice;
  covenants?: CovenantExportSlice;
  version: 1;
  exportedAt: number;
  chatId: string;
  deltas: FloorDelta[];
  chapters?: ChapterSummaryNode[];
  manualOverrides: ManualGraphOverrides;
}
