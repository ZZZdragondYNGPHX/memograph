import type {
  ManualCovenantOverrides, SwipeBranchDiffReport, SwipeBranchSummary, SwipeChange,
  SwipeCovenant, SwipeEdge, SwipeFact, SwipeSimulationItem,
} from '../types/covenant';
import type { FloorDelta, ManualGraphOverrides } from '../types/graph';
import {
  createEmptyManualSimulationOverrides, type ManualSimulationOverrides, type SimulationDelta,
  type SimulationSettings, type SimulationSource,
} from '../types/simulation';
import { matchesBranchSourcePath, projectCovenants, type CovenantProjectionInput } from './covenantEngine';
import { canonicalJson, hashText } from './hash';
import { effectiveFloorDeltaStatus, isFloorDeltaValid } from './ledger';
import { projectSimulation, SIMULATION_GROUPS } from './simulationLedger';
import { projectGraphAsOfFloor } from './temporal';

export interface SwipeBranchDiffInput extends Pick<CovenantProjectionInput, 'hiddenFloorIds' | 'pairedUserHash'> {
  chatId: string;
  floorId: number;
  activeFloorSwipes: SimulationSource[];
  /** Cleaned prose, in host Swipe order, using the same text as extraction. */
  swipes: string[];
  deltas: FloorDelta[];
  simDeltas?: SimulationDelta[];
  manualOverrides: ManualGraphOverrides;
  manualSimOverrides?: ManualSimulationOverrides;
  manualCovenantOverrides?: ManualCovenantOverrides;
  simulationSettings?: SimulationSettings;
}

function changes<T>(before: Map<string, T>, after: Map<string, T>): SwipeChange<T>[] {
  const result: SwipeChange<T>[] = [];
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(id), current = after.get(id);
    if (previous === undefined) result.push({ id, after: current });
    else if (current === undefined) result.push({ id, before: previous });
    else if (canonicalJson(previous) !== canonicalJson(current)) result.push({ id, before: previous, after: current });
  }
  return result;
}

function projectBranch(input: SwipeBranchDiffInput, path: SimulationSource[], newest: Map<string, FloorDelta>, through: number) {
  const { chatId, simDeltas, simulationSettings } = input;
  const active = new Map(path.map(source => [source.floorId, source.swipeId]));
  const hashes = new Map<number, string>();
  const staleFloors = new Set<number>();
  const deltas: FloorDelta[] = [];
  for (const source of path) {
    const delta = newest.get(`${source.floorId}:${source.swipeId}`);
    const hash = source.proseHash ?? delta?.proseHash;
    if (hash !== undefined) hashes.set(source.floorId, hash);
    if (delta && (delta.status === 'stale_edit' || !delta.proseHash || delta.proseHash !== hash)) staleFloors.add(source.floorId);
    else if (isFloorDeltaValid(delta)) deltas.push(delta);
  }
  // This uses projectGraph and also trims imported future resolutions, invalidations and locks.
  const graph = projectGraphAsOfFloor(chatId, path, deltas, through, input.manualOverrides, {
    currentProseHashes: hashes, hiddenFloorIds: input.hiddenFloorIds, preserveDeletions: true,
    historical: input.activeFloorSwipes.some(source => source.floorId > input.floorId),
  });
  const projected = projectCovenants({ graph, deltas, activeFloorSwipes: path, manualOverrides: input.manualCovenantOverrides,
    hiddenFloorIds: input.hiddenFloorIds, pairedUserHash: input.pairedUserHash });
  const facts = new Map<string, SwipeFact>(), epistemic = new Map<string, SwipeEdge>(), states = new Map<string, SwipeEdge>();
  const covenants = new Map<string, SwipeCovenant>(), simulation = new Map<string, SwipeSimulationItem>();
  for (const { id, modality, atom, actorIds, targetIds, verbatimQuotes, openLoop } of graph.events.values()) {
    if (modality === 'FACT') facts.set(id, { atom, actorIds: [...actorIds].sort(), targetIds: [...targetIds].sort(), verbatimQuotes, openLoop });
  }
  for (const { id, kind, fromId, toId, label, detail, validFromFloor, invalidAtFloor } of graph.edges.values()) {
    const edge = { kind, fromId, toId, label, detail, validFromFloor, invalidAtFloor };
    if (kind === 'STATE') states.set(id, edge);
    else if (['KNOWS', 'MISBELIEVES', 'UNAWARE_OF', 'CONCEALS'].includes(kind)) epistemic.set(id, edge);
  }
  for (const record of projected.covenants.values()) {
    const last = record.history.at(-1);
    covenants.set(record.id, {
      title: record.title, lifecycle: record.lifecycle, signal: record.signal, meaning: record.meaning,
      expectedResponse: record.expectedResponse, offeredByEntityId: record.pendingOffer?.offeredByEntityId, vetoed: !!record.vetoed,
      participants: record.participants.map(({ entityId, status }) => ({ entityId, status })).sort((a, b) => a.entityId.localeCompare(b.entityId)),
      lastOutcome: last && { outcome: last.outcome, actorId: last.actorId, responderId: last.responderId, floorId: last.floorId },
    });
  }
  if (simDeltas && simulationSettings) {
    // A legacy path proves the index but cannot identify edited prose.
    const matchesPath = (sources?: SimulationSource[]) => matchesBranchSourcePath(sources, active, hashes)
      && !sources?.some(source => !source.proseHash && staleFloors.has(source.floorId));
    const matches = (value: { sourcePath?: SimulationSource[]; source?: SimulationSource }) =>
      matchesPath(value.sourcePath) && (!value.source || matchesPath([value.source]));
    const scopedDeltas = simDeltas.filter(delta => delta.chatId === chatId && active.get(delta.floorId) === delta.swipeId)
      .map(delta => ({ ...delta, ticks: delta.ticks.filter(tick => {
        const sources = tick.sourcePath ?? delta.sourcePath;
        return matchesPath(sources) && (!staleFloors.has(delta.floorId)
          || sources?.some(source => source.floorId === delta.floorId && source.proseHash));
      }).map(tick => ({
        ...tick, eventClocks: tick.eventClocks.filter(matches), causalBeats: tick.causalBeats.filter(matches),
        factionStates: tick.factionStates.filter(matches), npcAgendas: tick.npcAgendas.filter(matches),
      })) }));
    const manual = input.manualSimOverrides ?? createEmptyManualSimulationOverrides();
    const world = projectSimulation(chatId, path, scopedDeltas, {
      deletions: manual.deletions?.filter(matches), patches: manual.patches.filter(op => matches(op) && matches(op.patch)),
      lockedSnapshots: manual.lockedSnapshots.filter(op => matches(op) && (!op.item || matches(op.item))),
      vetoes: manual.vetoes.filter(matches), visibilityOverrides: manual.visibilityOverrides.filter(matches),
      directorSeeds: manual.directorSeeds.filter(matches), seedCancellations: manual.seedCancellations.filter(matches),
      timeOffsets: manual.timeOffsets.filter(matches),
    }, graph, simulationSettings);
    for (const group of SIMULATION_GROUPS) {
      for (const { id, source, sourcePath, ...item } of world[group].values()) simulation.set(`${group}:${id}`, { group, ...item });
    }
  }
  return { facts, epistemic, states, covenants, simulation, graph };
}

