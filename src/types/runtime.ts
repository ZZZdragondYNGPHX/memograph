import type {
  ChapterSummaryNode,
  EntityKind,
  EntityNode,
  EventNode,
  FloorDeltaStatus,
  FloorTimeMark,
  GraphEdge,
  ProjectedGraph,
} from './graph';
import type { RecallSnapshot, TruncationPlan } from './recall';
import type {
  CognitiveStageSnapshot, ContinuityAlert, ContinuityAlertResolution, CovenantAction,
  ProjectedCovenantState, SwipeBranchDiffReport,
} from './covenant';
import type { ProjectedSimulation, SimulationInjectionSnapshot, SimulationMode, SimulationOverrideAction, SimulationSource, TensionReason, TensionState } from './simulation';
import type {
  CleanResult,
  EmbeddingApiPreset,
  LlmApiPreset,
  MemoGraphSettings,
  RerankApiPreset,
  TagCleanRule,
  TagCleanPreset,
} from './settings';

export type WorkbenchTab = 'atlas' | 'chronicle' | 'xray' | 'atelier';
export type WorkbenchDomain = 'memory' | 'simulation' | 'general';
export type MemorySubTab = 'atlas' | 'chronicle' | 'xray' | 'rules';
export type SimulationSubTab = 'sandbox' | 'cast' | 'events' | 'policy' | 'covenants';
export type GeneralSubTab = 'models' | 'compat' | 'storage' | 'logs';

export interface SimulationJobInfo {
  chatId: string; floorId: number; swipeId: number; mode: SimulationMode;
  stage: 'queued' | 'evaluating' | 'calling_llm' | 'saving'; startedAt: number;
}
export interface TensionPreview {
  floorId: number; mode: 'idle' | 'pulse' | 'ripple' | 'epoch';
  tension: TensionState; reasons: TensionReason[]; evaluatedAt: number;
}

export type FloorZone = 'active' | 'bridge' | 'far' | 'hidden';

export interface FloorChronicleItem {
  storyClock?: string;
  timeMark?: FloorTimeMark;
  extractedTimeMark?: FloorTimeMark;
  timeMarkOverridden?: boolean;
  floorId: number;
  swipeId: number;
  role: 'user' | 'assistant';
  speaker: string;
  previewText: string;
  rawText: string;
  isHidden: boolean;
  zone: FloorZone;
  status: FloorDeltaStatus;
  errorMessage?: string;
  entityCount: number;
  eventCount: number;
  edgeCount: number;
  hasMvuData: boolean;
  mvuChangedSinceExtract: boolean;
}

export interface ExtractionJobInfo {
  floorId: number;
  swipeId: number;
  stage: 'queued' | 'waiting_mvu' | 'cleaning' | 'calling_llm' | 'embedding' | 'saving';
  startedAt: number;
}

export interface MemoToast {
  id: string;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
  createdAt: number;
}

export type DevLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type DevLogScope =
  | 'llm'
  | 'embed'
  | 'extract'
  | 'simulation'
  | 'covenant'
  | 'stage'
  | 'recall'
  | 'mvu'
  | 'truncator'
  | 'storage'
  | 'host'
  | 'runtime'
  | 'ui';

export interface DevLogEntry {
  id: string;
  timestamp: number;
  level: DevLogLevel;
  scope: DevLogScope;
  message: string;
  detail?: unknown;
}

export interface StProfileOption {
  id: string;
  name: string;
}

export type ManualOverrideAction =
  | { type: 'set_floor_time_mark'; floorId: number; swipeId: number; mark: FloorTimeMark | null }
  | { type: 'clear_floor_time_override'; floorId: number; swipeId: number }
  | { type: 'patch_entity'; entityId: string; patch: Partial<EntityNode> }
  | { type: 'patch_event'; eventId: string; patch: Partial<EventNode> }
  | { type: 'patch_edge'; edgeId: string; patch: Partial<GraphEdge> }
  | { type: 'delete_entity'; entityId: string }
  | { type: 'delete_event'; eventId: string }
  | { type: 'delete_edge'; edgeId: string }
  | { type: 'merge_entities'; sourceEntityId: string; targetEntityId: string }
  | { type: 'toggle_lock_entity'; entityId: string }
  | { type: 'toggle_lock_event'; eventId: string }
  | { type: 'toggle_lock_edge'; edgeId: string };

export type ManualEditAction = ManualOverrideAction;

export interface MemoGraphRuntimeState {
  initialized: boolean;
  workbenchOpen: boolean;
  activeTab: WorkbenchTab;
  activeDomain: WorkbenchDomain;
  memoryTab: MemorySubTab;
  simulationTab: SimulationSubTab;
  generalTab: GeneralSubTab;
  chatId: string | null;
  characterKey: string | null;
  characterName: string;
  settings: MemoGraphSettings;
  projectedGraph: ProjectedGraph | null;
  projectedSimulation: ProjectedSimulation | null;
  projectedCovenants?: ProjectedCovenantState | null;
  lastStageBriefing?: CognitiveStageSnapshot | null;
  continuityAlerts?: ContinuityAlert[];
  draftedSpeakerName?: string | null;
  lastSimulationInjection: SimulationInjectionSnapshot | null;
  lastTensionPreview: TensionPreview | null;
  simulationJob: SimulationJobInfo | null;
  chapters: ChapterSummaryNode[];
  compactingChapter: boolean;
  chronicle: FloorChronicleItem[];
  truncationPlan: TruncationPlan | null;
  lastRecall: RecallSnapshot | null;
  activeJobs: ExtractionJobInfo[];
  mvuDetected: boolean;
  toasts: MemoToast[];
  devLogs: DevLogEntry[];
}

export interface PresetTestResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
  dimensions?: number;
}

