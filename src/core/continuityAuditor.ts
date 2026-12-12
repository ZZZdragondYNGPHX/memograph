import type { ContinuityAlert, CovenantParticipantKnowledge, CovenantRecord, ProjectedCovenantState } from '../types/covenant';
import type { EventNode, FloorDelta, FloorTimeMark, GraphEdge, ProjectedGraph } from '../types/graph';
import type { SimulationSource } from '../types/simulation';
import { tokenize } from './bm25';
import { canRelearnCovenant, projectCovenants } from './covenantEngine';
import { hashJson } from './hash';
import { getEdgeBeforeAlertGrant, getProjectionSource, resolveMergedEntityId } from './ledger';
import { buildStateSlotIndex } from './temporal';
import { normalizeFloorTimeMark } from './timeline';
import { normalizeForIndex } from './tokenizer';

export interface ContinuityAuditInput {
  delta: FloorDelta;
  preFloorGraph: ProjectedGraph;
  postFloorGraph: ProjectedGraph;
  covenants: ProjectedCovenantState;
  priorCovenants?: ProjectedCovenantState;
  manualFloorTimeMark?: FloorTimeMark | null;
  sourcePath?: SimulationSource[];
  now?: number;
}

const uncertain = /怀疑|猜测?|试探|不知(?:道|情)?|推测|假设|或许|可能|好像|似乎|也许|莫非|难道|是否|会不会|\b(?:guess|suspect|maybe|perhaps|might|wonder)\b/i;
const observed = /偷听|听见|听到|听闻|看见|看到|目击|目睹|发现/;
const witnessed = /亲眼|听说|获悉|得知|获知|读到|得到了消息|\b(?:saw|heard|learned|witnessed|discovered)\b/i;
const disclosed = /转述|告知|告诉|透露|揭露|揭示|坦白|展示|报信|通报|传达|出示|说明了|\b(?:told|revealed|informed|explained)\b/i;
const normalize = (text: string) => normalizeForIndex(text).replace(/[\s\p{P}]/gu, '');
const terms = (text: string) => new Set(tokenize(normalizeForIndex(text)).filter(token => token.length >= 2));
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter(term => b.has(term)).length;
const content = (event: EventNode) => [event.atom, ...event.verbatimQuotes].join(' ');
const genericTerms = /放在|在了|桌子|桌上|桌面|已经|正在|一个|这里|那里|刚才|自己|什么|东西|刚刚|现在|然后|看见|看到|说道|说了|答应|知道|这个|那个|起来|下来|上面|旁边|拿起|放下|手里/g;
const distinctiveTerms = (text: string) => new Set([...terms(text.replace(genericTerms, ' '))]
  .filter(term => !/[的了是我你他她它们这那有和也就都而着把被让给个还吗呢吧啊呀]/.test(term)));

const restricts = (edge: GraphEdge, actorId: string, event: EventNode) => edge.kind === 'CONCEALS'
  ? edge.fromId !== actorId && !event.actorIds.includes(actorId) : edge.fromId === actorId;

