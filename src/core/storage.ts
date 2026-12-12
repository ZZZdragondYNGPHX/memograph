import { createEmptyManualSimulationOverrides, type SimulationChunkPayload, type SimulationDelta, type SimulationExportSlice, type SimulationInjectionSnapshot, type SimulationMetaPayload, type ManualSimulationOverrides, type SimulationSource } from '../types/simulation';
import { createEmptyManualCovenantOverrides, type CovenantMetaPayload, type ManualCovenantOverrides, type StageDeliveryRecord } from '../types/covenant';
import type { ChapterSummaryNode, DeletedEventRedaction, FloorDelta, GraphExportBundle, ManualGraphOverrides } from '../types/graph';
import { createEmptyManualOverrides } from '../types/graph';
import type { RecallSnapshot } from '../types/recall';
import { devLogger, redactText } from './devLogger';
import { hashChatId } from './hash';
import { alertKnowledgeEdgeId, buildEventRedaction, hasValidAlertKnowledgeId, isAlertKnowledge, isFloorDeltaValid, normalizeEventAtom, removeAddedEdge, resolveSourceEvent, type PathLocked } from './ledger';
import {
  CHAPTER_VECTOR_BUCKET,
  DELTA_BUCKET_SIZE,
  LEGACY_IDB_NAME,
  MemoryFileTransport,
  VECTOR_BUCKET_SIZE,
  decodeVectorChunk,
  deleteLegacyChatsFromIndexedDb,
  deltaChunkFileName,
  encodeVectorChunk,
  listLegacyChatIdsFromIndexedDb,
  manifestFileName,
  manifestServerPath,
  metaFileName,
  covenantMetaFileName,
  simMetaFileName,
  simChunkFileName,
  normalizeServerPath,
  parseManifest,
  readLegacyChatFromIndexedDb,
  toServerPath,
  vectorChunkFileName,
  type ChatMetaPayload,
  type ChatStorageManifest,
  type ChunkCache,
  type DeltaChunkPayload,
  type LegacyMigrationData,
  type LegacyMigrationStats,
  type LocalFileTransport,
  type VectorRecord,
} from './localFileStore';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export { parseManifest };

type SimulationMutator = (current: ManualSimulationOverrides) => ManualSimulationOverrides | void;
type CovenantMutation = ManualCovenantOverrides | void | false;
interface CovenantMutationContext {
  loadDeltas: () => Promise<FloorDelta[]>;
  loadOverrides: () => Promise<ManualGraphOverrides>;
  updateOverrides: (updater: (current: ManualGraphOverrides) => void) => Promise<ManualGraphOverrides>;
}

export interface StoredEmbedding { vector: Float32Array; extractedAt: number }
export interface DeltaStatusUpdate {
  key: string; expectedExtractedAt?: number; expectedStatus?: FloorDelta['status']; expectedProseHash?: string; expectedInputHash?: string;
  status: FloorDelta['status']; invalidateProseHash?: boolean; errorMessage?: string;
  skipIfValidProseHash?: string;
}

interface DeltaSaveOptions {
  skipIfValid?: boolean;
  updateOverrides?: (overrides: ManualGraphOverrides) => void;
}

// Legacy stale statuses can be projected as valid, but remain replaceable on disk.
function hasPublishedDelta(existing: FloorDelta | undefined, proseHash: string | undefined): boolean {
  return !!proseHash && isFloorDeltaValid(existing) && existing.status === 'ok' && existing.proseHash === proseHash;
}

export interface GraphStorageOptions {
  transport?: LocalFileTransport;
  chunkCache?: ChunkCache | null;
  legacyIdbFactory?: IDBFactory | null;
  legacyDbName?: string;
  onChatMigrated?: (chatId: string, stats: LegacyMigrationStats) => void;
}

const embeddingGroups = [['upsertEntities', 'entity'], ['upsertEvents', 'event'], ['evidenceSpans', 'span']] as const;
const vectorKey = (floorId: number, swipeId: number, kind: string, nodeId: string) => `${floorId}::${swipeId}::${kind}::${nodeId}`;
const deltaBucket = (floorId: number): string => String(Math.floor(floorId / DELTA_BUCKET_SIZE));
const vectorBucket = (floorId: number): string => String(Math.floor(floorId / VECTOR_BUCKET_SIZE));
const compareDeltas = (a: FloorDelta, b: FloorDelta): number => a.floorId - b.floorId || a.swipeId - b.swipeId || a.key.localeCompare(b.key);
const compareChapters = (a: { floorStart: number; floorEnd: number; id: string }, b: { floorStart: number; floorEnd: number; id: string }): number =>
  a.floorStart - b.floorStart || a.floorEnd - b.floorEnd || a.id.localeCompare(b.id);
const compareNumericBuckets = (a: string, b: string): number => Number(a) - Number(b);

export function parseDeltaKey(key: string): { chatId: string; floorId: number; swipeId: number } | null {
  const match = /^([\s\S]*)::(\d+)::(\d+)$/.exec(key);
  if (!match) return null;
  const chatId = match[1];
  const floorId = Number(match[2]);
  const swipeId = Number(match[3]);
  if (!chatId || !Number.isSafeInteger(floorId) || !Number.isSafeInteger(swipeId)) return null;
  return { chatId, floorId, swipeId };
}

function splitEmbeddings(delta: FloorDelta): { delta: FloorDelta; embeddings: VectorRecord[] } {
  const cloned = structuredClone(delta);
  const embeddings: VectorRecord[] = [];
  for (const [group, kind] of embeddingGroups) {
    for (const node of cloned[group]) {
      if (node.embedding !== undefined) {
        embeddings.push({
          floorId: cloned.floorId,
          swipeId: cloned.swipeId,
          kind,
          nodeId: node.id,
          extractedAt: cloned.extractedAt,
          vector: new Float32Array(node.embedding),
        });
        delete node.embedding;
      }
    }
  }
  return { delta: cloned, embeddings };
}

function mergeEmbeddings(deltas: FloorDelta[], vectors: ReadonlyMap<string, StoredEmbedding>): FloorDelta[] {
  for (const delta of deltas) {
    for (const [group, kind] of embeddingGroups) {
      for (const node of delta[group]) {
        const record = vectors.get(vectorKey(delta.floorId, delta.swipeId, kind, node.id));
        if (record?.extractedAt === delta.extractedAt) node.embedding = Array.from(record.vector);
      }
    }
  }
  return deltas;
}

function splitChapter(chapter: ChapterSummaryNode): {
  meta: Omit<ChapterSummaryNode, 'embedding'>;
  vector?: VectorRecord;
} {
  const cloned = structuredClone(chapter);
  const { embedding, ...meta } = cloned;
  return {
    meta,
    ...(embedding !== undefined
      ? {
          vector: {
            floorId: meta.floorStart,
            swipeId: meta.floorEnd,
            kind: 'chapter' as const,
            nodeId: meta.id,
            extractedAt: meta.createdAt,
            vector: new Float32Array(embedding),
          },
        }
      : {}),
  };
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error) return reason;
  return new DOMException(typeof reason === 'string' && reason ? reason : '已取消', 'AbortError');
}

function createNonce(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(6, '0');
}

function encodeJsonBytes(value: unknown): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(value));
}

function createEmptyMeta(chatId: string): ChatMetaPayload {
  return {
    version: 2,
    chatId,
    overrides: createEmptyManualOverrides(),
    chapters: [],
    recalls: [],
  };
}

function manifestReferences(manifest: ChatStorageManifest | null): Set<string> {
  return new Set(manifest ? [manifest.metaFile, manifest.simMetaFile, manifest.covenantMetaFile, ...Object.values(manifest.deltaChunks),
    ...Object.values(manifest.vectorChunks), ...Object.values(manifest.simChunks ?? {})].filter((path): path is string => !!path) : []);
}

function parseMetaChunk(bytes: Uint8Array, expectedChatId: string): ChatMetaPayload {
  const parsed = JSON.parse(TEXT_DECODER.decode(bytes)) as Partial<ChatMetaPayload>;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 2 || parsed.chatId !== expectedChatId) {
    throw new Error('本地记忆元数据分片无效');
  }
  return {
    version: 2,
    chatId: parsed.chatId,
    overrides: parsed.overrides ?? createEmptyManualOverrides(),
    chapters: Array.isArray(parsed.chapters) ? parsed.chapters : [],
    recalls: Array.isArray(parsed.recalls) ? parsed.recalls : [],
  };
}

function parseDeltaChunk(bytes: Uint8Array, expectedChatId: string): FloorDelta[] {
  const parsed = JSON.parse(TEXT_DECODER.decode(bytes)) as Partial<DeltaChunkPayload>;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 2 || parsed.chatId !== expectedChatId || !Array.isArray(parsed.deltas)) {
    throw new Error('本地记忆楼层分片无效');
  }
  return parsed.deltas;
}

class ManifestConflictError extends Error {
  constructor() { super('本地记忆 Manifest 版本冲突'); }
}

// Only errors from decoding or validating bytes belong here. Fetch, cache and
// stream failures can also be TypeErrors, even with no useful error message.
class ShardParseError extends Error {}

function isDeterministicShardCorruption(error: unknown): boolean {
  if (!(error instanceof ShardParseError)) return false;
  return error.cause instanceof SyntaxError || error.cause instanceof TypeError
    || /^(?:本地推演|本地默契|推演 |默契|备份 )/.test(error.message);
}

type AffectedSource = (source: SimulationSource) => boolean;
function referencesAffectedSource(value: { source?: SimulationSource; sourcePath?: SimulationSource[] }, affected: AffectedSource): boolean {
  return !!(value.source && affected(value.source) || value.sourcePath?.some(affected));
}

function pruneAddedEdges(overrides: ManualGraphOverrides, deltas: FloorDelta[] = [], affected?: AffectedSource): boolean {
  const removed = new Set<string>();
  for (const edge of Object.values(overrides.addedEdges ?? {})) {
    if (affected ? affected({ floorId: edge.sourceFloor, swipeId: edge.sourceSwipeId }) : isAlertKnowledge(edge)) removed.add(edge.id);
  }
  if (affected && overrides.addedEdges) for (const delta of deltas) for (const alert of delta.continuityAlerts ?? []) {
    if (referencesAffectedSource(alert, affected)) {
      const id = alertKnowledgeEdgeId(alert.id);
      if (overrides.addedEdges[id]) removed.add(id);
    }
  }
  for (const id of removed) delete overrides.addedEdges?.[id];
  if (overrides.alertKnowledgeGrants) {
    overrides.alertKnowledgeGrants = overrides.alertKnowledgeGrants.filter(grant => {
      const edge = grant.edge;
      if (affected && !referencesAffectedSource(grant, affected)
        && (!edge || !affected({ floorId: edge.sourceFloor, swipeId: edge.sourceSwipeId }))) return true;
      removed.add(grant.id);
      return false;
    });
  }
  if (!removed.size) return false;
  // Legacy branches can share an edge ID. Preserve edits while another grant still owns it.
  for (const grant of overrides.alertKnowledgeGrants ?? []) if (grant.active) removed.delete(grant.id);
  for (const id of Object.keys(overrides.addedEdges ?? {})) removed.delete(id);
  for (const id of removed) removeAddedEdge(overrides, id);
  overrides.deletedEdgeIds = overrides.deletedEdgeIds.filter(id => !removed.has(id));
  return true;
}

function pruneSwipeOverrides(overrides: ManualGraphOverrides, deltas: FloorDelta[], floorId: number, affected: AffectedSource): boolean {
  const affectedKey = (key: string) => {
    const [floor, swipe] = key.split(':').map(Number);
    return affected({ floorId: floor, swipeId: swipe });
  };
  let changed = pruneAddedEdges(overrides, deltas, affected);
  for (const key of Object.keys(overrides.floorTimeMarks ?? {})) {
    if (!affectedKey(key)) continue;
    delete overrides.floorTimeMarks![key];
    changed = true;
  }
  if (overrides.deletedEventPaths?.some(affectedKey)) {
    overrides.deletedEventPaths = overrides.deletedEventPaths.filter(key => !affectedKey(key));
    changed = true;
  }

  // Older backups store full locked nodes in patches. Legacy entities have
  // no swipeId, so use the originating Delta only within the snapshot's range.
  const removed = deltas.filter(affected);
  const removedEntities = new Set(removed.flatMap(delta => delta.upsertEntities.map(node => node.id)));
  const pruneLocks = <T extends { locked?: boolean }>(
    snapshots: Record<string, PathLocked<T>> | undefined, patches: Record<string, PathLocked<Partial<T>>>,
    bound: (node: PathLocked<Partial<T>>, id: string) => boolean, removedIds?: Set<string>,
  ) => {
    for (const nodes of [snapshots, patches]) {
      if (!nodes) continue;
      for (const [id, node] of Object.entries(nodes)) {
        if (nodes === patches && !node.locked) {
          // Plain patches often contain only the edited fields. Their keys belong to the original Delta.
          if (!removedIds || (!removedIds.has(id) && !bound(node, id))) continue;
        } else if (!node.lockPath?.some(affected) && !bound(node, id)) continue;
        delete nodes[id];
        changed = true;
      }
    }
  };
  const locks = overrides.lockedSnapshots;
  pruneLocks(locks?.events, overrides.eventPatches, ({ floorId, swipeId }) =>
    floorId !== undefined && swipeId !== undefined && affected({ floorId, swipeId }),
    new Set(removed.flatMap(delta => delta.upsertEvents.map(event => event.id))));
  pruneLocks(locks?.edges, overrides.edgePatches, ({ sourceFloor, sourceSwipeId }) =>
    sourceFloor !== undefined && sourceSwipeId !== undefined && affected({ floorId: sourceFloor, swipeId: sourceSwipeId }),
    new Set(removed.flatMap(delta => delta.upsertEdges.map(edge => edge.id))));
  pruneLocks(locks?.entities, overrides.entityPatches, ({ firstFloor, lastFloor, lockPath }, id) =>
    !lockPath && firstFloor !== undefined && lastFloor !== undefined && firstFloor <= floorId && floorId <= lastFloor
    && (removedEntities.has(id) || ((firstFloor === floorId || lastFloor === floorId) && affected({ floorId, swipeId: 0 }))));
  return changed;
}

// Transport wrappers and independent module instances can share a backend. Coordinate via a
// shared realm lock map plus Web Locks (when available across browser tabs), then retry on conflict.
const CHAT_LOCKS_SYMBOL = Symbol.for('chronoweave.storage.chatLocks');
const chatLocks: Map<string, Promise<void>> =
  ((globalThis as Record<symbol, Map<string, Promise<void>> | undefined>)[CHAT_LOCKS_SYMBOL] ??= new Map());

async function runWithCrossTabLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
  const webLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (webLocks && typeof webLocks.request === 'function') {
    return await webLocks.request(`chronoweave:chat:${hashChatId(chatId)}`, () => fn());
  }
  return await fn();
}

function withChatLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
  const locks = chatLocks;
  const previous = locks.get(chatId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.then(() => current);
  locks.set(chatId, tail);

  return previous.then(() => runWithCrossTabLock(chatId, async () => {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); }
      catch (error) {
        if (!(error instanceof ManifestConflictError) || attempt >= 4) throw error;
      }
    }
  })).finally(() => {
    release();
    if (locks.get(chatId) === tail) locks.delete(chatId);
  });
}

type Validator = (value: unknown) => boolean;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text: Validator = value => typeof value === 'string';
const finite: Validator = value => typeof value === 'number' && Number.isFinite(value);
const floor: Validator = value => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const bool: Validator = value => typeof value === 'boolean';
const strings: Validator = value => Array.isArray(value) && value.every(text);
const deletedEventPaths: Validator = value => Array.isArray(value) && value.every(path => typeof path === 'string' && /^\d+:\d+$/.test(path));
const vector: Validator = value => Array.isArray(value) && value.every(finite);
const oneOf = (...values: string[]): Validator => value => typeof value === 'string' && values.includes(value);
function fields(value: unknown, schema: Record<string, Validator>, required: string[], label: string): void {
  if (!object(value)) throw new Error(`备份 ${label} 必须是对象`);
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`备份 ${label} 缺少 ${key}`);
  for (const [key, entry] of Object.entries(value)) {
    if (!Object.hasOwn(schema, key) || !schema[key](entry)) throw new Error(`备份 ${label}.${key} 格式无效`);
  }
}
const loopSchema = { id: text, description: text, triggerCondition: text, status: oneOf('open', 'resolved', 'broken'), resolvedAtFloor: floor };
const openLoop: Validator = value => { fields(value, loopSchema, ['id', 'description', 'triggerCondition', 'status'], 'openLoop'); return true; };
const retrievalCuesSchema = {
  version: (value: unknown) => value === 1,
  concepts: strings,
  searchAliases: strings,
  implicitCues: strings,
  contextHint: text,
};
const retrievalCues: Validator = value => { fields(value, retrievalCuesSchema, ['version'], 'retrievalCues'); return true; };
const timeMark: Validator = value => {
  fields(value, { days: value => typeof value === 'number' && Number.isInteger(value) && value >= 1, slot: oneOf('晨', '午', '暮', '夜'), jump: text, anchor: text }, [], 'timeMark');
  return true;
};
const floorTimeMarks: Validator = value => {
  if (!object(value)) return false;
  for (const [key, mark] of Object.entries(value)) {
    if (!/^(0|[1-9]\d*):(0|[1-9]\d*)$/.test(key)) throw new Error('备份 floorTimeMarks 楼层/Swipe 键无效');
    if (mark !== null) timeMark(mark);
  }
  return true;
};
const common = { id: text, locked: bool };
const entitySchema = { ...common, name: text, kind: oneOf('character', 'item', 'location', 'faction', 'concept'), aliases: strings, summary: text, firstFloor: floor, lastFloor: floor, embedding: vector };
const eventSchema = { ...common, floorId: floor, swipeId: floor, modality: oneOf('FACT', 'CLAIM', 'BELIEF', 'PLAN'), actorIds: strings, targetIds: strings, atom: text, causalNotes: text, sceneTag: text, verbatimQuotes: strings, openLoop, mvuDiffNotes: strings, mvuDiscrepancy: text, retrievalCues, salience: finite, embedding: vector };
const edgeSchema = { ...common, kind: oneOf('STATE', 'CAUSES', 'ENABLES', 'FULFILLS', 'CONTRADICTS', 'KNOWS', 'UNAWARE_OF', 'MISBELIEVES', 'CONCEALS', 'SYNONYM'), fromId: text, toId: text, label: text, detail: text, validFromFloor: floor, invalidAtFloor: floor, sourceFloor: floor, sourceSwipeId: floor, weight: finite };
const spanSchema = { id: text, floorId: floor, swipeId: floor, role: oneOf('user', 'assistant'), speaker: text, text, entityIds: strings, eventIds: strings, embedding: vector };
const requiredEdgeFields = ['id', 'kind', 'fromId', 'toId', 'label', 'validFromFloor', 'sourceFloor', 'sourceSwipeId', 'weight'];
const records = (schema: Record<string, Validator>, required: string[] = []): Validator => value => {
  if (!object(value)) return false;
  for (const [key, patch] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('备份含非法修正 ID');
    fields(patch, schema, required, `人工修正 ${key}`);
    if (required.includes('id') && (patch as { id: string }).id !== key) throw new Error('备份新增边 ID 与键不匹配');
  }
  return true;
};
export function parseExportBundle(json: string): GraphExportBundle {
  let bundle: unknown;
  try { bundle = JSON.parse(json); }
  catch { throw new Error('备份 JSON 格式无效'); }
  if (!object(bundle) || bundle.version !== 1 || !text(bundle.chatId) || !finite(bundle.exportedAt) || !Array.isArray(bundle.deltas)) throw new Error('无效的 ChronoWeave v1 备份');
  const array: Validator = Array.isArray;
  const nextTurnHooks: Validator = value => { fields(value, { activeEntityIds: strings, cues: strings }, ['activeEntityIds', 'cues'], 'nextTurnHooks'); return true; };
  const deltaSchema = { timeMark, nextTurnHooks, pairedUserProseHash: text, key: text, chatId: text, floorId: floor, swipeId: floor, inputHash: text, proseHash: text, mvuHash: text, extractedAt: finite, status: oneOf('ok', 'pending', 'error', 'stale_mvu', 'stale_edit'), errorMessage: text, upsertEntities: array, upsertEvents: array, upsertEdges: array, evidenceSpans: array, invalidateEdgeIds: array, resolveLoopIds: array,
    upsertCovenants: rows(covenantDraft), covenantUpdates: rows(covenantUpdate), continuityAlerts: rows(continuityAlert) };
  const requiredDeltaFields = Object.keys(deltaSchema).filter(key => !['errorMessage', 'nextTurnHooks', 'pairedUserProseHash', 'timeMark',
    'upsertCovenants', 'covenantUpdates', 'continuityAlerts'].includes(key));
  const seenKeys = new Set<string>();
  for (const value of bundle.deltas) {
    fields(value, deltaSchema, requiredDeltaFields, 'Delta');
    const delta = value as FloorDelta;
    if (delta.chatId !== bundle.chatId || delta.key !== `${bundle.chatId}::${delta.floorId}::${delta.swipeId}`) throw new Error('备份含无效楼层 Delta 标识');
    if (seenKeys.has(delta.key)) throw new Error(`备份含重复楼层 Delta: ${delta.floorId}/${delta.swipeId}`);
    seenKeys.add(delta.key);
    for (const entity of delta.upsertEntities) fields(entity, entitySchema, ['id', 'name', 'kind', 'aliases', 'summary', 'firstFloor', 'lastFloor'], 'EntityNode');
    for (const event of delta.upsertEvents) {
      fields(event, eventSchema, ['id', 'floorId', 'swipeId', 'modality', 'actorIds', 'targetIds', 'atom', 'verbatimQuotes', 'salience'], 'EventNode');
      if (event.floorId !== delta.floorId || event.swipeId !== delta.swipeId) throw new Error('备份 EventNode 楼层不匹配');
    }
    for (const edge of delta.upsertEdges) {
      fields(edge, edgeSchema, requiredEdgeFields, 'GraphEdge');
      if (edge.sourceFloor !== delta.floorId || edge.sourceSwipeId !== delta.swipeId) throw new Error('备份 GraphEdge 楼层不匹配');
    }
    for (const span of delta.evidenceSpans) {
      fields(span, spanSchema, Object.keys(spanSchema).filter(key => key !== 'embedding'), 'EvidenceSpan');
      // Paired user evidence keeps the preceding floor as its citation but
      // belongs to the assistant Delta and its Swipe for storage and vectors.
      const paired = span.role === 'user' && span.floorId === delta.floorId - 1
        && span.id.startsWith(`span_u_${delta.floorId}_${delta.swipeId}_`) && /^span_u_\d+_\d+_\d+$/.test(span.id);
      if ((span.floorId !== delta.floorId && !paired) || span.swipeId !== delta.swipeId) throw new Error('备份 EvidenceSpan 楼层不匹配');
    }
    for (const alert of delta.continuityAlerts ?? []) {
      if (alert.floorId !== delta.floorId || alert.swipeId !== delta.swipeId) throw new Error('备份 ContinuityAlert 楼层不匹配');
    }
    for (const patch of delta.invalidateEdgeIds) fields(patch, { edgeId: text, invalidAtFloor: floor }, ['edgeId', 'invalidAtFloor'], '状态失效记录');
    for (const patch of delta.resolveLoopIds) fields(patch, { eventId: text, status: oneOf('resolved', 'broken'), resolvedAtFloor: floor }, ['eventId', 'status', 'resolvedAtFloor'], '伏笔记录');
  }
  if (bundle.chapters !== undefined) {
    if (!Array.isArray(bundle.chapters)) throw new Error('备份 chapters 必须是数组');
    const schema = { id: text, chatId: text, floorStart: floor, floorEnd: floor, swipeSignature: text, sourceDeltaHash: text, title: text, storyTimeSpan: text, summary: text, keyEntityIds: strings, milestoneEventIds: strings, netStateChanges: strings, status: oneOf('ok', 'stale'), createdAt: finite, embedding: vector };
    const ids = new Set<string>();
    for (const raw of bundle.chapters) {
      fields(raw, schema, Object.keys(schema).filter(key => !['embedding', 'storyTimeSpan'].includes(key)), 'ChapterSummaryNode');
      const chapter = raw as ChapterSummaryNode;
      if (chapter.chatId !== bundle.chatId || chapter.floorStart > chapter.floorEnd || chapter.id !== `CH_${chapter.floorStart}_${chapter.floorEnd}` || ids.has(chapter.id)) throw new Error('备份章节标识或楼层范围无效');
      ids.add(chapter.id);
    }
  }
  const merged: Validator = value => object(value) && Object.entries(value).every(([key, target]) => !['__proto__', 'constructor', 'prototype'].includes(key) && text(target));
  const snapshots: Validator = value => {
    const lockPath: Validator = value => Array.isArray(value) && value.every(path => {
      fields(path, { floorId: floor, swipeId: floor }, ['floorId', 'swipeId'], 'lockPath'); return true;
    }) && new Set(value.map(path => path.floorId)).size === value.length;
    const schema = { entities: records({ ...entitySchema, lockPath }), events: records({ ...eventSchema, lockPath }), edges: records({ ...edgeSchema, lockPath }) };
    fields(value, schema, Object.keys(schema), 'lockedSnapshots');
    for (const [group, nodeSchema] of Object.entries({ entities: entitySchema, events: eventSchema, edges: edgeSchema })) {
      for (const [id, node] of Object.entries((value as Record<string, Record<string, unknown>>)[group])) {
        const required = Object.keys(nodeSchema).filter(key => !['locked', 'embedding', 'causalNotes', 'sceneTag', 'openLoop', 'mvuDiffNotes', 'mvuDiscrepancy', 'retrievalCues', 'detail', 'invalidAtFloor'].includes(key));
        fields(node, { ...nodeSchema, lockPath }, required, `锁定快照 ${id}`);
        if ((node as { id: string; locked?: boolean }).id !== id || (node as { locked?: boolean }).locked !== true) throw new Error('备份锁定快照 ID 或锁定标识无效');
      }
    }
    return true;
  };
  const deletedEventRedactions: Validator = value => Array.isArray(value) && value.every(redaction => {
    fields(redaction, { eventId: text, proseHash: text, floorId: floor, swipeId: floor, atom: text,
      actorIds: strings, targetIds: strings, secretTexts: strings, triggerCondition: text }, [], 'deletedEventRedactions');
    return ['proseHash', 'atom', 'eventId', 'secretTexts'].some(key => Object.hasOwn(redaction, key));
  });
  const alertKnowledgeGrants: Validator = value => Array.isArray(value) && value.every(grant => {
    fields(grant, { id: simId, alertId: simId, active: bool, edge: object, sourcePath: simPaths, createdAt: finite },
      ['id', 'alertId', 'active', 'sourcePath', 'createdAt'], 'alertKnowledgeGrants');
    if (!hasValidAlertKnowledgeId(grant)) return false;
    if (grant.edge === undefined) return !grant.active;
    fields(grant.edge, edgeSchema, requiredEdgeFields, 'alertKnowledgeGrants.edge');
    return grant.edge.id === grant.id;
  });
  const overridesSchema = { floorTimeMarks, lockedSnapshots: snapshots, entityPatches: records(entitySchema), eventPatches: records(eventSchema), edgePatches: records(edgeSchema), addedEdges: records(edgeSchema, requiredEdgeFields), alertKnowledgeGrants, deletedEntityIds: strings, deletedEventIds: strings, deletedEventPaths, deletedEventRedactions, deletedEdgeIds: strings, mergedEntities: merged };
  fields(bundle.manualOverrides, overridesSchema, Object.keys(overridesSchema).filter(key => !['lockedSnapshots', 'floorTimeMarks', 'deletedEventPaths', 'deletedEventRedactions', 'addedEdges', 'alertKnowledgeGrants'].includes(key)), 'manualOverrides');
  if (bundle.simulation !== undefined) validateSimulationSlice(bundle.simulation, bundle.chatId as string);
  if (bundle.covenants !== undefined) {
    fields(bundle.covenants, { overrides: object }, ['overrides'], 'covenants');
    bundle.covenants = { overrides: validateCovenantOverrides((bundle.covenants as Record<string, unknown>).overrides) };
  }
  return bundle as unknown as GraphExportBundle;
}

