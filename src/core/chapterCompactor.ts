import { formatFloorRangeTimeSpan } from './timeline';
import type { ChapterSummaryNode, FloorDelta, ManualGraphOverrides, ProjectedGraph } from '../types/graph';
import { createEmptyManualOverrides } from '../types/graph';
import { isFloorDeltaValid, projectGraph, type ProjectionOptions } from './ledger';
import type { EmbeddingApiPreset, LlmApiPreset } from '../types/settings';
import { hashJson } from './hash';
import { EmbeddingClient, LlmClient } from './llmClient';
import { parseModelJson } from './extractor';

type ActivePaths = ProjectedGraph['activeFloorSwipes'];

/** Chapter sources must be active, synchronized extractions, including for locked snapshots. */
export function projectChapterGraph(chatId: string, activeFloorSwipes: ActivePaths, deltas: FloorDelta[], floorEnd: number, overrides: ManualGraphOverrides = createEmptyManualOverrides(), options: ProjectionOptions = {}): ProjectedGraph {
  const paths = activeFloorSwipes.filter(path => path.floorId <= floorEnd);
  const newest = new Map<string, FloorDelta>();
  for (const delta of deltas.filter(delta => delta.chatId === chatId)) {
    const key = `${delta.floorId}:${delta.swipeId}`;
    if (!newest.has(key) || newest.get(key)!.extractedAt <= delta.extractedAt) newest.set(key, delta);
  }
  const sources = paths.flatMap(path => {
    const delta = newest.get(`${path.floorId}:${path.swipeId}`);
    return isFloorDeltaValid(delta) ? [delta] : [];
  });
  const branchFloorSwipes = options.branchFloorSwipes ?? activeFloorSwipes;
  const branchDeltaHashes = options.branchDeltaHashes ?? new Map(branchFloorSwipes.flatMap(({ floorId, swipeId }) => {
    const key = `${floorId}:${swipeId}`, delta = newest.get(key);
    return delta ? [[key, delta.proseHash] as const] : [];
  }));
  return projectGraph(chatId, paths, sources, overrides, { ...options, branchFloorSwipes, branchDeltaHashes });
}

/** Fingerprints ignore chat storage keys, vector residency and timestamps; only the active extracted source matters. */
export function computeChapterFingerprints(activeFloorSwipes: ActivePaths, deltas: FloorDelta[], floorStart: number, floorEnd: number, graph: ProjectedGraph) {
  const paths = activeFloorSwipes.filter(path => path.floorId >= floorStart && path.floorId <= floorEnd).sort((a, b) => a.floorId - b.floorId);
  const newest = new Map<string, FloorDelta>();
  for (const delta of deltas.filter(delta => delta.chatId === graph.chatId)) {
    const key = `${delta.floorId}:${delta.swipeId}`;
    if (!newest.has(key) || newest.get(key)!.extractedAt <= delta.extractedAt) newest.set(key, delta);
  }
  const sources = paths.map(path => {
    const delta = newest.get(`${path.floorId}:${path.swipeId}`);
    if (!isFloorDeltaValid(delta) || graph.floorDeltaStatus.get(path.floorId) !== 'ok') return null;
    const { chatId: _chat, key: _key, extractedAt: _, errorMessage: _error, status: _status, ...source } = delta;
    const strip = <T extends { embedding?: number[] }>(nodes: T[]) => nodes.map(({ embedding: _vector, ...node }) => node);
    return { ...source, status: 'ok' as const, upsertEntities: strip(delta.upsertEntities), upsertEvents: strip(delta.upsertEvents), evidenceSpans: strip(delta.evidenceSpans) };
  });
  return { swipeSignature: hashJson(paths), sourceDeltaHash: hashJson([sources, chapterPayload(graph, floorStart, floorEnd)]) };
}

export function refreshChapterStatuses(chapters: ChapterSummaryNode[], activeFloorSwipes: ActivePaths, deltas: FloorDelta[], overrides: ManualGraphOverrides = createEmptyManualOverrides(), options: ProjectionOptions = {}): ChapterSummaryNode[] {
  const floors = new Set(activeFloorSwipes.map(path => path.floorId));
  return chapters.map(chapter => {
    const graph = projectChapterGraph(chapter.chatId, activeFloorSwipes, deltas, chapter.floorEnd, overrides, options);
    const fingerprints = computeChapterFingerprints(activeFloorSwipes, deltas, chapter.floorStart, chapter.floorEnd, graph);
    const inRange = chapter.floorStart >= 0 && chapter.floorEnd >= chapter.floorStart && floors.has(chapter.floorStart) && floors.has(chapter.floorEnd);
    const status = inRange && fingerprints.swipeSignature === chapter.swipeSignature && fingerprints.sourceDeltaHash === chapter.sourceDeltaHash ? 'ok' : 'stale';
    return { ...chapter, status };
  });
}

function chapterContext(graph: ProjectedGraph, floorStart: number, floorEnd: number) {
  const events = [...graph.events.values()].filter(event => event.floorId >= floorStart && event.floorId <= floorEnd);
  const eventIds = new Set(events.map(event => event.id));
  const entityIds = new Set(events.flatMap(event => [...event.actorIds, ...event.targetIds]));
  const edges = [...graph.edges.values()].filter(edge => edge.sourceFloor >= floorStart && edge.sourceFloor <= floorEnd && (eventIds.has(edge.fromId) || eventIds.has(edge.toId) || entityIds.has(edge.fromId) || entityIds.has(edge.toId)));
  for (const edge of edges) for (const id of [edge.fromId, edge.toId]) if (graph.entities.has(id)) entityIds.add(id);
  return { events, eventIds, entityIds, edges };
}

