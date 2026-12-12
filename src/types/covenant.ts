import type { EventNode, FloorDeltaStatus, GraphEdge } from './graph';
import type { RecallPerspective } from './recall';
import type { SimulationItemGroup, SimulationItemPatch, SimulationSource } from './simulation';

export type CovenantKind = 'secret_signal' | 'shared_ritual' | 'private_pact' | 'taboo_boundary' | 'code_phrase';
export type CovenantKnowledgeStatus = 'originator' | 'learned' | 'suspected' | 'misunderstood' | 'revoked';
export type CovenantLifecycle = 'dormant' | 'armed' | 'awaiting_response' | 'answered' | 'intercepted' | 'missed' | 'broken' | 'retired';
export type CovenantOutcomeKind = 'initiated' | 'answered' | 'intercepted' | 'missed' | 'refused' | 'modified' | 'learned' | 'revoked';

export interface CovenantParticipantKnowledge {
  entityId: string;
  status: CovenantKnowledgeStatus;
  acquiredAtFloor: number;
  acquiredAtSwipeId?: number;
  sourceEventId?: string;
  detail?: string;
  sourcePath?: SimulationSource[];
}

export interface CovenantHistoryEntry {
  id: string;
  floorId: number;
  swipeId: number;
  outcome: CovenantOutcomeKind;
  actorId?: string;
  responderId?: string;
  evidenceEventId?: string;
  signalBefore?: string;
  note: string;
  createdAt: number;
  sourcePath?: SimulationSource[];
}

export interface CovenantPendingOffer {
  offeredAtFloor: number;
  offeredAtSwipeId: number;
  offeredByEntityId: string;
  signalText: string;
  expiresAfterFloors: number;
  sourcePath?: SimulationSource[];
}

