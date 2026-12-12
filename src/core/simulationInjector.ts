import type { ProjectedGraph } from '../types/graph';
import type { RecallPerspective } from '../types/recall';
import { collectSimulationEntityIds, isSimulationEnabledForChat, type CausalBeat, type ProjectedSimulation, type SimulationInjectionSnapshot, type SimulationItem, type SimulationSettings } from '../types/simulation';
import { resolvePerspectiveView } from './cognitiveStage';
import { estimateTokens } from './wireEncoder';

export interface SimulationInjectionInput {
  chatId: string; simulation: ProjectedSimulation; settings: SimulationSettings;
  activeEntityIds?: string[]; graph?: ProjectedGraph;
  perspective?: RecallPerspective;
  asOfFloor?: number;
  epistemicHiddenIds?: ReadonlySet<string>;
  secretTextGuard?: (text: string) => boolean;
  bodyClockLabel?: string;
}
export function encodeSimulationInjection({ chatId, simulation, settings, activeEntityIds, graph, perspective,
  asOfFloor, epistemicHiddenIds, secretTextGuard, bodyClockLabel }: SimulationInjectionInput): SimulationInjectionSnapshot {
  const snapshot: SimulationInjectionSnapshot = { chatId, promptText: '', estimatedTokens: 0, injectedItemIds: [], suppressedLatentCount: 0 };
  if (!isSimulationEnabledForChat(settings, chatId) || settings.injectStyle === 'silent') return snapshot;
  const restricted = perspective?.mode === 'character';
  const view = restricted && graph && (!epistemicHiddenIds || !secretTextGuard)
    ? resolvePerspectiveView(graph, perspective, asOfFloor) : undefined;
  const hidden = restricted ? epistemicHiddenIds ?? view?.excludedIds : undefined;
  const containsSecret = restricted ? secretTextGuard ?? view?.containsSecretText : undefined;
  if (restricted && (!hidden || !containsSecret || !perspective.entityIds?.length)) return snapshot;
  const hiddenLoops = new Set<string>();
  if (hidden?.size && graph) for (const event of graph.events.values()) {
    if (event.openLoop && hidden.has(event.id)) hiddenLoops.add(event.openLoop.id);
  }
  const visible = (item: CausalBeat) => {
    if (asOfFloor !== undefined && item.source && item.source.floorId > asOfFloor) return false;
    if (!hidden) return true;
    if (item.linkedOpenLoopId && (hidden.has(item.linkedOpenLoopId) || hiddenLoops.has(item.linkedOpenLoopId))) return false;
    return ![...collectSimulationEntityIds(item), ...item.sourceEventIds ?? [], ...item.causeEventIds ?? [],
      ...item.requiredStateEdgeIds ?? []].some(id => hidden.has(id));
  };
  const all: Array<{ item: SimulationItem; kind: string }> = [
    ...(settings.modules.dynamicEvents ? [...simulation.eventClocks.values()].map(item => ({ item, kind: '事件' })) : []),
    ...(settings.modules.causalRipple ? [...simulation.causalBeats.values()].map(item => ({ item, kind: '涟漪' })) : []),
    ...(settings.modules.npcAutonomy ? [...simulation.npcAgendas.values()].map(item => ({ item, kind: '人物迹象' })) : []),
    ...(settings.modules.factionDynamics ? [...simulation.factionStates.values()].map(item => ({ item, kind: '势力表征' })) : []),
  ];
  snapshot.suppressedLatentCount = all.filter(({ item }) => item.visibility === 'latent').length;
  const currentFloor = graph ? Math.max(-1, ...graph.activeFloorSwipes.map(path => path.floorId)) : -1;
  const active = new Set(activeEntityIds ?? [...(graph?.events.values() ?? [])].filter(event => event.floorId === currentFloor).flatMap(event => [...event.actorIds, ...event.targetIds]));
  const related = (item: SimulationItem) => collectSimulationEntityIds(item).some(id => active.has(id));
  const candidates = all.filter(({ item }) => item.status === 'active' && (item.visibility === 'rumor' || item.visibility === 'surfaced') && visible(item))
    .sort((a, b) => Number(related(b.item)) - Number(related(a.item)) || Number(b.item.visibility === 'surfaced') - Number(a.item.visibility === 'surfaced') || a.item.id.localeCompare(b.item.id));
  const header = 'ChronoWeave World Live\n';
  const guard = settings.injectStyle === 'proactive'
    ? '\n通过角色当下能察觉的迹象顺势带出背景变化，将决定权与主线走向留给玩家。'
    : '\n在场景自然相关时轻描淡写带过即可，只写角色当下能察觉的迹象，将决定权与主线走向留给玩家。';
  const lines: string[] = [];
  const clock = simulation.effectiveClock;
  if (clock && (asOfFloor === undefined || clock.floorId <= asOfFloor) && clock.label !== (bodyClockLabel ?? graph?.timeline?.currentClock)) {
    const line = `当前推演时钟：${clock.label}${clock.anchor ? `（${clock.anchor}）` : ''}`;
    if (!containsSecret?.(line) && estimateTokens(header + line + guard) <= settings.injectTokenBudget) lines.push(line);
  }
  for (const { item, kind } of candidates) {
    const summary = item.observableSummary;
    if (!summary?.trim() || containsSecret?.(summary) || containsSecret?.(item.id)) continue;
    const line = `${item.visibility === 'rumor' ? '风声' : kind}：${summary.trim()}`;
    const text = header + [...lines, line].join('\n') + guard;
    if (estimateTokens(text) > settings.injectTokenBudget) continue;
    lines.push(line); snapshot.injectedItemIds.push(item.id);
  }
  if (lines.length) {
    snapshot.promptText = header + lines.join('\n') + guard;
    snapshot.estimatedTokens = estimateTokens(snapshot.promptText);
  }
  return snapshot;
}