const simPath: Validator = value => {
  fields(value, { floorId: floor, swipeId: floor, proseHash: v => v === undefined || text(v) }, ['floorId', 'swipeId'], 'simulation.source'); return true;
};
const simPaths: Validator = value => Array.isArray(value) && value.every(simPath) && new Set(value.map(path => path.floorId)).size === value.length;
const simVisibility = oneOf('latent', 'rumor', 'surfaced');
const simId: Validator = value => typeof value === 'string' && !!value.trim() && !['__proto__', 'constructor', 'prototype'].includes(value);
const simItemSchema = {
  id: simId, summary: text, visibility: simVisibility, status: oneOf('active', 'resolved', 'diverged', 'vetoed'),
  involvedEntityIds: strings, sourceEventIds: strings, linkedOpenLoopId: text, requiredStateEdgeIds: strings,
  source: simPath, sourcePath: simPaths, locked: bool, observableSummary: text,
};
const simGroups = {
  npcAgendas: { ...simItemSchema, entityId: text, goal: text, offstage: bool },
  factionStates: { ...simItemSchema, entityId: text, stance: text },
  eventClocks: { ...simItemSchema, title: text, progress: (value: unknown) => finite(value) && (value as number) >= 0 && (value as number) <= 100, triggerCondition: text },
  causalBeats: { ...simItemSchema, causeEventIds: strings },
};
const simItemRequired = ['id', 'summary', 'visibility', 'status', 'involvedEntityIds'];
const simGroupRequired = { npcAgendas: ['entityId', 'goal', 'offstage'], factionStates: ['entityId', 'stance'], eventClocks: ['title', 'progress'], causalBeats: [] };
const simReason: Validator = value => {
  fields(value, { kind: oneOf('causal', 'time', 'resonance', 'seed', 'cooldown', 'routine'), delta: finite, description: text, entityIds: strings }, ['kind', 'delta', 'description'], 'simulation.reason'); return true;
};
const simTension: Validator = value => {
  fields(value, { value: v => finite(v) && (v as number) >= 0 && (v as number) <= 100, lastLlmFloorId: floor, reasons: v => Array.isArray(v) && v.every(simReason) }, ['value', 'reasons'], 'simulation.tension'); return true;
};
const simSeed: Validator = value => {
  fields(value, { id: simId, instruction: text, status: oneOf('pending', 'triggered', 'cancelled'), involvedEntityIds: strings, visibility: simVisibility, source: simPath, sourcePath: simPaths, createdAt: finite }, ['id', 'instruction', 'status', 'involvedEntityIds', 'visibility'], 'simulation.directorSeed'); return true;
};
const simTimeOffset: Validator = value => {
  fields(value, { days: v => floor(v) && (v as number) > 0, slot: oneOf('晨', '午', '暮', '夜'), jump: text, anchor: text, source: simPath, sourcePath: simPaths, createdAt: finite }, ['source', 'sourcePath', 'createdAt'], 'simulation.timeOffset'); return true;
};
function validateSimDelta(value: unknown, chatId: string): asserts value is SimulationDelta {
  fields(value, { key: text, chatId: text, floorId: floor, swipeId: floor, sourcePath: simPaths, ticks: Array.isArray }, ['key', 'chatId', 'floorId', 'swipeId', 'ticks'], 'simulation.delta');
  const delta = value as SimulationDelta;
  if (!chatId || delta.chatId !== chatId || delta.key !== `${chatId}::${delta.floorId}::${delta.swipeId}` || !parseDeltaKey(delta.key)) throw new Error('推演 Delta 归属无效');
  const validPath = (path: SimulationDelta['sourcePath']) => !path || path.every(source => source.floorId <= delta.floorId && (source.floorId !== delta.floorId || source.swipeId === delta.swipeId));
  if (!validPath(delta.sourcePath)) throw new Error('推演 Delta 来源路径无效');
  const groupValidators = Object.fromEntries(Object.entries(simGroups).map(([group, schema]) => [group, (rows: unknown) => {
    if (!Array.isArray(rows)) return false;
    for (const row of rows) fields(row, schema, [...simItemRequired, ...simGroupRequired[group as keyof typeof simGroups]], `simulation.${group}`);
    return true;
  }]));
  const ids = new Set<string>();
  for (const tick of delta.ticks) {
    fields(tick, { id: text, mode: oneOf('pulse', 'ripple', 'epoch'), createdAt: finite, status: oneOf('ok', 'error'), errorMessage: text, sourcePath: simPaths, tension: simTension,
      ...groupValidators, triggeredSeedIds: strings, timeAdvance: timeMark, chronicle: text },
    ['id', 'mode', 'createdAt', 'status', 'tension', ...Object.keys(simGroups), 'triggeredSeedIds'], 'simulation.tick');
    if (!validPath(tick.sourcePath)) throw new Error('推演 tick 来源路径无效');
    if (ids.has(tick.id)) throw new Error('推演 tick ID 重复');
    ids.add(tick.id);
  }
}
function validateSimulationSlice(value: unknown, chatId: string): asserts value is SimulationExportSlice {
  fields(value, { deltas: Array.isArray, overrides: object, injectionSnapshot: v => v === null || object(v) }, ['deltas', 'overrides', 'injectionSnapshot'], 'simulation');
  const slice = value as SimulationExportSlice;
  const seen = new Set<string>();
  for (const delta of slice.deltas) {
    validateSimDelta(delta, chatId);
    if (seen.has(delta.key)) throw new Error('推演 Delta 重复');
    seen.add(delta.key);
  }
  const patchSchema = Object.assign({}, ...Object.values(simGroups));
  const scope = { sourcePath: simPaths, createdAt: finite };
  const target = { ...scope, id: simId, group: oneOf(...Object.keys(simGroups)) };
  const operations = (schema: Record<string, Validator>, required = Object.keys(schema)): Validator => value => {
    if (!Array.isArray(value)) return false;
    for (const op of value) fields(op, schema, required, 'simulation.operation');
    return true;
  };
  const snapshot: Validator = value => {
    fields(value, { ...target, locked: bool, item: object }, [...Object.keys(target), 'locked'], 'simulation.lockedSnapshot');
    const snap = value as { id: string; group: keyof typeof simGroups; locked: boolean; item?: { id: string } };
    if (snap.locked || snap.item !== undefined) {
      fields(snap.item, simGroups[snap.group], [...simItemRequired, ...simGroupRequired[snap.group]], 'simulation.lockedItem');
      if (snap.item?.id !== snap.id) throw new Error('推演锁定快照归属无效');
    }
    return true;
  };
  fields(slice.overrides, {
    deletions: operations(target),
    patches: operations({ ...target, patch: v => { fields(v, patchSchema, [], 'simulation.patch'); return true; } }),
    lockedSnapshots: v => Array.isArray(v) && v.every(snapshot), vetoes: operations({ ...target, vetoed: bool }),
    visibilityOverrides: operations({ ...target, visibility: simVisibility }), seedCancellations: operations({ ...scope, id: simId }),
    directorSeeds: v => Array.isArray(v) && v.every(simSeed), timeOffsets: v => Array.isArray(v) && v.every(simTimeOffset),
  }, ['patches', 'lockedSnapshots', 'vetoes', 'visibilityOverrides', 'directorSeeds', 'seedCancellations', 'timeOffsets'], 'simulation.overrides');
  if (slice.injectionSnapshot !== null) {
    fields(slice.injectionSnapshot, { chatId: v => v === chatId, promptText: text, estimatedTokens: floor, injectedItemIds: strings, suppressedLatentCount: floor }, ['chatId', 'promptText', 'estimatedTokens', 'injectedItemIds', 'suppressedLatentCount'], 'simulation.injectionSnapshot');
  }
}

const rows = (validate: Validator): Validator => value => {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (!validate(item)) return false;
  return true;
};
function covenantObject(label: string, required: Record<string, Validator>, optional: Record<string, Validator> = {}): Validator {
  const schema = { ...required };
  // In-memory records may carry optional properties that JSON omits.
  for (const [key, validate] of Object.entries(optional)) schema[key] = value => value === undefined || validate(value);
  const keys = Object.keys(required);
  return value => { fields(value, schema, keys, `covenants.${label}`); return true; };
}
const covenantIds = rows(simId);
const covenantOutcome = oneOf('initiated', 'answered', 'intercepted', 'missed', 'refused', 'modified', 'learned', 'revoked');
const alertResolution = oneOf('open', 'confirmed_retcon', 'marked_guess', 'dismissed', 'resolved');
const covenantBase = {
  id: simId, title: text, kind: oneOf('secret_signal', 'shared_ritual', 'private_pact', 'taboo_boundary', 'code_phrase'),
  signal: text, meaning: text, expectedResponse: text, triggerContext: text, initiatorIds: covenantIds,
};
const covenantOptions = { sceneCues: strings, cooldownFloors: floor, allowProactiveInitiation: bool };
const covenantEvidence = { requiredStateEdgeIds: covenantIds, originQuote: text };
const covenantDraft = covenantObject('draft', { ...covenantBase, participantIds: covenantIds },
  { ...covenantOptions, ...covenantEvidence, sourceEventId: simId });
const outcomeActors = { actorId: simId, responderId: simId, evidenceEventId: simId };
const covenantUpdate = covenantObject('update', { covenantId: simId, outcome: covenantOutcome }, {
  ...outcomeActors, detail: text, signalText: text, newKnowledgeStatus: oneOf('learned', 'suspected', 'misunderstood', 'revoked'),
});
const continuityAlert = covenantObject('alert', {
  id: simId, kind: oneOf('epistemic_leak', 'canon_contradiction', 'covenant_breach', 'covenant_missed', 'timeline_paradox'),
  severity: oneOf('high', 'medium', 'low'), floorId: floor, swipeId: floor, title: text, summary: text, evidence: text,
  involvedEntityIds: covenantIds, relatedEventIds: covenantIds, resolution: alertResolution, createdAt: finite,
}, { epistemicMatch: oneOf('direct', 'overlap'), relatedEdgeIds: covenantIds, relatedCovenantId: simId, resolutionNote: text, sourcePath: simPaths, resolvedAt: finite });
const covenantParticipant = covenantObject('participant', {
  entityId: simId, status: oneOf('originator', 'learned', 'suspected', 'misunderstood', 'revoked'), acquiredAtFloor: floor,
}, { acquiredAtSwipeId: floor, sourceEventId: simId, detail: text, sourcePath: simPaths });
const covenantHistory = covenantObject('history', {
  id: simId, floorId: floor, swipeId: floor, outcome: covenantOutcome, note: text, createdAt: finite,
}, { ...outcomeActors, sourcePath: simPaths, signalBefore: text });
const covenantOffer = covenantObject('pendingOffer', {
  offeredAtFloor: floor, offeredAtSwipeId: floor, offeredByEntityId: simId, signalText: text, expiresAfterFloors: floor,
}, { sourcePath: simPaths });
const covenantRequired = {
  ...covenantBase, ...covenantOptions, participants: rows(covenantParticipant), history: rows(covenantHistory),
  lifecycle: oneOf('dormant', 'armed', 'awaiting_response', 'answered', 'intercepted', 'missed', 'broken', 'retired'),
  sourceEventIds: covenantIds, createdAt: finite, updatedAt: finite,
};
const covenantOptional = {
  ...covenantEvidence, pendingOffer: covenantOffer, lastTriggeredFloor: floor, source: simPath, sourcePath: simPaths, locked: bool, vetoed: bool,
};
const covenantRecord = covenantObject('record', covenantRequired, covenantOptional);
const covenantPatch = covenantObject('patch', {}, { ...covenantRequired, ...covenantOptional });
const stageDelivery = covenantObject('delivery', {
  id: simId, floorId: floor, swipeId: floor, injectedWorldItemIds: covenantIds, perspectiveMode: oneOf('omniscient', 'character'),
  perspectiveEntityIds: covenantIds, createdAt: finite,
}, { speakerEntityId: simId, injectedCovenantId: simId, sourcePath: simPaths,
  covenantMode: oneOf('initiate', 'respond', 'intercept', 'aftermath_intercepted', 'aftermath_missed') });
const covenantScope = { sourcePath: simPaths, createdAt: finite };
const covenantTarget = { ...covenantScope, id: simId };
const covenantOverridesSchema = {
  creations: rows(covenantRecord),
  patches: rows(covenantObject('patches', { ...covenantTarget, patch: covenantPatch })),
  deletions: rows(covenantObject('deletions', covenantTarget)),
  locks: rows(covenantObject('locks', { ...covenantTarget, locked: bool }, { snapshot: covenantRecord })),
  vetoes: rows(covenantObject('vetoes', { ...covenantTarget, vetoed: bool })),
  participantUpdates: rows(covenantObject('participantUpdates', { ...covenantScope, covenantId: simId, participant: covenantParticipant })),
  outcomeOverrides: rows(covenantObject('outcomeOverrides', { ...covenantScope, covenantId: simId, entry: covenantHistory })),
  alertResolutions: rows(covenantObject('alertResolutions', { ...covenantScope, alertId: simId, resolution: alertResolution }, { note: text })),
  deliveries: rows(stageDelivery),
} satisfies Record<keyof ManualCovenantOverrides, Validator>;

function validateCovenantOverrides(value: unknown): ManualCovenantOverrides {
  if (!object(value) || Object.prototype.toString.call(value) !== '[object Object]') throw new Error('默契覆盖必须是对象');
  fields(value, covenantOverridesSchema, [], 'covenants.overrides');
  const overrides = { ...createEmptyManualCovenantOverrides(), ...value };
  for (const lock of overrides.locks) {
    if (lock.snapshot && lock.snapshot.id !== lock.id) throw new Error('默契锁定快照归属无效');
  }
  return overrides;
}

interface CommitPlan {
  chatId: string;
  baseManifest: ChatStorageManifest | null;
  nextMeta?: ChatMetaPayload;
  nextSimMeta?: SimulationMetaPayload;
  nextCovenantMeta?: CovenantMetaPayload;
  dirtySimBuckets?: Map<string, SimulationDelta[] | null>;
  dirtyDeltaBuckets?: Map<string, FloorDelta[] | null>;
  dirtyVectorBuckets?: Map<string, VectorRecord[] | null>;
  replaceAll?: boolean;
  signal?: AbortSignal;
  shouldAbort?: () => boolean;
  shouldProceed?: () => boolean;
}

export class GraphStorage {
  readonly transport: LocalFileTransport;
  private readonly chunkCache: ChunkCache | null;
  private readonly legacyIdbFactory: IDBFactory | null;
  private readonly legacyDbName: string;
  private readonly onChatMigrated?: (chatId: string, stats: LegacyMigrationStats) => void;
  private readonly migrationChecked = new Set<string>();
  private readonly recallChatMap = new Map<string, string>();

  constructor(options: GraphStorageOptions = {}) {
    this.transport = options.transport ?? new MemoryFileTransport();
    this.chunkCache = options.chunkCache ?? null;
    this.legacyIdbFactory = options.legacyIdbFactory ?? null;
    this.legacyDbName = options.legacyDbName ?? LEGACY_IDB_NAME;
    this.onChatMigrated = options.onChatMigrated;
  }

  private async readManifestUnlocked(chatId: string, signal?: AbortSignal): Promise<ChatStorageManifest | null> {
    const path = manifestServerPath(hashChatId(chatId));
    // Manifest is mutable and MUST NEVER be read from or stored in IndexedDbChunkCache.
    const bytes = await this.transport.readBytes(path, { noCache: true, signal });
    if (!bytes) return null;
    return parseManifest(bytes, chatId);
  }