export interface CovenantRecord {
  id: string;
  title: string;
  kind: CovenantKind;
  signal: string;
  meaning: string;
  expectedResponse: string;
  triggerContext: string;
  sceneCues: string[];
  initiatorIds: string[];
  participants: CovenantParticipantKnowledge[];
  lifecycle: CovenantLifecycle;
  pendingOffer?: CovenantPendingOffer;
  history: CovenantHistoryEntry[];
  allowProactiveInitiation: boolean;
  cooldownFloors: number;
  lastTriggeredFloor?: number;
  sourceEventIds: string[];
  requiredStateEdgeIds?: string[];
  originQuote?: string;
  source?: SimulationSource;
  sourcePath?: SimulationSource[];
  locked?: boolean;
  vetoed?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CovenantDraftInput {
  id: string;
  title: string;
  kind: CovenantKind;
  signal: string;
  meaning: string;
  expectedResponse: string;
  triggerContext: string;
  sceneCues?: string[];
  initiatorIds: string[];
  participantIds: string[];
  sourceEventId?: string;
  requiredStateEdgeIds?: string[];
  originQuote?: string;
  cooldownFloors?: number;
  allowProactiveInitiation?: boolean;
}

export interface CovenantDeltaUpdate {
  covenantId: string;
  outcome: CovenantOutcomeKind;
  actorId?: string;
  responderId?: string;
  evidenceEventId?: string;
  detail?: string;
  newKnowledgeStatus?: Exclude<CovenantKnowledgeStatus, 'originator'>;
  signalText?: string;
}

export type ContinuityAlertKind = 'epistemic_leak' | 'canon_contradiction' | 'covenant_breach' | 'covenant_missed' | 'timeline_paradox';
export type ContinuityAlertSeverity = 'high' | 'medium' | 'low';
export type ContinuityAlertResolution = 'open' | 'confirmed_retcon' | 'marked_guess' | 'dismissed' | 'resolved';

export interface ContinuityAlert {
  id: string;
  kind: ContinuityAlertKind;
  severity: ContinuityAlertSeverity;
  floorId: number;
  swipeId: number;
  title: string;
  summary: string;
  evidence: string;
  epistemicMatch?: 'direct' | 'overlap';
  involvedEntityIds: string[];
  relatedEventIds: string[];
  relatedEdgeIds?: string[];
  relatedCovenantId?: string;
  resolution: ContinuityAlertResolution;
  resolutionNote?: string;
  sourcePath?: SimulationSource[];
  createdAt: number;
  resolvedAt?: number;
}

export interface StageDeliveryRecord {
  id: string;
  floorId: number;
  swipeId: number;
  speakerEntityId?: string;
  injectedCovenantId?: string;
  covenantMode?: ActiveCovenantOpportunity['mode'];
  injectedWorldItemIds: string[];
  perspectiveMode: 'omniscient' | 'character';
  perspectiveEntityIds: string[];
  sourcePath?: SimulationSource[];
  createdAt: number;
}

interface CovenantOperation { sourcePath: SimulationSource[]; createdAt: number }

export interface ManualCovenantOverrides {
  creations: CovenantRecord[];
  patches: Array<CovenantOperation & { id: string; patch: Partial<CovenantRecord> }>;
  deletions: Array<CovenantOperation & { id: string }>;
  locks: Array<CovenantOperation & { id: string; locked: boolean; snapshot?: CovenantRecord }>;
  vetoes: Array<CovenantOperation & { id: string; vetoed: boolean }>;
  participantUpdates: Array<CovenantOperation & { covenantId: string; participant: CovenantParticipantKnowledge }>;
  outcomeOverrides: Array<CovenantOperation & { covenantId: string; entry: CovenantHistoryEntry }>;
  alertResolutions: Array<CovenantOperation & { alertId: string; resolution: ContinuityAlertResolution; note?: string }>;
  deliveries: StageDeliveryRecord[];
}

export function createEmptyManualCovenantOverrides(): ManualCovenantOverrides {
  return {
    creations: [], patches: [], deletions: [], locks: [], vetoes: [],
    participantUpdates: [], outcomeOverrides: [], alertResolutions: [], deliveries: [],
  };
}

let lastCreatedAt = 0;
/** Imported operations on inactive paths still participate in the same write order. */
export function nextCovenantCreatedAt(overrides = createEmptyManualCovenantOverrides(), now = Date.now()): number {
  let next = Math.max(now, lastCreatedAt + 1);
  for (const records of Object.values(overrides) as { createdAt: number }[][]) {
    for (const record of records) next = Math.max(next, record.createdAt + 1);
  }
  lastCreatedAt = next;
  return next;
}

export interface CovenantMetaPayload { version: 2; chatId: string; overrides: ManualCovenantOverrides }
export interface CovenantExportSlice { overrides: ManualCovenantOverrides }

export type CovenantAction =
  | { type: 'create'; draft: CovenantDraftInput }
  | { type: 'edit'; id: string; patch: Partial<CovenantRecord> }
  | { type: 'delete'; id: string }
  | { type: 'lock'; id: string; locked: boolean }
  | { type: 'veto'; id: string; vetoed: boolean }
  | { type: 'toggle_proactive'; id: string; enabled: boolean }
  | { type: 'set_lifecycle'; id: string; lifecycle: CovenantLifecycle }
  | { type: 'upsert_participant'; id: string; participant: CovenantParticipantKnowledge }
  | { type: 'record_outcome'; update: CovenantDeltaUpdate }
  | { type: 'resolve_alert'; alertId: string; resolution: ContinuityAlertResolution; note?: string }
  | { type: 'resolve_alerts'; alertIds: string[]; resolution: ContinuityAlertResolution; note?: string };

export interface ProjectedCovenantState {
  chatId: string;
  activeFloorSwipes: SimulationSource[];
  covenants: Map<string, CovenantRecord>;
  alerts: ContinuityAlert[];
  deliveries: StageDeliveryRecord[];
  manualOverrides: ManualCovenantOverrides;
}

export interface ActiveCovenantOpportunity {
  covenantId: string;
  mode: 'initiate' | 'respond' | 'intercept' | 'aftermath_intercepted' | 'aftermath_missed';
  actorId: string;
  score: number;
  directiveText: string;
}

export interface CharacterEpistemicLane {
  entityId: string;
  name: string;
  knownEventIds: string[];
  unawareEventIds: string[];
  misbelievedEventIds: string[];
  concealedEventIds: string[];
  evidenceEdgeIds: string[];
}

export interface RelationalTrajectory {
  fromId: string;
  toId: string;
  summary: string;
  eventIds: string[];
  edgeIds: string[];
}

export interface ActionableLoopStatus {
  eventId: string;
  loopId: string;
  description: string;
  triggerCondition: string;
  score: number;
}

export interface ReconciledFactUpdate {
  kind: 'resolved_loop' | 'broken_loop' | 'invalidated_state' | 'contradiction';
  floorId: number;
  summary: string;
  eventId?: string;
  edgeId?: string;
}

export interface CognitiveStageSnapshot {
  chatId: string;
  floorId: number;
  speakerEntityId?: string;
  onstageEntityIds: string[];
  perspective: RecallPerspective;
  lanes: CharacterEpistemicLane[];
  trajectories: RelationalTrajectory[];
  actionableLoops: ActionableLoopStatus[];
  reconciledFacts: ReconciledFactUpdate[];
  opportunity: ActiveCovenantOpportunity | null;
  promptText: string;
  estimatedTokens: number;
}

/** Changes are relative to the shared prefix. Omitted sides denote creation or removal. */
export interface SwipeChange<T> {
  id: string;
  before?: T;
  after?: T;
}

export type SwipeFact = Pick<EventNode, 'atom' | 'actorIds' | 'targetIds' | 'verbatimQuotes' | 'openLoop'>;
export type SwipeEdge = Pick<GraphEdge, 'kind' | 'fromId' | 'toId' | 'label' | 'detail' | 'validFromFloor' | 'invalidAtFloor'>;
export interface SwipeCovenant {
  title: string;
  lifecycle: CovenantLifecycle;
  participants: Pick<CovenantParticipantKnowledge, 'entityId' | 'status'>[];
  signal: string;
  meaning: string;
  expectedResponse: string;
  offeredByEntityId?: string;
  lastOutcome?: Pick<CovenantHistoryEntry, 'outcome' | 'actorId' | 'responderId' | 'floorId'>;
  vetoed: boolean;
}
export type SwipeSimulationItem = Omit<SimulationItemPatch, 'id' | 'source' | 'sourcePath'> & { group: SimulationItemGroup };

export interface SwipeBranchSummary {
  swipeId: number;
  text: string;
  branchPath: SimulationSource[];
  status: FloorDeltaStatus;
  facts: SwipeChange<SwipeFact>[];
  epistemic: SwipeChange<SwipeEdge>[];
  states: SwipeChange<SwipeEdge>[];
  covenants: SwipeChange<SwipeCovenant>[];
  simulation: SwipeChange<SwipeSimulationItem>[];
}

export interface SwipeBranchDiffReport {
  chatId: string;
  floorId: number;
  activeSwipeId?: number;
  branches: SwipeBranchSummary[];
  divergences: Array<'facts' | 'epistemic' | 'states' | 'covenants' | 'simulation'>;
}