function actorBackground(graph: ProjectedGraph, actorId: string, restrictions: Map<string, GraphEdge[]>, floorId: number) {
  const familiar = new Set<string>();
  const knownEvents = new Set<string>(), backgroundEvents: EventNode[] = [];
  for (const edge of graph.edges.values()) {
    if (edge.sourceFloor > floorId || edge.validFromFloor > floorId) continue;
    if (['UNAWARE_OF', 'MISBELIEVES', 'CONCEALS'].includes(edge.kind)) continue;
    if (edge.fromId === actorId) {
      familiar.add(edge.toId);
      if (edge.kind === 'KNOWS' && (edge.invalidAtFloor ?? Infinity) > floorId) knownEvents.add(edge.toId);
    }
    if (edge.toId === actorId) familiar.add(edge.fromId);
  }
  for (const event of graph.events.values()) {
    if (event.floorId > floorId) continue;
    const actor = event.actorIds.includes(actorId), known = knownEvents.has(event.id);
    if (!actor && !event.targetIds.includes(actorId) && !known) continue;
    const restricted = restrictions.get(event.id)?.some(edge => restricts(edge, actorId, event));
    // Contact with an entity does not imply access to the narrative of the encounter.
    if (known || (actor && !restricted && (event.modality === 'FACT' || event.modality === 'BELIEF'))) backgroundEvents.push(event);
    if (restricted) continue;
    for (const id of [...event.actorIds, ...event.targetIds]) familiar.add(id);
  }
  const names = new Set<string>();
  for (const entity of graph.entities.values()) {
    if ((entity.kind === 'item' || entity.kind === 'concept') && !familiar.has(entity.id)) continue;
    for (const name of [entity.name, ...entity.aliases]) if (name.trim()) names.add(normalizeForIndex(name.trim()));
  }
  const longestFirst = [...names].sort((a, b) => b.length - a.length);
  const strip = (text: string) => {
    let result = normalizeForIndex(text);
    for (const name of longestFirst) if (result.includes(name)) result = result.replaceAll(name, ' ');
    return result;
  };
  const familiarTerms = new Set<string>();
  for (const event of backgroundEvents) {
    const scoped = knownEvents.has(event.id) ? event : actorEvent(event, actorId, graph, strip);
    for (const term of distinctiveTerms(strip(content(scoped)))) familiarTerms.add(term);
  }
  return { familiar, familiarTerms, strip };
}

const compound = /^(?:[寒过秋初深入凛隆严暖立暮]冬|[春夏秋冬][季天日夜末]|冬至|[森树丛竹山密]林|林[荫地间木])$/;
function eventMentions(event: EventNode, actorId: string, graph: ProjectedGraph) {
  const actors = new Set([...event.actorIds, actorId]);
  const names = [...new Set([...actors, ...event.targetIds])].flatMap(id => {
    const entity = graph.entities.get(id);
    return entity ? [entity.name, ...entity.aliases].map((name, rank) => ({ id, rank, name: normalizeForIndex(name.trim()) })) : [];
  }).filter(item => item.name).sort((a, b) => b.name.length - a.name.length || a.rank - b.rank);
  return (part: string) => {
    const text = normalizeForIndex(part);
    // NFKC can expand punctuation such as “…” before a name. Slice evidence at original offsets.
    const offsets: number[] = [];
    if (text.length !== part.length) {
      for (const unit of part.matchAll(/.\p{M}*/gu)) {
        const length = normalizeForIndex(unit[0]).length;
        for (let i = 0; i < length; i++) offsets.push(unit.index!);
      }
      offsets.push(part.length);
    }
    const matches: { id: string; start: number; end: number }[] = [];
    for (let start = 0; start < text.length;) {
      const match = names.find(item => text.startsWith(item.name, start));
      if (!match) { start++; continue; }
      const end = start + match.name.length;
      // Consume the entire surface, including targets, before considering a shorter alias.
      const insideWord = match.name.length === 1 && (compound.test(text.slice(start - 1, end)) || compound.test(text.slice(start, end + 1)));
      if (actors.has(match.id) && !insideWord) matches.push({ id: match.id, start: offsets[start] ?? start, end: offsets[end] ?? end });
      start = end;
    }
    return matches;
  };
}

const joint = /^(?:和|与|跟|同|及|、|一起|共同|一同|两人|二人|双方)$/;
const introduction = /^(?:与此同时|此时此刻|随后|接着|然后|之后|此时|这时|同时|片刻后?|不久后?|次日|翌日|隔日|次晨|次晚|当晚|当日|当天|第二天|稍后|旋即|转瞬|须臾|顷刻|突然|忽然|立刻|马上|随即|于是|却|但是|但|而|然而|不过|只见|另一边)/;
const objectLead = /^(?:把|将|对|向|给|朝|令|让|被|替|为|关于|有关|针对|堵截|偷拍|监视|跟踪|尾随|调查|隐瞒|瞒着|避开)/;
function introducesSubject(gap: string): boolean {
  while (gap) {
    const lead = gap.match(introduction);
    if (!lead) break;
    gap = gap.slice(lead[0].length).trimStart();
  }
  return !gap || (!objectLead.test(gap) && /^[^\s，,：:；;—]{1,8}[的之里内外中旁前后时]$/.test(gap));
}