  private async ensureManifestUnlocked(
    chatId: string, signal?: AbortSignal, prepareMigration?: (data: LegacyMigrationData) => void,
  ): Promise<ChatStorageManifest | null> {
    const existing = await this.readManifestUnlocked(chatId, signal);
    if (existing) {
      this.migrationChecked.add(chatId);
      return existing;
    }
    if (this.migrationChecked.has(chatId) || !this.legacyIdbFactory) {
      return null;
    }
    const legacyResult = await readLegacyChatFromIndexedDb(chatId, this.legacyIdbFactory, this.legacyDbName);
    if (legacyResult.status === 'error') {
      // Transient IDB error: do NOT mark migrationChecked so next access can retry cleanly.
      return null;
    }
    if (legacyResult.status === 'empty') {
      this.migrationChecked.add(chatId);
      return null;
    }
    const legacy = legacyResult.data;
    prepareMigration?.(legacy);
    const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>();
    for (const delta of legacy.deltas) {
      const bucket = deltaBucket(delta.floorId);
      const list = dirtyDeltaBuckets.get(bucket) ?? [];
      list.push(delta);
      dirtyDeltaBuckets.set(bucket, list);
    }
    for (const list of dirtyDeltaBuckets.values()) list?.sort(compareDeltas);

    const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
    for (const vec of legacy.vectors) {
      const bucket = vec.kind === 'chapter' ? CHAPTER_VECTOR_BUCKET : vectorBucket(vec.floorId);
      const list = dirtyVectorBuckets.get(bucket) ?? [];
      list.push(vec);
      dirtyVectorBuckets.set(bucket, list);
    }
    const hasMeta = legacy.stats.hasOverrides || legacy.chapters.length > 0 || legacy.recalls.length > 0;
    const committed = await this.commitChatChangesUnlocked({
      chatId,
      baseManifest: null,
      replaceAll: true,
      ...(hasMeta
        ? {
            nextMeta: {
              version: 2,
              chatId,
              overrides: legacy.overrides,
              chapters: legacy.chapters,
              recalls: legacy.recalls,
            },
          }
        : {}),
      dirtyDeltaBuckets,
      dirtyVectorBuckets,
      signal,
    });
    if (committed) {
      for (const recall of legacy.recalls) this.recallChatMap.set(recall.id, chatId);
      try {
        this.onChatMigrated?.(chatId, legacy.stats);
      } catch (error) {
        devLogger.log('warn', 'storage', '迁移通知回调失败', error);
      }
    }
    return committed;
  }

  private async readChunkParsedUnlocked<T>(
    path: string,
    parse: (bytes: Uint8Array) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    const normalized = normalizeServerPath(path);
    signal?.throwIfAborted();
    if (this.chunkCache) {
      const cached = await this.chunkCache.get(normalized);
      if (cached) {
        try {
          return parse(cached);
        } catch {
          await this.chunkCache.delete(normalized);
        }
      }
    }
    const bytes = await this.transport.readBytes(normalized, { signal });
    if (!bytes) {
      throw new Error(`本地记忆分片丢失: ${normalized}`);
    }
    let parsed: T;
    try {
      parsed = parse(bytes);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new ShardParseError(error.message, { cause: error });
    }
    if (this.chunkCache) {
      await this.chunkCache.set(normalized, bytes);
    }
    return parsed;
  }

  private async readMetaUnlocked(chatId: string, manifest: ChatStorageManifest | null, signal?: AbortSignal): Promise<ChatMetaPayload> {
    if (!manifest?.metaFile) return createEmptyMeta(chatId);
    return this.readChunkParsedUnlocked(manifest.metaFile, bytes => parseMetaChunk(bytes, chatId), signal);
  }

  private async readDeltaBucketUnlocked(
    chatId: string,
    manifest: ChatStorageManifest | null,
    bucket: string,
    signal?: AbortSignal,
  ): Promise<FloorDelta[]> {
    const path = manifest?.deltaChunks[bucket];
    if (!path) return [];
    return this.readChunkParsedUnlocked(path, bytes => parseDeltaChunk(bytes, chatId), signal);
  }

  private async readAllDeltasUnlocked(
    chatId: string,
    manifest: ChatStorageManifest | null,
    signal?: AbortSignal,
  ): Promise<FloorDelta[]> {
    if (!manifest) return [];
    const buckets = Object.keys(manifest.deltaChunks).sort(compareNumericBuckets);
    if (!buckets.length) return [];
    const chunks = await Promise.all(
      buckets.map(bucket => this.readDeltaBucketUnlocked(chatId, manifest, bucket, signal)),
    );
    return chunks.flat().sort(compareDeltas);
  }

  private async readVectorBucketUnlocked(
    manifest: ChatStorageManifest | null,
    bucket: string,
    signal?: AbortSignal,
  ): Promise<VectorRecord[]> {
    const path = manifest?.vectorChunks[bucket];
    if (!path) return [];
    return this.readChunkParsedUnlocked(path, decodeVectorChunk, signal);
  }

  private async bestEffortDeleteFile(path: string, evictCache: boolean): Promise<void> {
    if (evictCache && this.chunkCache) {
      await this.chunkCache.delete(path);
    }
    try {
      await this.transport.deleteFile(path);
    } catch (error) {
      devLogger.log('warn', 'storage', `清理旧本地分片失败: ${path}`, error);
    }
  }

  private async commitChatChangesUnlocked(plan: CommitPlan): Promise<ChatStorageManifest | null> {
    plan.signal?.throwIfAborted();
    if (plan.shouldAbort?.()) throw createAbortError();
    if (plan.shouldProceed && !plan.shouldProceed()) return null;

    const chatHash = hashChatId(plan.chatId);
    const nextRevision = (plan.baseManifest?.revision ?? 0) + 1;
    const nonce = createNonce();

    const nextManifest: ChatStorageManifest = {
      version: 2,
      chatId: plan.chatId,
      revision: nextRevision,
      updatedAt: Date.now(),
      metaFile: plan.replaceAll ? null : (plan.baseManifest?.metaFile ?? null),
      deltaChunks: plan.replaceAll ? {} : { ...(plan.baseManifest?.deltaChunks ?? {}) },
      vectorChunks: plan.replaceAll ? {} : { ...(plan.baseManifest?.vectorChunks ?? {}) },
      simMetaFile: plan.replaceAll ? null : (plan.baseManifest?.simMetaFile ?? null),
      simChunks: plan.replaceAll ? {} : { ...(plan.baseManifest?.simChunks ?? {}) },
      covenantMetaFile: plan.replaceAll ? undefined : plan.baseManifest?.covenantMetaFile,
    };

    const stagedUploads: Array<{
      fileName: string;
      bytes: Uint8Array;
      apply: (serverPath: string) => void;
    }> = [];

    if (plan.nextMeta !== undefined) {
      stagedUploads.push({
        fileName: metaFileName(chatHash, nextRevision, nonce),
        bytes: encodeJsonBytes(plan.nextMeta),
        apply: serverPath => { nextManifest.metaFile = serverPath; },
      });
    }

    if (plan.nextSimMeta !== undefined) {
      stagedUploads.push({ fileName: simMetaFileName(chatHash, nextRevision, nonce), bytes: encodeJsonBytes(plan.nextSimMeta),
        apply: path => { nextManifest.simMetaFile = path; } });
    }
    if (plan.nextCovenantMeta !== undefined) {
      stagedUploads.push({ fileName: covenantMetaFileName(chatHash, nextRevision, nonce), bytes: encodeJsonBytes(plan.nextCovenantMeta),
        apply: path => { nextManifest.covenantMetaFile = path; } });
    }
    for (const [bucket, deltas] of plan.dirtySimBuckets ?? []) {
      if (!deltas?.length) delete nextManifest.simChunks![bucket];
      else {
        const payload: SimulationChunkPayload = { version: 2, chatId: plan.chatId, bucket: Number(bucket), deltas };
        stagedUploads.push({ fileName: simChunkFileName(chatHash, bucket, nextRevision, nonce), bytes: encodeJsonBytes(payload),
          apply: path => { nextManifest.simChunks![bucket] = path; } });
      }
    }

    if (plan.dirtyDeltaBuckets) {
      for (const [bucket, deltas] of plan.dirtyDeltaBuckets) {
        if (!deltas || deltas.length === 0) {
          delete nextManifest.deltaChunks[bucket];
        } else {
          const payload: DeltaChunkPayload = {
            version: 2,
            chatId: plan.chatId,
            bucket: Number(bucket),
            deltas,
          };
          stagedUploads.push({
            fileName: deltaChunkFileName(chatHash, bucket, nextRevision, nonce),
            bytes: encodeJsonBytes(payload),
            apply: serverPath => { nextManifest.deltaChunks[bucket] = serverPath; },
          });
        }
      }
    }

    if (plan.dirtyVectorBuckets) {
      for (const [bucket, records] of plan.dirtyVectorBuckets) {
        if (!records || records.length === 0) {
          delete nextManifest.vectorChunks[bucket];
        } else {
          stagedUploads.push({
            fileName: vectorChunkFileName(chatHash, bucket, nextRevision, nonce),
            bytes: encodeVectorChunk(records),
            apply: serverPath => { nextManifest.vectorChunks[bucket] = serverPath; },
          });
        }
      }
    }

    const attemptedPaths = new Set<string>();
    const uploadedForCache: Array<{ path: string; bytes: Uint8Array }> = [];
    const cleanupStaged = async (referenced = new Set<string>()) => {
      if (!attemptedPaths.size) return;
      await Promise.all([...attemptedPaths].filter(path => !referenced.has(path)).map(path => this.bestEffortDeleteFile(path, false)));
    };

    let manifestWriteAttempted = false;
    try {
      if (stagedUploads.length) {
        const results = await Promise.allSettled(stagedUploads.map(async item => {
          const expectedPath = toServerPath(item.fileName);
          attemptedPaths.add(expectedPath);
          const serverPath = await this.transport.writeBytes(item.fileName, item.bytes, plan.signal);
          attemptedPaths.add(serverPath);
          item.apply(serverPath);
          uploadedForCache.push({ path: serverPath, bytes: item.bytes });
        }));
        const firstRejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (firstRejected) throw firstRejected.reason;
      }

      if (plan.signal?.aborted) throw createAbortError(plan.signal.reason);
      if (plan.shouldAbort?.()) throw createAbortError();
      if (plan.shouldProceed && !plan.shouldProceed()) {
        await cleanupStaged();
        return null;
      }

      const latest = await this.readManifestUnlocked(plan.chatId, plan.signal);
      if ((latest?.revision ?? 0) !== (plan.baseManifest?.revision ?? 0)) throw new ManifestConflictError();
      if (plan.signal?.aborted) throw createAbortError(plan.signal.reason);
      if (plan.shouldAbort?.()) throw createAbortError();
      if (plan.shouldProceed && !plan.shouldProceed()) {
        await cleanupStaged();
        return null;
      }

      // Single atomic commit point: overwrite manifest without abort signal so a server-committed
      // manifest can never have its newly referenced chunks deleted by a client-side race.
      manifestWriteAttempted = true;
      await this.transport.writeBytes(manifestFileName(chatHash), encodeJsonBytes(nextManifest));
    } catch (error) {
      if (manifestWriteAttempted) {
        // A lost response can follow a successful write. Only collect proven-unreferenced files;
        // if our own manifest landed, also collect obsolete chunks replaced by this commit.
        try {
          const persisted = await this.readManifestUnlocked(plan.chatId);
          const activeRefs = manifestReferences(persisted);
          await cleanupStaged(activeRefs);
          if (persisted && plan.baseManifest && persisted.revision === nextManifest.revision && persisted.updatedAt === nextManifest.updatedAt) {
            const obsolete = [...manifestReferences(plan.baseManifest)].filter(path => !activeRefs.has(path));
            if (obsolete.length) await Promise.all(obsolete.map(path => this.bestEffortDeleteFile(path, true)));
          }
        } catch { /* The commit outcome is unknown; retaining orphan chunks is safe. */ }
      } else await cleanupStaged();
      throw error;
    }

    this.migrationChecked.add(plan.chatId);

    if (this.chunkCache && uploadedForCache.length) {
      await Promise.all(uploadedForCache.map(({ path, bytes }) => this.chunkCache!.set(path, bytes)));
    }

    if (plan.baseManifest) {
      const referenced = manifestReferences(nextManifest);
      const obsolete = [...manifestReferences(plan.baseManifest)].filter(path => !referenced.has(path));
      if (obsolete.length) {
        await Promise.all(obsolete.map(path => this.bestEffortDeleteFile(path, true)));
      }
    }

    return nextManifest;
  }