type Dimension = SwipeBranchDiffReport['divergences'][number];
const dimensions: Dimension[] = ['facts', 'epistemic', 'states', 'covenants', 'simulation'];

// Prefix IDs identify the same objects across branches. Only references to new
// branch-local nodes need remapping. Never substitute IDs inside dialogue or labels.
function signature(change: SwipeBranchSummary[Dimension][number], references: ReadonlyMap<string, string>) {
  const { id, before, after } = change;
  const ref = (key: string) => references.get(key) ?? key;
  let value = after;
  if (after && 'kind' in after) {
    value = { ...after, fromId: ref(after.fromId), toId: ref(after.toId) };
  } else if (after && 'atom' in after && after.openLoop) {
    value = { ...after, openLoop: { ...after.openLoop, id: ref(after.openLoop.id) } };
  } else if (after && 'group' in after) {
    value = { ...after, involvedEntityIds: after.involvedEntityIds?.slice().sort(),
      sourceEventIds: after.sourceEventIds?.map(ref).sort(), causeEventIds: after.causeEventIds?.map(ref).sort(),
      requiredStateEdgeIds: after.requiredStateEdgeIds?.map(ref).sort(),
      linkedOpenLoopId: after.linkedOpenLoopId && ref(after.linkedOpenLoopId) };
  }
  return canonicalJson([before && id, before, value]);
}

export function computeSwipeBranchDiff(input: SwipeBranchDiffInput): SwipeBranchDiffReport {
  const { chatId, floorId, activeFloorSwipes } = input;
  const prefix = activeFloorSwipes.filter(source => source.floorId < floorId).sort((a, b) => a.floorId - b.floorId);
  const newest = new Map<string, FloorDelta>();
  for (const delta of input.deltas) {
    if (delta.chatId !== chatId || delta.floorId > floorId) continue;
    const key = `${delta.floorId}:${delta.swipeId}`;
    if ((newest.get(key)?.extractedAt ?? -Infinity) <= delta.extractedAt) newest.set(key, delta);
  }
  const baseline = projectBranch(input, prefix, newest, Math.max(0, floorId - 1));
  const signatures = new Map(dimensions.map(key => [key, new Set<string>()]));
  const branches: SwipeBranchSummary[] = input.swipes.map((text, swipeId) => {
    const proseHash = hashText(text);
    const branchPath = [...prefix, { floorId, swipeId, proseHash }];
    const delta = newest.get(`${floorId}:${swipeId}`);
    const status = delta && (delta.status === 'stale_edit' || delta.proseHash !== proseHash) ? 'stale_edit' : effectiveFloorDeltaStatus(delta);
    const branch = projectBranch(input, branchPath, newest, floorId);
    const summary: SwipeBranchSummary = {
      swipeId, text, branchPath, status, facts: changes(baseline.facts, branch.facts),
      epistemic: changes(baseline.epistemic, branch.epistemic), states: changes(baseline.states, branch.states),
      covenants: changes(baseline.covenants, branch.covenants), simulation: changes(baseline.simulation, branch.simulation),
    };
    const references = new Map<string, string>();
    for (const event of branch.graph.events.values()) {
      if (event.floorId !== floorId) continue;
      const ref = canonicalJson([event.modality, event.atom, [...event.actorIds].sort(), [...event.targetIds].sort()]);
      references.set(event.id, ref);
      if (event.openLoop) references.set(event.openLoop.id, ref);
    }
    for (const edge of summary.states) {
      if (!edge.before && edge.after) references.set(edge.id, canonicalJson(edge.after));
    }
    for (const dimension of dimensions) {
      const values = summary[dimension].map(change => signature(change, references));
      signatures.get(dimension)!.add(canonicalJson(values.sort()));
    }
    return summary;
  });
  return { chatId, floorId, activeSwipeId: activeFloorSwipes.find(source => source.floorId === floorId)?.swipeId,
    branches, divergences: dimensions.filter(key => signatures.get(key)!.size > 1) };
}