function actorClauses(text: string, actorId: string, mentions: ReturnType<typeof eventMentions>) {
  const own: string[] = [], others: string[] = [];
  let named = false;
  for (const part of text.split(/[；;。\n]+/)) {
    const actors = mentions(part);
    if (actors.length) named = true;
    let start = 0, first = 0, right = 0;
    const attribute = (end: number, limit: number) => {
      const clause = part.slice(start, end).trim();
      if (!clause) return;
      if (first === limit || actors[first].id === actorId) { own.push(clause); return; }
      for (let i = first + 1; i < limit; i++) {
        const subject = actors[i];
        if (subject.id !== actorId) continue;
        const prefix = part.slice(actors[i - 1].end, subject.start).trim();
        const suffix = part.slice(subject.end, end).trim();
        if (joint.test(prefix) || (!prefix && /^(?:一起|共同|一同|两人|二人|双方)/.test(suffix))) {
          own.push(clause);
          return;
        }
        const predicate = normalize(suffix.split(/[,，]/, 1)[0]);
        if ((observed.test(prefix) || /拍下|拍到|录下|察觉/.test(prefix)) && predicate.length >= 2 && !predicate.startsWith('的')) {
          others.push(part.slice(start, subject.start));
          own.push(part.slice(subject.start, end));
          return;
        }
      }
      others.push(clause);
    };
    for (const separator of part.matchAll(/[:：]|—+|[,，]/g)) {
      const index = separator.index!, next = index + separator[0].length;
      while (right < actors.length && actors[right].start < index) right++;
      if (first === right || right === actors.length || actors[first].id === actors[right].id) continue;
      // Keep an introduction with its quote, and a subjectless continuation with its action.
      const gap = part.slice(next, actors[right].start).trim();
      if (/[,，]/.test(separator[0]) ? !introducesSubject(gap) : /[:：—,，]/.test(gap)) continue;
      attribute(index, right);
      start = next;
      first = right;
    }
    attribute(part.length, actors.length);
  }
  return { own, others, named };
}

function actorEvent(event: EventNode, actorId: string, graph: ProjectedGraph, strip: (text: string) => string): EventNode {
  if (event.actorIds.length < 2) return event;
  const mentions = eventMentions(event, actorId, graph);
  const { own, others } = actorClauses(event.atom, actorId, mentions);
  const atom = others.length ? own.join('；') : event.atom;
  if (!event.verbatimQuotes.length) return { ...event, atom };
  const ownTerms = distinctiveTerms(strip(atom)), otherTerms = distinctiveTerms(strip(others.join('；')));
  const verbatimQuotes = event.verbatimQuotes.flatMap(quote => {
    const scoped = actorClauses(quote, actorId, mentions);
    if (scoped.others.length) return scoped.own;
    if (!others.length || scoped.named) return [quote];
    if (!own.length) return [];
    const quoteTerms = distinctiveTerms(strip(quote));
    return overlap(quoteTerms, otherTerms) <= overlap(quoteTerms, ownTerms) ? [quote] : [];
  });
  return { ...event, atom, verbatimQuotes };
}

function referencesSecret(secret: EventNode, event: EventNode, graph: ProjectedGraph, background: ReturnType<typeof actorBackground>): 'direct' | 'overlap' | false {
  const { familiar, familiarTerms, strip } = background;
  // A narrative qualifier can describe a tentative guess, even when the extractor attached a quote.
  const tentative = uncertain.test(event.atom);
  const text = tentative ? event.atom : content(event);
  const normalized = normalize(text);
  for (const id of secret.targetIds) {
    const entity = graph.entities.get(id);
    if (entity?.kind !== 'item' || familiar.has(id)) continue;
    if ([entity.name, ...entity.aliases].some(name => {
      const phrase = normalize(name);
      return phrase.length >= 3 && normalized.includes(phrase) && (event.targetIds.includes(id) || phrase.length >= 4);
    })) return 'direct';
  }
  const stripped = strip(text), normalizedText = normalize(stripped);
  const source = new Set<string>();
  for (const [index, phrase] of [secret.atom, ...secret.verbatimQuotes].entries()) {
    const clean = strip(phrase), cleanNormalized = normalize(clean), tokens = distinctiveTerms(clean);
    if (Array.from(cleanNormalized).length < 5) continue;
    // An exact quoted code may have only one distinctive term. Never pool such weak fragments.
    if (tokens.size < (index === 0 ? 2 : 1)) continue;
    if (normalizedText.includes(cleanNormalized)) return 'direct';
    if (tokens.size >= 2) for (const token of tokens) if (!familiarTerms.has(token)) source.add(token);
  }
  if (tentative) return false;
  const scopedTokens = distinctiveTerms(stripped), hits = overlap(source, scopedTokens);
  if (/[?？]/.test(text) && hits < 5) return false;
  return hits >= 3 && (hits >= source.size * 0.45 || (hits >= 5 && hits >= Math.min(source.size, scopedTokens.size) * 0.35))
    ? 'overlap' : false;
}