export interface DuplicateEntitySuggestion {
  sourceId: string;
  targetId: string;
  kind: EntityKind;
  score: number;
  reason: string;
}

export interface MemoGraphController {
  generateChapterSummary(floorStart: number, floorEnd: number, options?: { force?: boolean }): Promise<ChapterSummaryNode | null>;
  deleteChapterSummary(chapterId: string): Promise<void>;
  pruneOldSpanVectors(keepRecentFloors?: number): Promise<{ deletedCount: number }>;
  getState(): MemoGraphRuntimeState;
  subscribe(listener: (state: MemoGraphRuntimeState) => void): () => void;

  openWorkbench(target?: WorkbenchTab | WorkbenchDomain): void;
  closeWorkbench(): void;
  setActiveTab(tab: WorkbenchTab): void;
  setActiveDomain(domain: WorkbenchDomain): void;
  setMemoryTab(tab: MemorySubTab): void;
  setSimulationTab(tab: SimulationSubTab): void;
  setGeneralTab(tab: GeneralSubTab): void;
  dismissToast(id: string): void;

  updateSettings(updater: (prev: MemoGraphSettings) => MemoGraphSettings): Promise<void>;
  saveLlmPreset(preset: LlmApiPreset): Promise<void>;
  deleteLlmPreset(presetId: string): Promise<void>;
  saveEmbeddingPreset(preset: EmbeddingApiPreset): Promise<void>;
  deleteEmbeddingPreset(presetId: string): Promise<void>;

  fetchModelsForLlmPreset(preset: LlmApiPreset): Promise<string[]>;
  fetchModelsForEmbeddingPreset(preset: EmbeddingApiPreset): Promise<string[]>;
  testLlmPreset(preset: LlmApiPreset, options?: { useGuard?: boolean }): Promise<PresetTestResult>;
  testEmbeddingPreset(preset: EmbeddingApiPreset): Promise<PresetTestResult>;
  saveRerankPreset(preset: RerankApiPreset): Promise<void>;
  deleteRerankPreset(presetId: string): Promise<void>;
  fetchModelsForRerankPreset(preset: RerankApiPreset): Promise<string[]>;
  testRerankPreset(preset: RerankApiPreset): Promise<PresetTestResult>;
  listStConnectionProfiles(): StProfileOption[];

  previewTagCleaning(rawText: string, rulesOverride?: TagCleanRule[]): CleanResult;
  getEffectiveTagRules(): TagCleanRule[];
  applyTagCleanPreset(preset: TagCleanPreset, scope?: 'global' | 'character'): Promise<void>;
  saveTagCleanPreset(preset: TagCleanPreset): Promise<void>;
  deleteTagCleanPreset(presetId: string): Promise<void>;
  getInkframeTagCleanSyncStatus(): { available: boolean; mode: 'bridge' | 'settings' | 'none' };
  pullTagCleanRulesFromInkframe(scope?: 'global' | 'character'): Promise<{ count: number; mode: 'bridge' | 'settings' }>;
  pushTagCleanRulesToInkframe(scope?: 'global' | 'character'): Promise<{ count: number; mode: 'bridge' | 'settings' }>;

  extractFloor(floorId: number, options?: { force?: boolean }): Promise<void>;
  extractPendingFloors(options?: { floorStart?: number; floorEnd?: number }): Promise<{ processed: number; failed: number; skipped?: number; cancelled?: boolean }>;
  reextractFloor(floorId: number): Promise<void>;
  cancelActiveJobs(): void;
  runSimulationStep(options?: { mode?: 'ripple' | 'epoch'; timeAdvance?: FloorTimeMark; floorId?: number; expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  cancelSimulationJob(): void;
  applySimulationOverride(action: SimulationOverrideAction, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  resetCurrentChatSimulation(): Promise<void>;
  runSimulationInjectionPreview(): Promise<SimulationInjectionSnapshot | null>;
  toggleSimulationForCurrentChat(enabled: boolean): Promise<void>;
  applyCovenantAction?(action: CovenantAction, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  createCovenantFromEvent?(eventId: string): Promise<void>;
  resolveContinuityAlert?(alertId: string, resolution: ContinuityAlertResolution, note?: string, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  resolveContinuityAlerts?(alertIds: string[], resolution: ContinuityAlertResolution, note?: string, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  previewCognitiveStage?(queryOverride?: string): Promise<CognitiveStageSnapshot | null>;
  computeSwipeDiff?(floorId: number): Promise<SwipeBranchDiffReport | null>;
  resetCovenants?(): Promise<void>;

  syncTruncationRegexNow(): Promise<void>;
  runRecallPreview(queryOverride?: string): Promise<RecallSnapshot | null>;

  applyManualEdit(action: ManualEditAction, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  applyManualOverride(action: ManualOverrideAction, options?: { expectedBranch?: ReadonlyArray<SimulationSource> }): Promise<void>;
  getDuplicateEntitySuggestions(): Promise<DuplicateEntitySuggestion[]>;
  jumpToFloor(floorId: number): void;
  exportChatMemoryJson(options?: { includeEmbeddings?: boolean }): Promise<string>;
  exportSeasonHandover(format: 'markdown' | 'world_info'): Promise<string>;
  importChatMemoryJson(jsonText: string, options?: { expectedChatId?: string }): Promise<void>;
  clearLegacyBrowserStorage(): Promise<{ cleared: boolean; migratedChats: number; removedLegacyChats: number; databaseDeleted: boolean }>;

  clearDevLogs(): void;
  exportDevLogsText(): string;
  exportDevLogsJson(): string;
}

export type ChronoWeaveController = MemoGraphController;
export type ChronoWeaveRuntimeState = MemoGraphRuntimeState;