  private async readSimBucketUnlocked(chatId: string, manifest: ChatStorageManifest | null, bucket: string, signal?: AbortSignal): Promise<SimulationDelta[]> {
    const path = manifest?.simChunks?.[bucket];
    if (!path) return [];
    return this.readChunkParsedUnlocked(path, bytes => {
      const payload = JSON.parse(TEXT_DECODER.decode(bytes)) as SimulationChunkPayload;
      if (payload.version !== 2 || payload.chatId !== chatId || payload.bucket !== Number(bucket) || !Array.isArray(payload.deltas)) throw new Error('本地推演分片无效');
      for (const delta of payload.deltas) {
        validateSimDelta(delta, chatId);
        if (deltaBucket(delta.floorId) !== bucket) throw new Error('本地推演分片楼层无效');
      }
      return payload.deltas;
    }, signal);
  }
  private async readSimulationMetaUnlocked(chatId: string, manifest: ChatStorageManifest | null, signal?: AbortSignal): Promise<SimulationMetaPayload> {
    if (manifest?.simMetaFile) {
      const meta = await this.readChunkParsedUnlocked(manifest.simMetaFile, bytes => {
        const value = JSON.parse(TEXT_DECODER.decode(bytes)) as SimulationMetaPayload;
        if (value.version !== 2 || value.chatId !== chatId) throw new Error('本地推演元数据无效');
        validateSimulationSlice({ deltas: [], overrides: value.overrides, injectionSnapshot: value.injectionSnapshot }, chatId);
        return value;
      }, signal);
      return meta;
    }
    return { version: 2, chatId, overrides: createEmptyManualSimulationOverrides(), injectionSnapshot: null };
  }
  private async readSimulationUnlocked(chatId: string, manifest: ChatStorageManifest | null): Promise<SimulationExportSlice> {
    const { overrides, injectionSnapshot } = await this.readSimulationMetaUnlocked(chatId, manifest);
    const buckets = Object.keys(manifest?.simChunks ?? {}).sort(compareNumericBuckets);
    const deltas = (await Promise.all(buckets.map(bucket => this.readSimBucketUnlocked(chatId, manifest, bucket)))).flat().sort((a, b) => a.floorId - b.floorId || a.swipeId - b.swipeId);
    return { deltas, overrides, injectionSnapshot };
  }
  async loadSimulation(chatId: string): Promise<SimulationExportSlice> {
    return withChatLock(chatId, async () => this.readSimulationUnlocked(chatId, await this.ensureManifestUnlocked(chatId)));
  }
  async putSimulationDelta(delta: SimulationDelta, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<boolean> {
    validateSimDelta(delta, delta.chatId);
    delta = structuredClone(delta);
    return await withChatLock(delta.chatId, async () => {
      signal?.throwIfAborted();
      if (shouldProceed && !shouldProceed()) return false;
      const manifest = await this.ensureManifestUnlocked(delta.chatId, signal), bucket = deltaBucket(delta.floorId);
      const existing = await this.readSimBucketUnlocked(delta.chatId, manifest, bucket, signal);
      const previous = existing.find(item => item.key === delta.key);
      const pathChanged = JSON.stringify(previous?.sourcePath) !== JSON.stringify(delta.sourcePath);
      const ticks = new Map((previous?.ticks ?? []).map(tick => [tick.id, { ...tick,
        ...(!tick.sourcePath && pathChanged ? { sourcePath: previous?.sourcePath ?? [{ floorId: delta.floorId, swipeId: delta.swipeId }] } : {}) }]));
      for (const tick of delta.ticks) ticks.set(tick.id, tick);
      const merged = { ...delta, ticks: [...ticks.values()].sort((a, b) => a.createdAt - b.createdAt) };
      const deltas = [...existing.filter(item => item.key !== delta.key), merged].sort((a, b) => a.floorId - b.floorId || a.swipeId - b.swipeId);
      const committed = await this.commitChatChangesUnlocked({ chatId: delta.chatId, baseManifest: manifest, dirtySimBuckets: new Map([[bucket, deltas]]), signal, shouldProceed });
      return committed !== null;
    });
  }
  /** A revision conflict reruns the mutator with the latest persisted overrides. */
  mutateSimulationOverrides(chatId: string, mutator: SimulationMutator, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<ManualSimulationOverrides> {
    return this.saveSimulationOverrides(chatId, mutator, signal, shouldProceed);
  }
  saveSimulationOverrides(chatId: string, value: ManualSimulationOverrides, signal?: AbortSignal): Promise<void>;
  saveSimulationOverrides(chatId: string, value: SimulationMutator, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<ManualSimulationOverrides>;
  async saveSimulationOverrides(chatId: string, value: ManualSimulationOverrides | SimulationMutator, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<ManualSimulationOverrides | void> {
    if (typeof value !== 'function') validateSimulationSlice({ deltas: [], overrides: value, injectionSnapshot: null }, chatId);
    const change = typeof value === 'function' ? value : structuredClone(value);
    return withChatLock(chatId, async () => {
      signal?.throwIfAborted();
      const manifest = await this.ensureManifestUnlocked(chatId, signal);
      const { overrides: current, injectionSnapshot } = await this.readSimulationMetaUnlocked(chatId, manifest, signal);
      signal?.throwIfAborted();
      if (shouldProceed && !shouldProceed()) return current;
      let overrides: ManualSimulationOverrides;
      if (typeof change === 'function') {
        const draft = shouldProceed ? structuredClone(current) : current;
        const result = change(draft);
        overrides = result === undefined ? draft : result;
        validateSimulationSlice({ deltas: [], overrides, injectionSnapshot }, chatId);
        overrides = structuredClone(overrides);
      } else overrides = change;
      const committed = await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest,
        nextSimMeta: { version: 2, chatId, overrides, injectionSnapshot }, signal, shouldProceed });
      if (typeof change === 'function') return committed ? overrides : current;
    });
  }
  async saveSimulationInjectionSnapshot(snapshot: SimulationInjectionSnapshot, signal?: AbortSignal): Promise<void> {
    validateSimulationSlice({ deltas: [], overrides: createEmptyManualSimulationOverrides(), injectionSnapshot: snapshot }, snapshot.chatId);
    snapshot = structuredClone(snapshot);
    await withChatLock(snapshot.chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(snapshot.chatId, signal);
      const existing = await this.readSimulationMetaUnlocked(snapshot.chatId, manifest, signal);
      await this.commitChatChangesUnlocked({ chatId: snapshot.chatId, baseManifest: manifest, nextSimMeta: { version: 2, chatId: snapshot.chatId, overrides: existing.overrides, injectionSnapshot: structuredClone(snapshot) }, signal });
    });
  }
  async resetSimulation(chatId: string, signal?: AbortSignal): Promise<void> {
    await withChatLock(chatId, async () => {
      const manifest = await this.readManifestUnlocked(chatId, signal);
      if (!manifest || (!manifest.simMetaFile && !Object.keys(manifest.simChunks ?? {}).length)) return;
      const dirtySimBuckets = new Map<string, SimulationDelta[] | null>(Object.keys(manifest.simChunks ?? {}).map(bucket => [bucket, null]));
      await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest, dirtySimBuckets,
        nextSimMeta: { version: 2, chatId, overrides: createEmptyManualSimulationOverrides(), injectionSnapshot: null }, signal });
    });
  }
  private async simulationInvalidationPlanUnlocked(
    chatId: string, affected: AffectedSource, manifest: ChatStorageManifest | null, mode: 'strict' | 'floor' | 'swipe' = 'strict', signal?: AbortSignal,
  ): Promise<Pick<CommitPlan, 'nextSimMeta' | 'dirtySimBuckets'> | null> {
    if (!manifest?.simMetaFile && !Object.keys(manifest?.simChunks ?? {}).length) return null;
    const dirtySimBuckets = new Map<string, SimulationDelta[] | null>();
    const groups = Object.keys(simGroups) as Array<keyof typeof simGroups>;
    for (const bucket of Object.keys(manifest?.simChunks ?? {})) {
      let entries: SimulationDelta[];
      try {
        entries = await this.readSimBucketUnlocked(chatId, manifest, bucket, signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (mode === 'strict') throw error;
        if (isDeterministicShardCorruption(error)) {
          devLogger.log('warn', 'simulation', `推演分片损坏，隔离分片 ${bucket}`, error);
          dirtySimBuckets.set(bucket, null);
        } else if (mode === 'swipe') throw error;
        else devLogger.log('warn', 'simulation', `推演分片读取失败，保留原分片 ${bucket}`, error);
        continue;
      }
      const kept: SimulationDelta[] = [];
      for (const delta of entries) {
        if (affected(delta)) continue;
        // A later floor can contain ticks from multiple branches. Its path is
        // only the fallback for ticks written without their own path.
        const dropPath = delta.sourcePath?.some(affected);
        const ticks = delta.ticks.filter(tick => {
          if (tick.sourcePath?.some(affected) ?? dropPath) return false;
          return !groups.some(group => tick[group].some(item => referencesAffectedSource(item, affected)));
        });
        if (!dropPath && ticks.length === delta.ticks.length) kept.push(delta);
        else if (ticks.length) kept.push({ ...delta, sourcePath: dropPath ? undefined : delta.sourcePath, ticks });
      }
      if (kept.length !== entries.length || kept.some((entry, i) => entry !== entries[i])) dirtySimBuckets.set(bucket, kept);
    }
    const chunks = dirtySimBuckets.size ? { dirtySimBuckets } : null;
    if (!manifest?.simMetaFile) return chunks;
    let meta: SimulationMetaPayload;
    try {
      meta = await this.readSimulationMetaUnlocked(chatId, manifest, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (mode === 'strict') throw error;
      if (!isDeterministicShardCorruption(error)) {
        if (mode === 'swipe') throw error;
        devLogger.log('warn', 'simulation', '推演元数据读取失败，保留原分片', error);
        return chunks;
      }
      devLogger.log('warn', 'simulation', '推演元数据损坏，重置为空覆盖', error);
      return { ...chunks, nextSimMeta: { version: 2, chatId, overrides: createEmptyManualSimulationOverrides(), injectionSnapshot: null } };
    }
    let changed = meta.injectionSnapshot !== null;
    for (const key of Object.keys(meta.overrides) as Array<keyof ManualSimulationOverrides>) {
      const entries = meta.overrides[key];
      if (!entries) continue;
      const kept = entries.filter(op => !referencesAffectedSource(op, affected)
        && !('item' in op && op.item && referencesAffectedSource(op.item, affected))
        && !('patch' in op && referencesAffectedSource(op.patch, affected)));
      if (kept.length === entries.length) continue;
      Object.assign(meta.overrides, { [key]: kept });
      changed = true;
    }
    return changed ? { ...chunks, nextSimMeta: { ...meta, injectionSnapshot: null } } : chunks;
  }
  async invalidateSimulationDeltasFromFloor(chatId: string, fromFloorId: number): Promise<string[]> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      const plan = await this.simulationInvalidationPlanUnlocked(chatId, source => source.floorId >= fromFloorId, manifest);
      if (!plan) return [];
      const before = (await this.readSimulationUnlocked(chatId, manifest)).deltas;
      const removed = before.filter(delta => plan.dirtySimBuckets?.has(deltaBucket(delta.floorId)) && !plan.dirtySimBuckets.get(deltaBucket(delta.floorId))?.some(item => item.key === delta.key)).map(delta => delta.key);
      await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest, ...plan }); return removed;
    });
  }
  private async readCovenantMetaUnlocked(chatId: string, manifest: ChatStorageManifest | null, signal?: AbortSignal): Promise<CovenantMetaPayload> {
    if (!manifest?.covenantMetaFile) return { version: 2, chatId, overrides: createEmptyManualCovenantOverrides() };
    return this.readChunkParsedUnlocked(manifest.covenantMetaFile, bytes => {
      const meta: unknown = JSON.parse(TEXT_DECODER.decode(bytes));
      if (!object(meta) || meta.version !== 2 || meta.chatId !== chatId) throw new Error('本地默契元数据无效');
      return { version: 2, chatId, overrides: validateCovenantOverrides(meta.overrides) };
    }, signal);
  }
  async loadCovenantOverrides(chatId: string): Promise<ManualCovenantOverrides> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      return (await this.readCovenantMetaUnlocked(chatId, manifest)).overrides;
    });
  }
  async saveCovenantOverrides(chatId: string, overrides: ManualCovenantOverrides, signal?: AbortSignal): Promise<void> {
    overrides = structuredClone(validateCovenantOverrides(overrides));
    await withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId, signal);
      await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest, nextCovenantMeta: { version: 2, chatId, overrides }, signal });
    });
  }
  /** A revision conflict reruns the mutator. Returning false skips the write. */
  async mutateCovenantOverrides(
    chatId: string,
    mutator: (current: ManualCovenantOverrides, context: CovenantMutationContext) => CovenantMutation | Promise<CovenantMutation>,
    signal?: AbortSignal,
    shouldProceed?: () => boolean,
  ): Promise<ManualCovenantOverrides> {
    return withChatLock(chatId, async () => {
      signal?.throwIfAborted();
      const manifest = await this.ensureManifestUnlocked(chatId, signal);
      const meta = await this.readCovenantMetaUnlocked(chatId, manifest, signal);
      signal?.throwIfAborted();
      if (shouldProceed && !shouldProceed()) return meta.overrides;
      const draft = structuredClone(meta.overrides);
      // Read both drafts under the same lock. A retry must rebuild both from the new manifest.
      let graphMeta: ChatMetaPayload | undefined, nextMeta: ChatMetaPayload | undefined;
      const loadGraph = async () => graphMeta ??= await this.readMetaUnlocked(chatId, manifest, signal);
      const result = await mutator(draft, {
        loadDeltas: () => this.readAllDeltasUnlocked(chatId, manifest, signal),
        loadOverrides: async () => (await loadGraph()).overrides,
        updateOverrides: async updater => {
          nextMeta = await loadGraph();
          return this.updateOverrides(chatId, updater, nextMeta);
        },
      });
      signal?.throwIfAborted();
      if (result === false) return meta.overrides;
      const overrides = structuredClone(validateCovenantOverrides(result === undefined ? draft : result));
      const committed = await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest, nextMeta,
        nextCovenantMeta: { ...meta, overrides }, signal, shouldProceed });
      return committed ? overrides : meta.overrides;
    });
  }
  async recordStageDelivery(chatId: string, delivery: StageDeliveryRecord, maxKeep = 60, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<void> {
    stageDelivery(delivery);
    delivery = structuredClone(delivery);
    const limit = Number.isFinite(maxKeep) ? Math.max(0, Math.trunc(maxKeep)) : 60;
    await this.mutateCovenantOverrides(chatId, overrides => {
      if (overrides.deliveries.some(item => item.id === delivery.id)) return false;
      overrides.deliveries.push(delivery);
      overrides.deliveries.sort((a, b) => a.createdAt - b.createdAt);
      if (overrides.deliveries.length > limit) overrides.deliveries.splice(0, overrides.deliveries.length - limit);
    }, signal, shouldProceed);
  }
  async resetCovenants(chatId: string, signal?: AbortSignal): Promise<void> {
    await withChatLock(chatId, async () => {
      const manifest = await this.readManifestUnlocked(chatId, signal);
      if (!manifest) return;
      const meta = manifest.metaFile ? await this.readMetaUnlocked(chatId, manifest, signal) : undefined;
      const changed = meta && pruneAddedEdges(meta.overrides);
      if (!changed && !manifest.covenantMetaFile) return;
      await this.commitChatChangesUnlocked({ chatId, baseManifest: manifest, signal, nextMeta: changed ? meta : undefined,
        nextCovenantMeta: { version: 2, chatId, overrides: createEmptyManualCovenantOverrides() } });
    });
  }
  private async covenantInvalidationPlanUnlocked(
    chatId: string, affected: AffectedSource, manifest: ChatStorageManifest | null, mode: 'floor' | 'swipe', signal?: AbortSignal,
  ): Promise<Pick<CommitPlan, 'nextCovenantMeta'> | null> {
    if (!manifest?.covenantMetaFile) return null;
    let meta: CovenantMetaPayload;
    try {
      meta = await this.readCovenantMetaUnlocked(chatId, manifest, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!isDeterministicShardCorruption(error)) {
        if (mode === 'swipe') throw error;
        devLogger.log('warn', 'covenant', '默契元数据读取失败，保留原分片', error);
        return null;
      }
      devLogger.log('warn', 'covenant', '默契元数据损坏，重置为空覆盖', error);
      return { nextCovenantMeta: { version: 2, chatId, overrides: createEmptyManualCovenantOverrides() } };
    }
    let changed = false;
    for (const key of Object.keys(covenantOverridesSchema) as Array<keyof ManualCovenantOverrides>) {
      const entries = meta.overrides[key];
      const kept = entries.filter(item => !referencesAffectedSource(item, affected)
        && !('floorId' in item && affected(item))
        && !('snapshot' in item && item.snapshot && referencesAffectedSource(item.snapshot, affected))
        && !('patch' in item && referencesAffectedSource(item.patch, affected))
        && !('participant' in item && referencesAffectedSource(item.participant, affected))
        && !('entry' in item && (affected(item.entry) || referencesAffectedSource(item.entry, affected))));
      if (kept.length === entries.length) continue;
      Object.assign(meta.overrides, { [key]: kept });
      changed = true;
    }
    return changed ? { nextCovenantMeta: meta } : null;
  }
  async deleteChat(chatId: string): Promise<void> {
    await withChatLock(chatId, async () => {
      const manifest = await this.readManifestUnlocked(chatId);
      if (this.legacyIdbFactory) await deleteLegacyChatsFromIndexedDb([chatId], this.legacyIdbFactory, this.legacyDbName);
      if (!manifest) { this.migrationChecked.add(chatId); return; }
      // Preserve the root on any failure so every remaining shard can be retried by deleteChat.
      for (const path of manifestReferences(manifest)) {
        await this.transport.deleteFile(path);
        await this.chunkCache?.delete(path);
      }
      await this.transport.deleteFile(manifestServerPath(hashChatId(chatId)));
      for (const [id, owner] of this.recallChatMap) if (owner === chatId) this.recallChatMap.delete(id);
      this.migrationChecked.add(chatId);
    });
  }
  async exportChatBundle(chatId: string, options?: { includeEmbeddings?: boolean }): Promise<GraphExportBundle> {
    return parseExportBundle(await this.exportJson(chatId, options));
  }
  async importChatBundle(bundle: GraphExportBundle, targetChatId?: string): Promise<void> {
    return this.importJson(JSON.stringify(bundle), targetChatId);
  }
  exportChat(chatId: string, options?: { includeEmbeddings?: boolean }): Promise<GraphExportBundle> {
    return this.exportChatBundle(chatId, options);
  }
  importChat(bundle: GraphExportBundle, targetChatId?: string): Promise<void> {
    return this.importChatBundle(bundle, targetChatId);
  }

  async getDeltas(chatId: string, options?: { includeEmbeddings?: boolean }): Promise<FloorDelta[]> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest) return [];
      const deltas = await this.readAllDeltasUnlocked(chatId, manifest);
      if (options?.includeEmbeddings === false || deltas.length === 0) {
        return deltas;
      }
      const neededBuckets = [...new Set(deltas.map(delta => vectorBucket(delta.floorId)))]
        .filter(bucket => Object.hasOwn(manifest.vectorChunks, bucket));
      if (!neededBuckets.length) return deltas;
      const chunks = await Promise.all(
        neededBuckets.map(bucket => this.readVectorBucketUnlocked(manifest, bucket)),
      );
      const vectors = new Map<string, StoredEmbedding>();
      for (const record of chunks.flat()) {
        if (record.kind !== 'chapter') {
          vectors.set(vectorKey(record.floorId, record.swipeId, record.kind, record.nodeId), {
            vector: record.vector,
            extractedAt: record.extractedAt,
          });
        }
      }
      return mergeEmbeddings(deltas, vectors);
    });
  }

  async getEmbeddingsForChat(chatId: string): Promise<Map<string, StoredEmbedding>> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      const result = new Map<string, StoredEmbedding>();
      if (!manifest) return result;
      const buckets = Object.keys(manifest.vectorChunks);
      if (!buckets.length) return result;
      const chunks = await Promise.all(
        buckets.map(bucket => this.readVectorBucketUnlocked(manifest, bucket)),
      );
      for (const record of chunks.flat()) {
        const key = record.kind === 'chapter'
          ? record.nodeId
          : vectorKey(record.floorId, record.swipeId, record.kind, record.nodeId);
        result.set(key, { vector: record.vector, extractedAt: record.extractedAt });
      }
      return result;
    });
  }

  async getChapters(chatId: string, options?: { includeEmbeddings?: boolean }): Promise<ChapterSummaryNode[]> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest?.metaFile) return [];
      const meta = await this.readMetaUnlocked(chatId, manifest);
      const chapters: ChapterSummaryNode[] = meta.chapters
        .map(chapter => structuredClone(chapter))
        .sort(compareChapters);
      if (
        options?.includeEmbeddings === false
        || chapters.length === 0
        || !Object.hasOwn(manifest.vectorChunks, CHAPTER_VECTOR_BUCKET)
      ) {
        return chapters;
      }
      const records = await this.readVectorBucketUnlocked(manifest, CHAPTER_VECTOR_BUCKET);
      const byId = new Map(
        records
          .filter(record => record.kind === 'chapter')
          .map(record => [record.nodeId, record]),
      );
      for (const chapter of chapters) {
        const record = byId.get(chapter.id);
        if (record?.extractedAt === chapter.createdAt) {
          chapter.embedding = Array.from(record.vector);
        }
      }
      return chapters;
    });
  }

  async saveChapter(chapter: ChapterSummaryNode, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await withChatLock(chapter.chatId, async () => {
      signal?.throwIfAborted();
      const manifest = await this.ensureManifestUnlocked(chapter.chatId, signal);
      signal?.throwIfAborted();
      const meta = await this.readMetaUnlocked(chapter.chatId, manifest, signal);
      const split = splitChapter(chapter);
      const nextChapters = [...meta.chapters.filter(item => item.id !== chapter.id), split.meta].sort(compareChapters);

      const hasExistingChapterVectors = Boolean(manifest && Object.hasOwn(manifest.vectorChunks, CHAPTER_VECTOR_BUCKET));
      const existingVectors = hasExistingChapterVectors
        ? await this.readVectorBucketUnlocked(manifest, CHAPTER_VECTOR_BUCKET, signal)
        : [];
      const remainingVectors = existingVectors.filter(record => !(record.kind === 'chapter' && record.nodeId === chapter.id));
      if (split.vector) remainingVectors.push(split.vector);

      const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
      if (remainingVectors.length > 0) {
        dirtyVectorBuckets.set(CHAPTER_VECTOR_BUCKET, remainingVectors);
      } else if (hasExistingChapterVectors) {
        dirtyVectorBuckets.set(CHAPTER_VECTOR_BUCKET, null);
      }

      await this.commitChatChangesUnlocked({
        chatId: chapter.chatId,
        baseManifest: manifest,
        nextMeta: { ...meta, chapters: nextChapters },
        dirtyVectorBuckets,
        signal,
      });
    });
  }

  async deleteChapter(chatId: string, chapterId: string): Promise<void> {
    await withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest?.metaFile && !manifest?.vectorChunks[CHAPTER_VECTOR_BUCKET]) return;
      const meta = await this.readMetaUnlocked(chatId, manifest);
      const nextChapters = meta.chapters.filter(item => item.id !== chapterId);
      const chapterRemoved = nextChapters.length !== meta.chapters.length;

      const hasExistingVectors = Boolean(manifest && Object.hasOwn(manifest.vectorChunks, CHAPTER_VECTOR_BUCKET));
      const existingVectors = hasExistingVectors
        ? await this.readVectorBucketUnlocked(manifest, CHAPTER_VECTOR_BUCKET)
        : [];
      const nextVectors = existingVectors.filter(record => !(record.kind === 'chapter' && record.nodeId === chapterId));
      const vectorRemoved = nextVectors.length !== existingVectors.length;

      if (!chapterRemoved && !vectorRemoved) return;

      const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
      if (vectorRemoved) {
        dirtyVectorBuckets.set(CHAPTER_VECTOR_BUCKET, nextVectors.length ? nextVectors : null);
      }

      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        ...(chapterRemoved ? { nextMeta: { ...meta, chapters: nextChapters } } : {}),
        dirtyVectorBuckets,
      });
    });
  }

  async deleteSpanEmbeddingsBefore(chatId: string, beforeFloorId: number): Promise<number> {
    if (beforeFloorId <= 0) return 0;
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest) return 0;
      const targetBuckets = Object.keys(manifest.vectorChunks)
        .filter(bucket => bucket !== CHAPTER_VECTOR_BUCKET)
        .filter(bucket => {
          const num = Number(bucket);
          return Number.isInteger(num) && num >= 0 && num * VECTOR_BUCKET_SIZE < beforeFloorId;
        })
        .sort(compareNumericBuckets);
      if (!targetBuckets.length) return 0;

      const loaded = await Promise.all(
        targetBuckets.map(async bucket => ({
          bucket,
          records: await this.readVectorBucketUnlocked(manifest, bucket),
        })),
      );

      let deletedCount = 0;
      const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
      for (const { bucket, records } of loaded) {
        const remaining: VectorRecord[] = [];
        let bucketDeleted = 0;
        for (const record of records) {
          if (record.kind === 'span' && record.floorId < beforeFloorId) {
            bucketDeleted++;
          } else {
            remaining.push(record);
          }
        }
        if (bucketDeleted > 0) {
          deletedCount += bucketDeleted;
          dirtyVectorBuckets.set(bucket, remaining.length ? remaining : null);
        }
      }

      if (deletedCount === 0) return 0;
      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        dirtyVectorBuckets,
      });
      return deletedCount;
    });
  }

  async updateDeltaStatuses(updates: DeltaStatusUpdate[]): Promise<string[]> {
    if (!updates.length) return [];
    const grouped = new Map<string, Array<{ update: DeltaStatusUpdate; floorId: number }>>();
    for (const update of updates) {
      const parsed = parseDeltaKey(update.key);
      if (!parsed) continue;
      const list = grouped.get(parsed.chatId) ?? [];
      list.push({ update, floorId: parsed.floorId });
      grouped.set(parsed.chatId, list);
    }

    const updated: string[] = [];
    for (const [chatId, items] of grouped) {
      const chatUpdated = await withChatLock(chatId, async () => {
        const manifest = await this.ensureManifestUnlocked(chatId);
        if (!manifest) return [];
        const neededBuckets = [...new Set(items.map(item => deltaBucket(item.floorId)))]
          .filter(bucket => Object.hasOwn(manifest.deltaChunks, bucket));
        if (!neededBuckets.length) return [];

        const bucketMaps = new Map<string, Map<string, FloorDelta>>();
        await Promise.all(neededBuckets.map(async bucket => {
          const deltas = await this.readDeltaBucketUnlocked(chatId, manifest, bucket);
          bucketMaps.set(bucket, new Map(deltas.map(delta => [delta.key, delta])));
        }));

        const dirtyBuckets = new Set<string>();
        const localUpdated: string[] = [];
        for (const { update, floorId } of items) {
          const bucket = deltaBucket(floorId);
          const map = bucketMaps.get(bucket);
          const existing = map?.get(update.key);
          if (!existing) continue;
          if (update.expectedExtractedAt !== undefined && update.expectedExtractedAt !== existing.extractedAt) continue;
          if (update.expectedStatus !== undefined && update.expectedStatus !== existing.status) continue;
          if (update.expectedProseHash !== undefined && update.expectedProseHash !== existing.proseHash) continue;
          if (update.expectedInputHash !== undefined && update.expectedInputHash !== existing.inputHash) continue;
          if (hasPublishedDelta(existing, update.skipIfValidProseHash)) continue;
          existing.status = update.status;
          if (update.invalidateProseHash) existing.proseHash = '';
          if (update.errorMessage !== undefined) existing.errorMessage = update.errorMessage;
          dirtyBuckets.add(bucket);
          localUpdated.push(update.key);
        }

        if (!dirtyBuckets.size) return [];
        const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>();
        for (const bucket of dirtyBuckets) {
          const list = [...bucketMaps.get(bucket)!.values()].sort(compareDeltas);
          dirtyDeltaBuckets.set(bucket, list);
        }
        await this.commitChatChangesUnlocked({
          chatId,
          baseManifest: manifest,
          dirtyDeltaBuckets,
        });
        return localUpdated;
      });
      updated.push(...chatUpdated);
    }
    return updated;
  }

  async saveDeltaIfAbsent(delta: FloorDelta): Promise<boolean> {
    return withChatLock(delta.chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(delta.chatId);
      const dBucket = deltaBucket(delta.floorId);
      const existing = await this.readDeltaBucketUnlocked(delta.chatId, manifest, dBucket);
      if (existing.some(item => item.key === delta.key)) return false;

      const split = splitEmbeddings(delta);
      const nextDeltas = [...existing, split.delta].sort(compareDeltas);
      const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>([[dBucket, nextDeltas]]);

      const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
      if (split.embeddings.length > 0) {
        const vBucket = vectorBucket(delta.floorId);
        const existingVectors = await this.readVectorBucketUnlocked(manifest, vBucket);
        const filtered = existingVectors.filter(
          record => !(record.kind !== 'chapter' && record.floorId === delta.floorId && record.swipeId === delta.swipeId),
        );
        dirtyVectorBuckets.set(vBucket, [...filtered, ...split.embeddings]);
      }

      await this.commitChatChangesUnlocked({
        chatId: delta.chatId,
        baseManifest: manifest,
        dirtyDeltaBuckets,
        dirtyVectorBuckets,
      });
      return true;
    });
  }

  deleteFromFloor(chatId: string, fromFloorId: number, fallbackProseHashes?: ReadonlyMap<string, string>): Promise<string[]> {
    return this.invalidateDeltasFromFloor(chatId, fromFloorId, fallbackProseHashes);
  }

  /** A deleted Swipe shifts every following index, even when the prose is identical. */
  async invalidateSwipesFromIndex(
    chatId: string, floorId: number, deletedSwipeId?: number, signal?: AbortSignal,
  ): Promise<void> {
    const first = deletedSwipeId !== undefined && Number.isSafeInteger(deletedSwipeId) && deletedSwipeId >= 0 ? deletedSwipeId : 0;
    const affected: AffectedSource = source => source.floorId === floorId && source.swipeId >= first;
    const keepDelta = (delta: FloorDelta) => !affected(delta);
    const keepVector = (record: VectorRecord) => record.kind === 'chapter' || !affected(record);
    await withChatLock(chatId, async () => {
      signal?.throwIfAborted();
      // If deletion is the first access, publish only the pruned migration.
      let migrated = false;
      const manifest = await this.ensureManifestUnlocked(chatId, signal, legacy => {
        pruneSwipeOverrides(legacy.overrides, legacy.deltas, floorId, affected);
        legacy.deltas = legacy.deltas.filter(keepDelta);
        legacy.vectors = legacy.vectors.filter(keepVector);
        legacy.stats.deltas = legacy.deltas.length;
        legacy.stats.vectors = legacy.vectors.length;
        migrated = true;
      });
      if (!manifest || migrated) return;
      const dBucket = deltaBucket(floorId), vBucket = vectorBucket(floorId);
      const [deltas, vectors, meta, simulation, covenants] = await Promise.all([
        this.readDeltaBucketUnlocked(chatId, manifest, dBucket, signal),
        this.readVectorBucketUnlocked(manifest, vBucket, signal),
        manifest.metaFile ? this.readMetaUnlocked(chatId, manifest, signal) : null,
        this.simulationInvalidationPlanUnlocked(chatId, affected, manifest, 'swipe', signal),
        this.covenantInvalidationPlanUnlocked(chatId, affected, manifest, 'swipe', signal),
      ]);
      signal?.throwIfAborted();
      const keptDeltas = deltas.filter(keepDelta);
      const keptVectors = vectors.filter(keepVector);
      const plan: CommitPlan = { chatId, baseManifest: manifest, signal, ...simulation, ...covenants };
      if (keptDeltas.length !== deltas.length) plan.dirtyDeltaBuckets = new Map([[dBucket, keptDeltas]]);
      if (keptVectors.length !== vectors.length) plan.dirtyVectorBuckets = new Map([[vBucket, keptVectors]]);
      // Later alerts in other buckets can still reference the deleted Swipe.
      const sources = Object.values(meta?.overrides.addedEdges ?? {}).some(isAlertKnowledge)
        ? await this.readAllDeltasUnlocked(chatId, manifest, signal) : deltas;
      if (meta && pruneSwipeOverrides(meta.overrides, sources, floorId, affected)) plan.nextMeta = meta;
      if (plan.dirtyDeltaBuckets || plan.dirtyVectorBuckets || plan.nextMeta || simulation || covenants) {
        await this.commitChatChangesUnlocked(plan);
      }
    });
  }

  async invalidateDeltasFromFloor(
    chatId: string,
    floorId: number,
    fallbackProseHashes?: ReadonlyMap<string, string>,
  ): Promise<string[]> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest) return [];

      // Cold/hot invariant: never reads vectorChunks.
      const hasMeta = manifest.metaFile !== null;
      const [allDeltas, meta] = await Promise.all([
        this.readAllDeltasUnlocked(chatId, manifest),
        hasMeta ? this.readMetaUnlocked(chatId, manifest) : Promise.resolve(null),
      ]);

      const overrides = meta?.overrides;
      const overridesBefore = overrides ? JSON.stringify(overrides) : undefined;
      const deletedIds = new Set(overrides?.deletedEventIds);
      const shiftedIds = new Set<string>();
      const originalHashes = new Map<string, string>();
      if (fallbackProseHashes) {
        for (const [key, hash] of fallbackProseHashes) {
          if (hash && Number(key.split(':')[0]) >= floorId) originalHashes.set(key, hash);
        }
      }
      const coveredEventIds = new Set<string>();
      for (const redaction of overrides?.deletedEventRedactions ?? []) {
        if (redaction.eventId && redaction.floorId !== undefined && redaction.floorId >= floorId) {
          coveredEventIds.add(redaction.eventId);
        }
      }

      const preInvalidationDeltas: FloorDelta[] = [];
      const byBucket = new Map<string, FloorDelta[]>();
      const dirtyBucketKeys = new Set<string>();
      const updated: string[] = [];

      for (const existing of allDeltas) {
        preInvalidationDeltas.push({ ...existing });
        const bucket = deltaBucket(existing.floorId);
        let list = byBucket.get(bucket);
        if (!list) {
          list = [];
          byBucket.set(bucket, list);
        }
        if (existing.floorId >= floorId) {
          const key = `${existing.floorId}:${existing.swipeId}`;
          if (existing.proseHash && !originalHashes.has(key)) originalHashes.set(key, existing.proseHash);
          existing.status = 'stale_edit';
          existing.proseHash = '';
          dirtyBucketKeys.add(bucket);
          updated.push(existing.key);
        }
        list.push(existing);
      }

      if (overrides) {
        for (const key of Object.keys(overrides.floorTimeMarks ?? {})) {
          if (Number(key.split(':')[0]) >= floorId) delete overrides.floorTimeMarks![key];
        }
        if (overrides.deletedEventPaths) {
          overrides.deletedEventPaths = overrides.deletedEventPaths.filter(key => Number(key.split(':')[0]) < floorId);
        }
        for (const delta of preInvalidationDeltas) {
          if (delta.floorId < floorId) continue;
          for (const event of delta.upsertEvents) if (deletedIds.has(event.id)) shiftedIds.add(event.id);
        }
        for (const snapshot of Object.values(overrides.lockedSnapshots?.events ?? {})) {
          if (snapshot.floorId >= floorId && deletedIds.has(snapshot.id)) shiftedIds.add(snapshot.id);
        }
        for (const [id, patch] of Object.entries(overrides.eventPatches)) {
          if (patch.floorId !== undefined && patch.floorId >= floorId && deletedIds.has(id)) shiftedIds.add(id);
        }
        for (const id of deletedIds) {
          const resolved = resolveSourceEvent(id, preInvalidationDeltas, overrides);
          if (!resolved || resolved.event.floorId < floorId) continue;
          shiftedIds.add(id);
          if (coveredEventIds.has(id)) continue;
          const proseHash = originalHashes.get(`${resolved.event.floorId}:${resolved.event.swipeId}`) || resolved.proseHash;
          if (proseHash) {
            const { floorId: _floor, swipeId: _swipe, eventId: _eventId, ...unanchored } = buildEventRedaction(resolved.event, proseHash);
            (overrides.deletedEventRedactions ??= []).push(unanchored);
            coveredEventIds.add(id);
          }
        }
        if (overrides.deletedEventRedactions) {
          overrides.deletedEventRedactions = overrides.deletedEventRedactions.flatMap(redaction => {
            if (redaction.floorId === undefined || redaction.floorId < floorId) return [redaction];
            if (redaction.eventId) shiftedIds.add(redaction.eventId);
            const proseHash = originalHashes.get(`${redaction.floorId}:${redaction.swipeId ?? 0}`) || redaction.proseHash;
            if (!proseHash) return [];
            const { floorId: _floor, swipeId: _swipe, eventId: _eventId, ...unanchored } = redaction;
            return [{ ...unanchored, proseHash }];
          });
        }
        const removedDeletedIds = new Set<string>();
        overrides.deletedEventIds = overrides.deletedEventIds.filter(id => {
          const path = id.match(/^EV_(\d+)_(\d+)_/);
          const drop = shiftedIds.has(id) || Boolean(path && Number(path[1]) >= floorId);
          if (drop) removedDeletedIds.add(id);
          return !drop;
        });
        for (const id of removedDeletedIds) {
          if (overrides.lockedSnapshots?.events) delete overrides.lockedSnapshots.events[id];
          delete overrides.eventPatches[id];
        }
      }

      const affected: AffectedSource = source => source.floorId >= floorId;
      if (overrides) pruneAddedEdges(overrides, preInvalidationDeltas, affected);
      const overridesChanged = Boolean(meta && overrides && JSON.stringify(overrides) !== overridesBefore);
      const [simulationChanges, covenantChanges] = await Promise.all([
        this.simulationInvalidationPlanUnlocked(chatId, affected, manifest, 'floor'),
        this.covenantInvalidationPlanUnlocked(chatId, affected, manifest, 'floor'),
      ]);
      if (!dirtyBucketKeys.size && !overridesChanged && !simulationChanges && !covenantChanges) return updated;

      const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>();
      for (const bucket of dirtyBucketKeys) {
        dirtyDeltaBuckets.set(bucket, byBucket.get(bucket)!.sort(compareDeltas));
      }

      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        ...(overridesChanged && meta ? { nextMeta: meta } : {}),
        ...simulationChanges,
        ...covenantChanges,
        dirtyDeltaBuckets,
      });
      return updated;
    });
  }

  saveDelta(delta: FloorDelta, signal: AbortSignal | undefined, shouldProceed: (() => boolean) | undefined, options: DeltaSaveOptions): Promise<boolean>;
  saveDelta(delta: FloorDelta, signal?: AbortSignal, shouldProceed?: () => boolean): Promise<void>;
  async saveDelta(delta: FloorDelta, signal?: AbortSignal, shouldProceed?: () => boolean, options?: DeltaSaveOptions): Promise<boolean | void> {
    const written = await this.writeDeltas([delta], signal, shouldProceed, options);
    if (options) return written;
  }

  async saveDeltas(deltas: FloorDelta[], signal?: AbortSignal, shouldProceed?: () => boolean, options?: { skipIfValid?: boolean }): Promise<void> {
    await this.writeDeltas(deltas, signal, shouldProceed, options);
  }

  private async writeDeltas(deltas: FloorDelta[], signal?: AbortSignal, shouldProceed?: () => boolean, options?: DeltaSaveOptions): Promise<boolean> {
    signal?.throwIfAborted();
    if (!deltas.length) return false;
    const deduped = [...new Map(deltas.map(delta => [delta.key, delta])).values()];
    const byChat = new Map<string, FloorDelta[]>();
    for (const delta of deduped) {
      const list = byChat.get(delta.chatId) ?? [];
      list.push(delta);
      byChat.set(delta.chatId, list);
    }

    let written = false;
    for (const [chatId, chatDeltas] of byChat) {
      const committed = await withChatLock(chatId, async () => {
        signal?.throwIfAborted();
        if (shouldProceed && !shouldProceed()) return null;
        const manifest = await this.ensureManifestUnlocked(chatId, signal);
        const incomingByDeltaBucket = new Map<string, FloorDelta[]>();
        for (const delta of chatDeltas) {
          const dBucket = deltaBucket(delta.floorId);
          const dList = incomingByDeltaBucket.get(dBucket) ?? [];
          dList.push(delta);
          incomingByDeltaBucket.set(dBucket, dList);
        }

        const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>();
        const incomingVectorsByBucket = new Map<string, { replacedFloors: Set<string>; vectors: VectorRecord[] }>();
        await Promise.all([...incomingByDeltaBucket.entries()].map(async ([bucket, incoming]) => {
          const existing = await this.readDeltaBucketUnlocked(chatId, manifest, bucket, signal);
          const map = new Map(existing.map(item => [item.key, item]));
          let dirty = false;
          for (const item of incoming) {
            if (options?.skipIfValid && hasPublishedDelta(map.get(item.key), item.proseHash)) continue;
            const { delta, embeddings } = splitEmbeddings(item);
            map.set(delta.key, delta);
            dirty = true;
            const vBucket = vectorBucket(delta.floorId);
            const entry = incomingVectorsByBucket.get(vBucket) ?? { replacedFloors: new Set<string>(), vectors: [] };
            entry.replacedFloors.add(`${delta.floorId}::${delta.swipeId}`);
            entry.vectors.push(...embeddings);
            incomingVectorsByBucket.set(vBucket, entry);
          }
          if (dirty) dirtyDeltaBuckets.set(bucket, [...map.values()].sort(compareDeltas));
        }));
        if (!dirtyDeltaBuckets.size) return null;

        const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();
        await Promise.all([...incomingVectorsByBucket.entries()].map(async ([bucket, { replacedFloors, vectors }]) => {
          const hasExistingChunk = Boolean(manifest && Object.hasOwn(manifest.vectorChunks, bucket));
          if (!hasExistingChunk && vectors.length === 0) return;
          const existing = hasExistingChunk
            ? await this.readVectorBucketUnlocked(manifest, bucket, signal)
            : [];
          const kept = existing.filter(
            record => record.kind === 'chapter' || !replacedFloors.has(`${record.floorId}::${record.swipeId}`),
          );
          const merged = [...kept, ...vectors];
          if (merged.length > 0) {
            dirtyVectorBuckets.set(bucket, merged);
          } else if (hasExistingChunk) {
            dirtyVectorBuckets.set(bucket, null);
          }
        }));

        let nextMeta: ChatMetaPayload | undefined;
        if (options?.updateOverrides && manifest?.metaFile) {
          const meta = await this.readMetaUnlocked(chatId, manifest, signal);
          const before = JSON.stringify(meta.overrides);
          options.updateOverrides(meta.overrides);
          if (JSON.stringify(meta.overrides) !== before) nextMeta = meta;
        }
        return this.commitChatChangesUnlocked({
          chatId,
          baseManifest: manifest,
          nextMeta,
          dirtyDeltaBuckets,
          dirtyVectorBuckets,
          signal,
          shouldProceed,
        });
      });
      if (committed) written = true;
    }
    return written;
  }

  async getOverrides(chatId: string): Promise<ManualGraphOverrides> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest?.metaFile) return createEmptyManualOverrides();
      const meta = await this.readMetaUnlocked(chatId, manifest);
      return structuredClone(meta.overrides);
    });
  }

  async saveOverrides(chatId: string, value: ManualGraphOverrides): Promise<void> {
    await withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      const meta = await this.readMetaUnlocked(chatId, manifest);
      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        nextMeta: { ...meta, overrides: structuredClone(value) },
      });
    });
  }

  async updateOverrides(chatId: string, updater: (current: ManualGraphOverrides) => void, staged?: ChatMetaPayload): Promise<ManualGraphOverrides> {
    // The enclosing covenant mutation publishes the staged graph and resolution together.
    if (staged) {
      updater(staged.overrides);
      return structuredClone(staged.overrides);
    }
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      const meta = await this.readMetaUnlocked(chatId, manifest);
      const current = structuredClone(meta.overrides);
      updater(current);
      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        nextMeta: { ...meta, overrides: current },
      });
      return structuredClone(current);
    });
  }

  async saveRecall(snapshot: RecallSnapshot, signal?: AbortSignal, shouldAbort?: () => boolean): Promise<RecallSnapshot[]> {
    signal?.throwIfAborted();
    if (shouldAbort?.()) throw createAbortError();
    return withChatLock(snapshot.chatId, async () => {
      signal?.throwIfAborted();
      if (shouldAbort?.()) throw createAbortError();
      const manifest = await this.ensureManifestUnlocked(snapshot.chatId, signal);
      signal?.throwIfAborted();
      if (shouldAbort?.()) throw createAbortError();

      const meta = await this.readMetaUnlocked(snapshot.chatId, manifest, signal);
      const incoming: RecallSnapshot = {
        ...structuredClone(snapshot),
        seedScores: snapshot.seedScores.slice(0, 60),
      };
      const existingRows = meta.recalls.filter(row => row.id !== snapshot.id);
      const combined = [...existingRows, incoming].sort((a, b) => b.timestamp - a.timestamp);
      const kept = combined.slice(0, 3).map(row => (
        row.seedScores.length > 60 ? { ...row, seedScores: row.seedScores.slice(0, 60) } : row
      ));
      const evictedRows = combined.slice(3).filter(row => row.id !== snapshot.id);

      await this.commitChatChangesUnlocked({
        chatId: snapshot.chatId,
        baseManifest: manifest,
        nextMeta: { ...meta, recalls: kept },
        signal,
        shouldAbort,
      });

      this.recallChatMap.set(snapshot.id, snapshot.chatId);
      if (this.recallChatMap.size > 256) {
        const oldestKey = this.recallChatMap.keys().next().value;
        if (oldestKey !== undefined) this.recallChatMap.delete(oldestKey);
      }
      return structuredClone(evictedRows);
    });
  }

  async rollbackRecall(id: string, restored: ReadonlyArray<RecallSnapshot> = []): Promise<void> {
    const chatId = this.recallChatMap.get(id) ?? restored[0]?.chatId;
    if (!chatId) return;
    await withChatLock(chatId, async () => {
      const manifest = await this.readManifestUnlocked(chatId);
      if (!manifest?.metaFile && restored.length === 0) return;
      const meta = await this.readMetaUnlocked(chatId, manifest);
      const filtered = meta.recalls.filter(row => row.id !== id);
      const hasMatchingRestored = restored.some(row => row.chatId === chatId);
      if (filtered.length === meta.recalls.length && !hasMatchingRestored) {
        this.recallChatMap.delete(id);
        return;
      }
      const byId = new Map(filtered.map(row => [row.id, row]));
      for (const row of restored) {
        if (row.chatId === chatId) {
          byId.set(row.id, structuredClone(row));
          this.recallChatMap.set(row.id, chatId);
        }
      }
      const nextRecalls = [...byId.values()].sort((a, b) => b.timestamp - a.timestamp);
      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: manifest,
        nextMeta: { ...meta, recalls: nextRecalls },
      });
      this.recallChatMap.delete(id);
    });
  }

  async getLatestRecall(chatId: string): Promise<RecallSnapshot | null> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      if (!manifest?.metaFile) return null;
      const meta = await this.readMetaUnlocked(chatId, manifest);
      if (!meta.recalls.length) return null;
      const latest = [...meta.recalls].sort((a, b) => b.timestamp - a.timestamp)[0];
      return structuredClone(latest);
    });
  }

  async exportJson(chatId: string, options?: { includeEmbeddings?: boolean }): Promise<string> {
    return withChatLock(chatId, async () => {
      const manifest = await this.ensureManifestUnlocked(chatId);
      const includeEmbeddings = options?.includeEmbeddings === true;
      const [deltas, meta] = await Promise.all([
        this.readAllDeltasUnlocked(chatId, manifest),
        this.readMetaUnlocked(chatId, manifest),
      ]);
      const chapters: ChapterSummaryNode[] = meta.chapters
        .map(chapter => structuredClone(chapter))
        .sort(compareChapters);

      if (includeEmbeddings && manifest) {
        const neededFloorBuckets = [...new Set(deltas.map(delta => vectorBucket(delta.floorId)))]
          .filter(bucket => Object.hasOwn(manifest.vectorChunks, bucket));
        const needChapterVectors = chapters.length > 0 && Object.hasOwn(manifest.vectorChunks, CHAPTER_VECTOR_BUCKET);
        const [floorChunks, chapterRecords] = await Promise.all([
          Promise.all(neededFloorBuckets.map(bucket => this.readVectorBucketUnlocked(manifest, bucket))),
          needChapterVectors ? this.readVectorBucketUnlocked(manifest, CHAPTER_VECTOR_BUCKET) : Promise.resolve<VectorRecord[]>([]),
        ]);
        if (floorChunks.length) {
          const vectors = new Map<string, StoredEmbedding>();
          for (const record of floorChunks.flat()) {
            if (record.kind !== 'chapter') {
              vectors.set(vectorKey(record.floorId, record.swipeId, record.kind, record.nodeId), {
                vector: record.vector,
                extractedAt: record.extractedAt,
              });
            }
          }
          mergeEmbeddings(deltas, vectors);
        }
        if (chapterRecords.length) {
          const byId = new Map(
            chapterRecords
              .filter(record => record.kind === 'chapter')
              .map(record => [record.nodeId, record]),
          );
          for (const chapter of chapters) {
            const record = byId.get(chapter.id);
            if (record?.extractedAt === chapter.createdAt) {
              chapter.embedding = Array.from(record.vector);
            }
          }
        }
      }

      const manualOverrides = meta.overrides;
      const { deletedEventPaths, deletedEventRedactions, ...exportOverrides } = manualOverrides;
      const exportNode = <T extends { embedding?: number[] }>(node: T) => {
        const { storyTime: _storyTime, ...clean } = node as T & { storyTime?: unknown };
        if (includeEmbeddings) return clean;
        const { embedding: _embedding, ...value } = clean;
        return value;
      };
      const exportMap = <T extends { embedding?: number[] }>(nodes: Record<string, T>) =>
        Object.fromEntries(Object.entries(nodes).map(([id, node]) => [id, exportNode(node)]));
      const [simulation, covenantMeta] = await Promise.all([
        this.readSimulationUnlocked(chatId, manifest),
        this.readCovenantMetaUnlocked(chatId, manifest),
      ]);
      const bundle: GraphExportBundle = {
        ...(manifest?.simMetaFile || Object.keys(manifest?.simChunks ?? {}).length ? { simulation } : {}),
        ...(Object.values(covenantMeta.overrides).some(entries => entries.length) ? { covenants: { overrides: covenantMeta.overrides } } : {}),
        version: 1,
        exportedAt: Date.now(),
        chatId,
        ...(chapters.length ? { chapters } : {}),
        deltas: deltas.map(delta => ({
          ...delta,
          ...(delta.errorMessage !== undefined ? { errorMessage: redactText(delta.errorMessage) } : {}),
          upsertEntities: delta.upsertEntities.map(exportNode),
          upsertEvents: delta.upsertEvents.map(exportNode),
          evidenceSpans: delta.evidenceSpans.map(exportNode),
        })),
        manualOverrides: {
          ...exportOverrides,
          ...(deletedEventPaths?.length ? { deletedEventPaths } : {}),
          ...(deletedEventRedactions?.length ? { deletedEventRedactions } : {}),
          entityPatches: exportMap(manualOverrides.entityPatches),
          eventPatches: exportMap(manualOverrides.eventPatches),
          ...(manualOverrides.lockedSnapshots
            ? {
                lockedSnapshots: {
                  ...manualOverrides.lockedSnapshots,
                  entities: exportMap(manualOverrides.lockedSnapshots.entities),
                  events: exportMap(manualOverrides.lockedSnapshots.events),
                },
              }
            : {}),
        },
      };
      return JSON.stringify(bundle);
    });
  }

  async importJson(json: string, targetChatId?: string): Promise<void> {
    const bundle = parseExportBundle(json);
    const overrides = bundle.manualOverrides;
    const stalePaths = new Set<string>();
    const staleEventIds = new Set<string>();
    const nonStaleDeltas: FloorDelta[] = [];
    for (const delta of bundle.deltas) {
      if (delta.proseHash === '') {
        stalePaths.add(`${delta.floorId}:${delta.swipeId}`);
        for (const event of delta.upsertEvents) staleEventIds.add(event.id);
      } else {
        nonStaleDeltas.push(delta);
      }
    }
    if (stalePaths.size) {
      const affected = (source: SimulationSource) => stalePaths.has(`${source.floorId}:${source.swipeId}`);
      pruneAddedEdges(overrides, bundle.deltas, affected);
      if (bundle.covenants) {
        bundle.covenants.overrides.alertResolutions = bundle.covenants.overrides.alertResolutions.filter(op => !referencesAffectedSource(op, affected));
      }
      const removedIds = new Set<string>();
      overrides.deletedEventIds = overrides.deletedEventIds.filter(id => {
        const match = id.match(/^EV_(\d+)_(\d+)_/);
        const snapshot = overrides.lockedSnapshots?.events?.[id];
        const patch = overrides.eventPatches[id];
        const stale = staleEventIds.has(id)
          || Boolean(match && stalePaths.has(`${match[1]}:${match[2]}`))
          || Boolean(snapshot && stalePaths.has(`${snapshot.floorId}:${snapshot.swipeId}`))
          || Boolean(patch?.floorId !== undefined && patch.swipeId !== undefined && stalePaths.has(`${patch.floorId}:${patch.swipeId}`));
        if (stale) removedIds.add(id);
        return !stale;
      });
      for (const id of removedIds) {
        if (overrides.lockedSnapshots?.events) delete overrides.lockedSnapshots.events[id];
        delete overrides.eventPatches[id];
      }
      if (overrides.deletedEventPaths) {
        overrides.deletedEventPaths = overrides.deletedEventPaths.filter(path => !stalePaths.has(path));
        if (!overrides.deletedEventPaths.length) delete overrides.deletedEventPaths;
      }
    }
    const coveredEventIds = new Set(overrides.deletedEventRedactions?.map(redaction => redaction.eventId).filter((id): id is string => !!id));
    for (const id of overrides.deletedEventIds) {
      if (coveredEventIds.has(id)) continue;
      const resolved = resolveSourceEvent(id, nonStaleDeltas, overrides);
      if (!resolved) continue;
      const rich = buildEventRedaction(resolved.event, resolved.proseHash);
      overrides.deletedEventPaths = [...new Set([...(overrides.deletedEventPaths ?? []), `${resolved.event.floorId}:${resolved.event.swipeId}`])];
      overrides.deletedEventRedactions ??= [];
      const richAtom = normalizeEventAtom(rich.atom ?? '');
      const matchesCoarse = (redaction: DeletedEventRedaction) =>
        !redaction.eventId && redaction.floorId === undefined && !!richAtom
        && normalizeEventAtom(redaction.atom ?? '') === richAtom
        && (!redaction.proseHash || redaction.proseHash === rich.proseHash);
      const existingIndex = overrides.deletedEventRedactions.findIndex(matchesCoarse);
      if (existingIndex >= 0) {
        overrides.deletedEventRedactions[existingIndex] = rich;
        overrides.deletedEventRedactions = overrides.deletedEventRedactions.filter((redaction, index) => index === existingIndex || !matchesCoarse(redaction));
      } else {
        overrides.deletedEventRedactions.push(rich);
      }
      coveredEventIds.add(id);
    }
    if (overrides.deletedEventRedactions) {
      overrides.deletedEventRedactions = overrides.deletedEventRedactions.flatMap(redaction => {
        if (redaction.proseHash !== '') return [redaction];
        if (redaction.floorId !== undefined) {
          const { proseHash: _empty, ...cleaned } = redaction;
          return [cleaned];
        }
        return [];
      });
      if (!overrides.deletedEventRedactions.length) delete overrides.deletedEventRedactions;
    }

    const chatId = targetChatId ?? bundle.chatId;
    await withChatLock(chatId, async () => {
      // Do NOT trigger legacy migration before a full replacement import.
      const existingManifest = await this.readManifestUnlocked(chatId);

      const dirtyDeltaBuckets = new Map<string, FloorDelta[] | null>();
      const dirtyVectorBuckets = new Map<string, VectorRecord[] | null>();

      const chapterMetas: Array<Omit<ChapterSummaryNode, 'embedding'>> = [];
      const chapterVectors: VectorRecord[] = [];
      for (const chapter of bundle.chapters ?? []) {
        const split = splitChapter({ ...chapter, chatId });
        chapterMetas.push(split.meta);
        if (split.vector) chapterVectors.push(split.vector);
      }
      chapterMetas.sort(compareChapters);
      if (chapterVectors.length) {
        dirtyVectorBuckets.set(CHAPTER_VECTOR_BUCKET, chapterVectors);
      }

      for (const imported of bundle.deltas) {
        const split = splitEmbeddings({
          ...imported,
          chatId,
          key: `${chatId}::${imported.floorId}::${imported.swipeId}`,
        });
        const dBucket = deltaBucket(split.delta.floorId);
        const dList = dirtyDeltaBuckets.get(dBucket) ?? [];
        dList.push(split.delta);
        dirtyDeltaBuckets.set(dBucket, dList);

        if (split.embeddings.length) {
          const vBucket = vectorBucket(split.delta.floorId);
          const vList = dirtyVectorBuckets.get(vBucket) ?? [];
          vList.push(...split.embeddings);
          dirtyVectorBuckets.set(vBucket, vList);
        }
      }
      for (const list of dirtyDeltaBuckets.values()) list?.sort(compareDeltas);

      const simulation = bundle.simulation;
      const remapPathKey = (key: string) => {
        const parsed = parseDeltaKey(key);
        return parsed ? `${chatId}::${parsed.floorId}::${parsed.swipeId}` : key;
      };
      const dirtySimBuckets = new Map<string, SimulationDelta[]>();
      for (const delta of simulation?.deltas ?? []) {
        const bucket = deltaBucket(delta.floorId), list = dirtySimBuckets.get(bucket) ?? [];
        list.push({ ...delta, chatId, key: remapPathKey(delta.key) }); dirtySimBuckets.set(bucket, list);
      }
      await this.commitChatChangesUnlocked({
        chatId,
        baseManifest: existingManifest,
        dirtySimBuckets,
        ...(simulation ? { nextSimMeta: { version: 2 as const, chatId, overrides: simulation.overrides,
          injectionSnapshot: simulation.injectionSnapshot ? { ...simulation.injectionSnapshot, chatId } : null } } : {}),
        ...(bundle.covenants ? { nextCovenantMeta: { version: 2 as const, chatId, overrides: bundle.covenants.overrides } } : {}),
        replaceAll: true,
        nextMeta: {
          version: 2,
          chatId,
          overrides: bundle.manualOverrides,
          chapters: chapterMetas,
          recalls: [],
        },
        dirtyDeltaBuckets,
        dirtyVectorBuckets,
      });

      for (const [recallId, ownerChatId] of this.recallChatMap) {
        if (ownerChatId === chatId) this.recallChatMap.delete(recallId);
      }
    });
  }

  async clearLegacyIndexedDb(options?: {
    accountPrefix?: string;
    clearChunkCache?: boolean;
  }): Promise<{ cleared: boolean; migratedChats: number; removedLegacyChats: number; databaseDeleted: boolean }> {
    let migratedChats = 0;
    let removedLegacyChats = 0;
    let databaseDeleted = false;

    if (this.legacyIdbFactory) {
      const { exists, chatIds } = await listLegacyChatIdsFromIndexedDb(this.legacyIdbFactory, this.legacyDbName);
      if (exists) {
        const targetChatIds = options?.accountPrefix
          ? chatIds.filter(id => id.startsWith(options.accountPrefix!))
          : chatIds;
        const confirmedMigrated: string[] = [];
        for (const chatId of targetChatIds) {
          await withChatLock(chatId, async () => {
            const existedBefore = await this.readManifestUnlocked(chatId);
            if (!existedBefore) this.migrationChecked.delete(chatId);
            const ensured = existedBefore ?? await this.ensureManifestUnlocked(chatId);
            if (!existedBefore && ensured) migratedChats++;
            if (!ensured) {
              throw new Error(`旧聊天 ${chatId} 迁移至本地文件未完成，已中止清理以防数据丢失`);
            }
          });
          confirmedMigrated.push(chatId);
        }
        const deletion = await deleteLegacyChatsFromIndexedDb(confirmedMigrated, this.legacyIdbFactory, this.legacyDbName);
        removedLegacyChats = deletion.removedChats;
        databaseDeleted = deletion.databaseDeleted;
      }
    }

    if (options?.clearChunkCache && this.chunkCache?.clear) {
      await this.chunkCache.clear();
    }
    return {
      cleared: removedLegacyChats > 0 || databaseDeleted,
      migratedChats,
      removedLegacyChats,
      databaseDeleted,
    };
  }

  async close(): Promise<void> {
    await this.chunkCache?.close();
  }
}

export function createMemoryGraphStorage(
  options: Omit<GraphStorageOptions, 'transport'> & { transport?: MemoryFileTransport } = {},
): GraphStorage {
  return new GraphStorage({
    ...options,
    transport: options.transport ?? new MemoryFileTransport(),
  });
}