function sameDescription(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  if (normalize(a) === normalize(b)) return true;
  const left = terms(a), right = terms(b), common = overlap(left, right);
  return common >= 3 && 2 * common >= 0.8 * (left.size + right.size);
}

type Finding = Pick<ContinuityAlert, 'kind' | 'severity' | 'title' | 'summary' | 'evidence' | 'epistemicMatch' |
  'involvedEntityIds' | 'relatedEventIds' | 'relatedEdgeIds' | 'relatedCovenantId'>;

export function auditFloorContinuity(input: ContinuityAuditInput): ContinuityAlert[] {
  const { delta, preFloorGraph: pre, postFloorGraph: post, covenants } = input;
  const { floorId, swipeId } = delta;
  const sourcePath: SimulationSource[] = (input.sourcePath ?? post.activeFloorSwipes)
    .filter(source => source.floorId < floorId).sort((a, b) => a.floorId - b.floorId).map((source: SimulationSource) => {
      const proseHash = source.proseHash ?? post.floorProseHashes?.get(source.floorId) ?? pre.floorProseHashes?.get(source.floorId);
      return { ...source, ...(proseHash ? { proseHash } : {}) };
    });
  sourcePath.push({ floorId, swipeId, proseHash: delta.proseHash });
  const alerts = new Map<string, ContinuityAlert>();
  const emit = (key: string[], finding: Finding) => {
    const id = `${finding.kind}::${floorId}::${swipeId}::${hashJson(key)}`;
    if (!alerts.has(id)) alerts.set(id, {
      ...finding, id, floorId, swipeId, resolution: 'open', createdAt: input.now ?? delta.extractedAt, sourcePath,
    });
  };
  const name = (id: string) => post.entities.get(id)?.name ?? pre.entities.get(id)?.name ?? id;
  const invalidated = new Set(delta.invalidateEdgeIds.map(item => item.edgeId));
  const active = (edge: GraphEdge) => (edge.invalidAtFloor ?? Infinity) > floorId && edge.validFromFloor <= floorId && edge.sourceFloor <= floorId;
  const newEdges = delta.upsertEdges.filter(edge => active(edge) && !invalidated.has(edge.id));
  const priorRestrictions = new Map<string, GraphEdge[]>();
  const known = new Map<string, Set<string>>();
  const addKnowledge = (edge: GraphEdge) => {
    const events = known.get(edge.fromId) ?? new Set<string>();
    events.add(edge.toId);
    known.set(edge.fromId, events);
  };
  for (const projected of pre.edges.values()) {
    // A grant ends the old restriction in the graph, but once knowledge expires the
    // original restriction still identifies which secrets the auditor must check.
    const edge = getEdgeBeforeAlertGrant(projected);
    if (!active(edge)) continue;
    if (edge.kind === 'KNOWS') addKnowledge(edge);
    else if (['UNAWARE_OF', 'MISBELIEVES', 'CONCEALS'].includes(edge.kind)) {
      const restrictions = priorRestrictions.get(edge.toId) ?? [];
      restrictions.push(edge);
      priorRestrictions.set(edge.toId, restrictions);
    }
  }
  for (const edge of newEdges) if (edge.kind === 'KNOWS') addKnowledge(edge);

  const priorAlerts = (input.priorCovenants ?? covenants).alerts;
  const backgrounds = new Map<string, ReturnType<typeof actorBackground>>();
  for (const [secretId, restrictions] of priorRestrictions) {
    const secret = pre.events.get(secretId);
    if (!secret) continue;
    const open = new Map<string, ContinuityAlert[]>(), dismissed = new Set<string>();
    for (const alert of priorAlerts) {
      if (alert.floorId >= floorId || alert.kind !== 'epistemic_leak' || alert.relatedEventIds[0] !== secretId) continue;
      for (const actor of alert.involvedEntityIds) {
        const canonical = resolveMergedEntityId(actor, pre.manualOverrides.mergedEntities);
        if (alert.resolution === 'open') {
          const prior = open.get(canonical) ?? [];
          prior.push(alert);
          open.set(canonical, prior);
        }
        if (alert.resolution === 'dismissed') dismissed.add(canonical);
      }
    }
    for (const event of delta.upsertEvents) {
      if (event.id === secretId) continue;
      for (const actor of event.actorIds) {
        if (known.get(actor)?.has(secretId)) continue;
        const evidence = restrictions.filter(edge => restricts(edge, actor, secret));
        if (!evidence.length) continue;
        const background = backgrounds.get(actor) ?? actorBackground(pre, actor, priorRestrictions, floorId);
        backgrounds.set(actor, background);
        const scoped = actorEvent(event, actor, post, background.strip);
        const match = referencesSecret(secret, scoped, pre, background);
        if (!match || (match === 'overlap' && (dismissed.has(actor) || open.has(actor)))) continue;
        if (match === 'direct' && open.get(actor)?.some(alert => {
          const previous = pre.events.get(alert.relatedEventIds[1]);
          // A solo assertion adds attribution even if the same words appeared in a group scene.
          if (previous && previous.actorIds.length > 1 && event.actorIds.length === 1) return false;
          if (alert.epistemicMatch) return alert.epistemicMatch === 'direct';
          // Older alerts have no match classification. Never count the quoted source as the actor's statement.
          const prior = previous ? actorEvent(previous, actor, pre, background.strip)
            : { ...scoped, atom: alert.evidence.split(' → ').at(-1)!, verbatimQuotes: [], targetIds: [] };
          return referencesSecret(secret, prior, pre, background) === 'direct';
        })) continue;
        const transition = delta.upsertEvents.some(other => {
          const attributed = other === event ? scoped
            : other.actorIds.includes(actor) ? actorEvent(other, actor, post, background.strip) : other;
          const text = content(attributed);
          if (uncertain.test(text) || /[?？]/.test(text)) return false;
          const recipient = disclosed.test(text) && (other.targetIds.includes(actor)
            || (!other.actorIds.includes(actor) && eventMentions(other, actor, post)(text).some(match => match.id === actor)));
          const witness = other.actorIds.includes(actor) && (observed.test(text) || witnessed.test(text));
          return (recipient || witness) && (other.targetIds.includes(secretId) || referencesSecret(secret, attributed, pre, background));
        });
        if (!transition) emit([actor, secretId, event.id], {
          kind: 'epistemic_leak', severity: 'high', title: '角色可能越权知情',
          summary: `${name(actor)}直接引用了尚未获知或曾误信的内容，本楼未见知情过渡。`,
          evidence: `${content(secret)} → ${content(scoped)}`, epistemicMatch: match, involvedEntityIds: [actor],
          relatedEventIds: [secretId, event.id], relatedEdgeIds: evidence.map(edge => edge.id),
        });
      }
    }
  }

  const additions = newEdges.filter(edge => {
    const old = pre.edges.get(edge.id);
    return !old || !active(old) || old.kind !== edge.kind || old.fromId !== edge.fromId || old.toId !== edge.toId || old.label !== edge.label;
  });
  for (const edge of additions) {
    if (edge.kind !== 'CONTRADICTS') continue;
    const fact = pre.events.get(edge.toId);
    if (fact?.modality !== 'FACT') continue;
    const challenger = post.events.get(edge.fromId);
    if (challenger?.modality !== 'FACT' || challenger.floorId !== floorId) continue;
    emit(['fact', edge.id, fact.id], {
      kind: 'canon_contradiction', severity: fact.locked ? 'high' : 'medium', title: '既成事实被反驳',
      summary: `本楼出现与${fact.locked ? '锁定' : '已有'}事实相矛盾的叙述。`, evidence: `${fact.atom} → ${challenger?.atom || edge.label}`,
      involvedEntityIds: [...new Set([...fact.actorIds, ...(challenger?.actorIds ?? [])])],
      relatedEventIds: [fact.id, edge.fromId], relatedEdgeIds: [edge.id],
    });
  }
  const states = additions.filter(edge => edge.kind === 'STATE');
  if (states.length) {
    const prior = buildStateSlotIndex(pre);
    // Index only this floor so inferred supersession cannot hide the previous active slot.
    const added = buildStateSlotIndex({ ...post, edges: new Map(states.map(edge => [edge.id, edge])) });
    for (const subject of new Set(states.flatMap(edge => [edge.fromId, edge.toId]))) {
      for (const next of added.getStateHistory(subject)) {
        for (const old of prior.getCurrentStates(subject, next.slotPredicate)) {
          if (old.scope !== next.scope || invalidated.has(old.edge.id)) continue;
          const lifeConflict = next.slotPredicate === 'life' && /死亡|已死|dead/i.test([old.edge.label, name(old.valueId)].join(' '))
            && /存活|活着|alive/i.test([next.edge.label, name(next.valueId)].join(' '))
            && !delta.upsertEvents.some(event => event.modality === 'FACT' && [...event.actorIds, ...event.targetIds].includes(subject)
              && /复活|起死回生|死而复生|死而复活|resurrect|revived/i.test(content(event)));
          if (!old.edge.locked && !lifeConflict) continue;
          if (old.valueId === next.valueId && !lifeConflict) continue;
          emit(['state', old.edge.id, next.edge.id], {
            kind: 'canon_contradiction', severity: 'high',
            title: '同一状态出现互斥值', summary: `${name(subject)}的旧状态未失效，本楼又出现冲突状态。`,
            evidence: `${old.edge.label} ${name(old.valueId)} → ${next.edge.label} ${name(next.valueId)}`,
            involvedEntityIds: [...new Set([subject, old.valueId, next.valueId])], relatedEventIds: [], relatedEdgeIds: [old.edge.id, next.edge.id],
          });
        }
      }
    }
  }

  const updates = delta.covenantUpdates ?? [];
  // The supplied covenant projection already includes this floor. Recover overwritten knowledge
  // only when a response and a knowledge change share a floor, then replay in extraction order.
  const preSource = getProjectionSource(pre);
  const priorRecords = input.priorCovenants?.covenants ?? (preSource && updates.some(update => update.outcome === 'answered' || update.outcome === 'intercepted')
    && updates.some(update => update.newKnowledgeStatus || update.outcome === 'learned' || update.outcome === 'revoked')
    ? projectCovenants({ graph: pre, deltas: preSource.deltas, manualOverrides: covenants.manualOverrides }).covenants : undefined);
  const informed = new Map<string, Map<string, CovenantParticipantKnowledge>>();
  const missed = (record: CovenantRecord, evidence: string, actorId?: string) => emit(['missed', record.id], {
    kind: 'covenant_missed', severity: 'medium', title: '默契未获回应', summary: `「${record.title}」被错过或明确拒绝。`,
    evidence, involvedEntityIds: actorId ? [actorId] : record.initiatorIds, relatedEventIds: record.sourceEventIds, relatedCovenantId: record.id,
  });
  for (const update of updates) {
    const record = covenants.covenants.get(update.covenantId);
    const evidence = update.evidenceEventId ? post.events.get(update.evidenceEventId) : undefined;
    if (!record || (update.evidenceEventId && (!evidence || evidence.floorId > floorId))) continue;
    const actor = update.responderId?.trim() || update.actorId?.trim();
    if (update.outcome === 'missed' || update.outcome === 'refused') missed(record, update.detail || record.signal, actor);
    if (!actor) continue;
    const roster = informed.get(record.id) ?? new Map<string, CovenantParticipantKnowledge>();
    informed.set(record.id, roster);
    const prior = roster.get(actor) ?? priorRecords?.get(record.id)?.participants.find(person => person.entityId === actor)
      ?? record.participants.find(person => person.entityId === actor && (person.acquiredAtFloor < floorId || person.status === 'originator'));
    const authorized = prior ? prior.status === 'originator' || prior.status === 'learned'
      : record.sourceEventIds.some(id => known.get(actor)?.has(id));
    if ((update.outcome === 'answered' || update.outcome === 'intercepted') && !authorized) {
      emit(['breach', record.id, actor], {
        kind: 'covenant_breach', severity: 'high', title: '默契回应缺少知情依据',
        summary: `${name(actor)}回应了「${record.title}」，但没有缔结或习得记录。`, evidence: update.detail || update.signalText || record.signal,
        involvedEntityIds: [actor], relatedEventIds: [...record.sourceEventIds, ...(update.evidenceEventId ? [update.evidenceEventId] : [])],
        relatedCovenantId: record.id,
      });
      continue;
    }
    const status = update.newKnowledgeStatus ?? (update.outcome === 'learned' || update.outcome === 'revoked' ? update.outcome : undefined);
    if ((update.outcome === 'learned' || status === 'learned') && !canRelearnCovenant(prior, evidence)) continue;
    if (status) roster.set(actor, { entityId: actor, status, acquiredAtFloor: floorId });
  }
  for (const record of covenants.covenants.values()) {
    const entry = record.history.find(item => item.floorId === floorId && item.swipeId === swipeId && (item.outcome === 'missed' || item.outcome === 'refused'));
    if (entry) missed(record, entry.note || record.signal, entry.responderId ?? entry.actorId);
  }

  const reopened = delta.upsertEvents.filter(event => event.openLoop?.status === 'open' && !delta.resolveLoopIds.some(patch => patch.eventId === event.id));
  if (reopened.length) {
    const resolved = [...pre.events.values()].filter(event => event.openLoop?.status === 'resolved');
    for (const event of reopened) {
      const loop = event.openLoop!;
      const previous = resolved.find(item => item.openLoop!.id === loop.id) ??
        resolved.find(item => sameDescription(item.openLoop!.description, loop.description));
      if (previous) emit(['loop', previous.id, event.id], {
        kind: 'timeline_paradox', severity: 'medium', title: '已结案伏笔重新开启',
        summary: '本楼重新声明了已结案的伏笔。', evidence: `${previous.openLoop!.description} → ${loop.description}`,
        involvedEntityIds: [...new Set([...previous.actorIds, ...event.actorIds])], relatedEventIds: [...new Set([previous.id, event.id])],
      });
    }
  }
  const mark = normalizeFloorTimeMark(delta.timeMark);
  const key = `${floorId}:${swipeId}`;
  const override = input.manualFloorTimeMark !== undefined ? input.manualFloorTimeMark
    : Object.hasOwn(post.manualOverrides.floorTimeMarks ?? {}, key) ? post.manualOverrides.floorTimeMarks![key]
    : pre.manualOverrides.floorTimeMarks?.[key];
  const lockedMark = normalizeFloorTimeMark(override);
  if (mark && (override === null || (lockedMark && (Object.keys(lockedMark) as (keyof FloorTimeMark)[])
    .some(field => lockedMark[field] !== mark[field])))) {
    const previous = JSON.stringify(lockedMark ?? null), next = JSON.stringify(mark);
    emit(['time', previous, next], {
      kind: 'timeline_paradox', severity: 'high', title: '人工时间锁冲突', summary: '本楼重新抽取的时间标记与人工设置冲突。',
      evidence: `${previous} → ${next}`, involvedEntityIds: [], relatedEventIds: [],
    });
  } else if (mark?.anchor && override === undefined) {
    const previousClock = [...(pre.timeline?.floorClocks.values() ?? [])].at(-1);
    const anchor = pre.timeline?.milestones.filter(clock => clock.overridden && clock.anchor && (clock.floorId === floorId
      || (!mark.jump && !mark.days && clock.phase === previousClock?.phase && clock.day === previousClock.day))).at(-1);
    const locked = anchor?.anchor;
    if (locked && mark.anchor !== locked) emit(['anchor', locked, mark.anchor], {
      kind: 'timeline_paradox', severity: 'high', title: '时间锚点冲突', summary: '本楼的时间标记与人工锁定的锚点冲突。',
      evidence: `${locked} → ${mark.anchor}`, involvedEntityIds: [], relatedEventIds: [],
    });
  }
  return [...alerts.values()];
}