function chapterPayload(graph: ProjectedGraph, floorStart: number, floorEnd: number) {
  const { events, entityIds, edges } = chapterContext(graph, floorStart, floorEnd);
  return { floorStart, floorEnd, storyTimeSpan: formatFloorRangeTimeSpan(graph.timeline, floorStart, floorEnd),
    events: events.map(({ id, floorId, modality, atom, causalNotes, openLoop, actorIds, targetIds }) => {
      const clock = graph.timeline?.active ? graph.timeline.floorClocks.get(floorId) : undefined;
      return { id, floorId, ...(clock ? { floorTime: clock.spanLabel ?? clock.label } : {}), modality, atom, causalNotes, openLoop, actorIds, targetIds };
    }),
    edges,
    entities: [...graph.entities.values()].filter(entity => entityIds.has(entity.id)).map(({ id, name, kind, aliases, summary, lastFloor }) => ({
      id, name, kind,
      ...(lastFloor >= floorStart && lastFloor <= floorEnd ? { aliases, summary } : {}),
    })),
  };
}

export function buildChapterSummaryPrompt(graph: ProjectedGraph, floorStart: number, floorEnd: number) {
  return [
    { role: 'system' as const, content: '你是章节弧记忆压缩器，将输入图谱作为只读事实档案处理，直接输出单个合法 JSON 对象：{"title":"简短章节标题","summary":"150~250字阶段主线与关键转折","keyEntityIds":["从entities选取的核心实体ID"],"milestoneEventIds":["从events选取的1~5个关键事件ID"],"netStateChanges":["区间净状态变化"]}。严格依据输入事件与边归纳主线推进、关键转折与净状态变化，保持 FACT/CLAIM/BELIEF/PLAN 各自的认知边界，全部 ID 均取自输入名录。' },
    { role: 'user' as const, content: JSON.stringify(chapterPayload(graph, floorStart, floorEnd)) },
  ];
}

export function createChapterSummary(chatId: string, floorStart: number, floorEnd: number, activeFloorSwipes: ActivePaths, deltas: FloorDelta[], graph: ProjectedGraph, rawJson: string): ChapterSummaryNode {
  if (!Number.isInteger(floorStart) || !Number.isInteger(floorEnd) || floorStart < 0 || floorEnd < floorStart) throw new Error('章节楼层范围无效');
  const raw: unknown = parseModelJson(rawJson);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('章节摘要必须是 JSON 对象');
  const value = raw as Record<string, unknown>;
  for (const key of ['title', 'summary']) if (typeof value[key] !== 'string' || !(value[key] as string).trim()) throw new Error(`章节摘要 ${key} 不能为空`);
  for (const key of ['keyEntityIds', 'milestoneEventIds', 'netStateChanges']) if (!Array.isArray(value[key]) || !(value[key] as unknown[]).every(item => typeof item === 'string')) throw new Error(`章节摘要 ${key} 必须为字符串数组`);
  const { entityIds, eventIds } = chapterContext(graph, floorStart, floorEnd);
  const storyTimeSpan = formatFloorRangeTimeSpan(graph.timeline, floorStart, floorEnd);
  return {
    id: `CH_${floorStart}_${floorEnd}`, chatId, floorStart, floorEnd,
    ...computeChapterFingerprints(activeFloorSwipes, deltas, floorStart, floorEnd, graph),
    title: (value.title as string).trim(), summary: (value.summary as string).trim(),
    ...(storyTimeSpan ? { storyTimeSpan } : {}),
    keyEntityIds: [...new Set(value.keyEntityIds as string[])].filter(id => entityIds.has(id)),
    milestoneEventIds: [...new Set(value.milestoneEventIds as string[])].filter(id => eventIds.has(id)),
    netStateChanges: (value.netStateChanges as string[]).map(text => text.trim()).filter(Boolean),
    status: 'ok', createdAt: Date.now(),
  };
}

export class ChapterCompactor {
  constructor(private readonly llm: LlmClient, private readonly embeddings: EmbeddingClient) {}
  async compact(chatId: string, floorStart: number, floorEnd: number, activeFloorSwipes: ActivePaths, deltas: FloorDelta[], graph: ProjectedGraph, preset: LlmApiPreset, embeddingPreset?: EmbeddingApiPreset, signal?: AbortSignal): Promise<ChapterSummaryNode> {
    if (!chapterContext(graph, floorStart, floorEnd).events.length) throw new Error('所选楼层区间没有已同步的有效事件，无法生成章节弧');
    const raw = await this.llm.complete(preset, buildChapterSummaryPrompt(graph, floorStart, floorEnd), signal);
    signal?.throwIfAborted();
    const chapter = createChapterSummary(chatId, floorStart, floorEnd, activeFloorSwipes, deltas, graph, raw);
    if (embeddingPreset) {
      const [embedding] = await this.embeddings.embed(embeddingPreset, [`${chapter.title}\n${chapter.summary}\n${chapter.netStateChanges.join('\n')}`], signal);
      signal?.throwIfAborted();
      chapter.embedding = embedding;
    }
    return chapter;
  }
}
