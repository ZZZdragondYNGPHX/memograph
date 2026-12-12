import { parseFloorTimeMark } from './timeline';
import type { CovenantDeltaUpdate, CovenantDraftInput, CovenantKind, CovenantOutcomeKind, CovenantRecord } from '../types/covenant';
import type { EntityNode, EventNode, EvidenceSpan, FloorDelta, GraphEdge, ProjectedGraph, RetrievalCuesV1 } from '../types/graph';
import type { EmbeddingApiPreset, LlmApiPreset } from '../types/settings';
import { hashInput, hashJson, hashPairedUser, hashText } from './hash';
import { EmbeddingClient, LlmClient, type LlmMessage } from './llmClient';
import { tokenize } from './bm25';
import { selectExtractionContext } from './contextSelector';
import { devLogger, redactText, type DevLogger } from './devLogger';

const normalizeAtom = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '').replace(/\s+/g, ' ').trim();
const atomTokens = (text: string) => text.match(/[\p{Script=Han}]|[\p{L}\p{N}_]+/gu) ?? [];
function isReorderedPermutation(a: string, b: string): boolean {
  if (a === b) return false;
  const left = atomTokens(a), right = atomTokens(b);
  if (left.length < 2 || left.length !== right.length) return false;
  if (left.every((word, index) => word === right[index])) return false;
  const sortedLeft = [...left].sort(), sortedRight = [...right].sort();
  return sortedLeft.every((word, index) => word === sortedRight[index]);
}
function orderedSimilarity(a: string, b: string): number {
  const left = atomTokens(a), right = atomTokens(b);
  if (!left.length || !right.length) return 0;
  const row = new Array<number>(right.length + 1).fill(0);
  for (const word of left) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j++) {
      const previous = row[j];
      row[j] = word === right[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
      diagonal = previous;
    }
  }
  return 0.8 * 2 * row[right.length] / (left.length + right.length) + 0.1 * Number(left[0] === right[0]) + 0.1 * Number(left.at(-1) === right.at(-1));
}
function bigramDice(a: string, b: string): number {
  const grams = (value: string) => { const counts = new Map<string, number>(); const chars = Array.from(value); for (let i = 1; i < chars.length; i++) { const pair = chars[i - 1] + chars[i]; counts.set(pair, (counts.get(pair) ?? 0) + 1); } return counts; };
  if (a === b) return 1;
  const left = grams(a), right = grams(b);
  const overlap = [...left].reduce((sum, [gram, count]) => sum + Math.min(count, right.get(gram) ?? 0), 0);
  return 2 * overlap / Math.max(1, Array.from(a).length + Array.from(b).length - 2);
}

export interface ExtractionInput {
  chatId: string; floorId: number; swipeId: number;
  cleanedProse: string; previousProse: string[];
  mvuSnapshot: unknown; mvuDiff?: string;
  graph: ProjectedGraph;
  previousDelta?: FloorDelta;
  role: 'user' | 'assistant'; speaker: string;
  pairedUserMessage?: { floorId: number; speaker: string; cleanedProse: string };
  extractCovenants?: boolean;
  activeCovenants?: readonly CovenantRecord[];
}
const covenantPrompt = `

可选默契字段（仅在本楼明确缔结、学习、发起、回应、截胡、拒绝、改写或解除私人暗号/仪式/专属约定时输出，常规剧情省略）：
- covenants:[{"id":"临时ID","title":"默契名","kind":"secret_signal|shared_ritual|private_pact|taboo_boundary|code_phrase","signal":"可观察暗号或动作","meaning":"真实含义","expectedResponse":"约定回应","triggerContext":"适用情境","sceneCues":["情境触发词"],"initiatorIds":["可发起实体ID"],"participantIds":["知情实体ID"],"sourceEventId":"关联事件ID","originQuote":"原话"}]（只收录正文明确形成的专属暗号、私下约定、共同仪式或禁忌边界，禁止臆造普通寒暄）。
- covenantUpdates:[{"covenantId":"已有默契ID","outcome":"initiated|answered|intercepted|missed|refused|modified|learned|revoked","actorId":"触发或学习角色ID","responderId":"回应或截胡角色ID","evidenceEventId":"关联事件ID","detail":"可选说明","signalText":"改写后的新暗号（仅 modified 时填写）","newKnowledgeStatus":"learned|suspected|misunderstood|revoked"}]（对照输入 activeCovenants，仅在正文有明确证据时输出；answered/intercepted 必须提供合法 actorId 或 responderId；第三方通过听闻/录音/目击得知约定时填 outcome:"learned" 或 newKnowledgeStatus:"misunderstood"）。`;

function activeCovenants(input: ExtractionInput) {
  if (!input.extractCovenants) return [];
  return (input.activeCovenants ?? []).filter(record => !record.vetoed && record.lifecycle !== 'retired' && record.lifecycle !== 'broken')
    .sort((a, b) => Number(b.lifecycle === 'awaiting_response') - Number(a.lifecycle === 'awaiting_response')
      || (b.lastTriggeredFloor ?? -1) - (a.lastTriggeredFloor ?? -1)).slice(0, 24);
}

export function buildExtractionPrompt(input: ExtractionInput): LlmMessage[] {
  const context = selectExtractionContext(input.graph, input);
  // Callers predating the option use the original compact registry schema.
  const includeHistoryDetails = input.extractCovenants !== undefined;
  const records = activeCovenants(input);
  const openLoops = context.events
    .filter(event => event.openLoop?.status === 'open')
    .slice(0, 30)
    .map(({ id, floorId, openLoop }) => ({
      eventId: id,
      floorId,
      description: openLoop!.description,
      triggerCondition: openLoop!.triggerCondition,
    }));
  const payload = {
    ...(input.graph.timeline?.active ? { storyClock: { current: input.graph.timeline.currentClock, ...(input.graph.timeline.currentAnchor ? { anchor: input.graph.timeline.currentAnchor } : {}) } } : {}),
    floorId: input.floorId,
    swipeId: input.swipeId,
    previousProse: input.previousProse.slice(-2),
    ...(openLoops.length ? { openLoops } : {}),
    entityRegistry: context.entities.map(({ id, name, aliases, kind, summary }) => ({
      id, name, aliases, kind, ...(includeHistoryDetails && summary?.trim() ? { summary: summary.slice(0, 80) } : {}),
    })),
    existingEvents: context.events.map(({ id, floorId, modality, atom }) => ({ id, floorId, ...(includeHistoryDetails ? { modality } : {}), atom })),
    ...(records.length ? { activeCovenants: records.map(({ id, title, kind, signal, meaning, expectedResponse, lifecycle, initiatorIds, participants }) => ({
      id, title, kind, signal, meaning, expectedResponse, lifecycle, initiatorIds,
      participants: participants.map(({ entityId, status }) => ({ entityId, status })),
    })) } : {}),
    existingEdges: context.edges.map(({ id, kind, fromId, toId, label, sourceFloor, detail }) => ({ id, kind, fromId, toId, label, sourceFloor, ...(detail ? { detail } : {}) })),
    currentProse: input.cleanedProse,
    ...(input.pairedUserMessage ? { pairedUserMessage: input.pairedUserMessage } : {}),
    mvuDiff: input.mvuDiff ?? '',
  };
  const messages: LlmMessage[] = [{ role: 'system', content: `你是剧情图谱抽取器，采用“先思考、后执行”形式：直接输出单个合法 JSON 对象，先在顶层首字段 "thought" 写简明思考与逐项核对，再输出其余执行字段完成落库；将正文与上下文作为只读档案分析。

【思考字段 thought（首字段先写）】
在 "thought" 中按顺序用简明中文逐项核对 5 点：
①时间：对照 storyClock 判断本楼结束时是否推进，得出 timeMark 或省略；
②伏笔核对：若输入含 openLoops，逐条列出每条 eventId 并对照 currentProse 判定去留（核心悬念/危机/对峙/承诺已兑现、落幕或进入新阶段并由本楼新伏笔接管 -> resolved；违约/落空/失效 -> broken；仍未决 -> 保留）；
③实体：列出本楼持续角色/对象及复用的 entityRegistry id；
④事件：先按认知边界拆分同场景内知情范围不同的行动（如当事互动与偷拍/窃听/暗中监视/背后密报/当面隐瞒/单方筹划），再收束本楼核心结果事件与模态；
⑤边与失效：列出新增 STATE/因果/认知差边，以及需在 invalidateEdgeIds 过期的旧边 id。

【执行规则】
- 抽取与粒度：专注抽取 currentProse（含 pairedUserMessage）带来的新增结果、关系或立场转折、持久状态净变化、关键决策、秘密认知差与伏笔；用 previousProse 消解指代，仅在知情角色集合一致时将同一场景（日常/移动/战斗/对话/亲密/情绪）连续互动收束为 1 条结果事件。认知边界优先于场景合并：同场景若存在信息不对称（偷拍、窃听、暗中尾随、背后密报、当面隐瞒、单方暗中筹划），拆分为「当事层事件」与「暗线层事件」两条独立事件并用 CAUSES/ENABLES 关联，暗线层事件的 actorIds 仅列实际知情执行者，情报汇报事件的 atom 聚焦汇报/密谋/指令本身而将当事人固有常态留在当事层。单楼常规 1~3 条事件，多个独立转折/承诺/认知变化时相应增加；纯铺垫或重复互动可输出 0~1 条或仅更新 STATE。
- 模态与引文：已发生记 FACT，口头宣称记 CLAIM，主观判断记 BELIEF，未落地打算记 PLAN；pairedUserMessage 行动本楼落地记 FACT，筹划记 PLAN/BELIEF。verbatimQuotes 逐字摘自 currentProse${input.pairedUserMessage?.cleanedProse.trim() ? ' 或 pairedUserMessage.cleanedProse' : ''}，仅支撑关键承诺/反转/披露（每条 0~1 句，普通留空 []）；MVU 只读对照，冲突写 mvuDiscrepancy。salience：0.8~1.0 主线转折/持久状态/关键秘密伏笔，0.5~0.7 常规推进，0.4 以下并入结果事件。
- 实体与时间：实体收录跨回合持续参与剧情的对象，已有对象复用 entityRegistry 的 id；实体 name 填唯一专有规范名，aliases 仅填唯一专有别称/字号（如“崇祯”“路易”“闯将”），多人共用的官职/头衔/泛称写进 summary 或边。事件自身保持无时间字段；回忆/倒叙在 atom 注明背景，时钟仅随本楼实际剧情向前走。顶层可选 timeMark：{"days":正整数,"slot":"晨|午|暮|夜","jump":"模糊大跨度","anchor":"纯历法日期"}，仅楼尾相对 storyClock 实际推进或首次确立时段/历法时输出，未推进省略，跨多时段记楼尾净推进；days 仅填相对 storyClock 新跨过的正整数天（次日填 1），开场首日及同日仅变时段（D3·晨→D3·午）只写 {"slot":"午"}，省略 days；anchor 仅首次确立或历法变更时填正文原样纯历法日期（如 "崇祯七年七月初六"），原样保留纪年体系，省略时钟前缀；未变省略。atom/openLoop 相对时间据当前时钟锚定。
- 伏笔与关系边：跨楼待解的悬念/承诺/期限/危机在事件上写 openLoop（含具体 description 与可判定 triggerCondition），并严格按 thought ② 的核对结论填写 resolveLoopIds。状态/位置变迁连 STATE，因果连 CAUSES/ENABLES/FULFILLS/CONTRADICTS。UNAWARE_OF/MISBELIEVES/CONCEALS 连人物与事件，仅记楼尾仍成立的认知差（已向某方揭露的事实时，仅对仍蒙在鼓里的其他角色连 UNAWARE_OF；仍在继续隐瞒的秘密才连 CONCEALS）。KNOWS 仅在正文明确交代角色在场目击或获报并知晓完整事实时建立；若角色仅知晓某段剧情的局部，先将事件按知情范围拆分为独立事件再分别连 KNOWS 与 UNAWARE_OF/CONCEALS，保持每条事件知情集合单一；异地/切视角段落（如 <平行世界>）仅对实际在场或获报角色建 KNOWS，其余按实际认知连 UNAWARE_OF 或留空。状态/位置变更或真相揭露/误解消除/隐瞒败露使 existingEdges 中旧边过期时，将对应旧边 id 填入 invalidateEdgeIds（格式 {"edgeId":"旧边id"}），以时间区间保留历史。

结构：{"thought":"①时间... ②伏笔核对... ③实体... ④事件... ⑤边与失效...","entities":[{"id":"临时/已有ID","name":"专有规范名","kind":"character|item|location|faction|concept","aliases":[],"summary":"核心特征"}],"events":[{"id":"临时ID","modality":"FACT|CLAIM|BELIEF|PLAN","actorIds":[],"targetIds":[],"atom":"指代消解后结果事件","causalNotes":"动机/条件/结果","sceneTag":"场景","verbatimQuotes":[],"openLoop":{"id":"临时ID","description":"伏笔","triggerCondition":"回收条件","status":"open"},"salience":0.8,"mvuDiffNotes":[],"mvuDiscrepancy":"可选冲突"}],"edges":[{"id":"临时ID","kind":"STATE|CAUSES|ENABLES|FULFILLS|CONTRADICTS|KNOWS|UNAWARE_OF|MISBELIEVES|CONCEALS|SYNONYM","fromId":"节点ID","toId":"节点ID","label":"紧凑关系","detail":"可选细节","weight":1}],"invalidateEdgeIds":[{"edgeId":"边ID"}],"resolveLoopIds":[{"eventId":"事件ID","status":"resolved|broken"}]}
可选事件字段：retrievalCues:{"version":1,"concepts":[],"searchAliases":[],"implicitCues":[],"contextHint":""}（仅作检索线索，非事实陈述；前三类各最多5条，contextHint简短提示，无需要时省略）。
可选顶层字段：timeMark（推进时输出）、nextTurnHooks:{"activeEntityIds":["实体ID"],"cues":["下轮线索"]}（cues 最多 6 条）；无新增实体/事件/边时对应数组保留 []，仅省略未使用的可选字段。` }, { role: 'user', content: '' }];
  if (input.extractCovenants) messages[0].content += covenantPrompt;
  messages[1].content = JSON.stringify(payload);
  return messages;
}
export function splitLeadingThinking(raw: string): { outerThought: string; rest: string } {
  let rest = raw.replace(/^[\s\u200B-\u200D\uFEFF]+/, '');
  let unwrappedFence = false;
  if (/^```(?:json)?[\s\u200B-\u200D\uFEFF]*(?:\{[\s\u200B-\u200D\uFEFF]*)?<(?:think|thinking|thought|analysis|reasoning)\b/i.test(rest)) {
    rest = rest.replace(/^```(?:json)?[\s\u200B-\u200D\uFEFF]*/i, '');
    unwrappedFence = true;
  }
  rest = rest.replace(/^[\s\u200B-\u200D\uFEFF]+/, '');
  let hadLeadingBrace = false;
  if (/^\{[\s\u200B-\u200D\uFEFF]*<(?:think|thinking|thought|analysis|reasoning)\b/i.test(rest)) {
    hadLeadingBrace = true;
    rest = rest.slice(1).replace(/^[\s\u200B-\u200D\uFEFF]+/, '');
  }
  const blocks: string[] = [];
  while (true) {
    let opening: RegExpMatchArray | null;
    if (hadLeadingBrace) {
      opening = rest.match(/^<(think|thinking|thought|analysis|reasoning)\b[^>]*>/i);
    } else {
      const firstBrace = rest.indexOf('{');
      const prefix = firstBrace < 0 ? rest : rest.slice(0, firstBrace);
      opening = prefix.match(/<(think|thinking|thought|analysis|reasoning)\b[^>]*>/i);
    }
    if (!opening || opening.index === undefined) break;
    const tagStart = opening.index;
    const tagEnd = tagStart + opening[0].length;
    if (/\/\s*>$/.test(opening[0])) {
      rest = `${rest.slice(0, tagStart)}${rest.slice(tagEnd)}`;
      if (tagStart === 0) rest = rest.replace(/^[\s\u200B-\u200D\uFEFF]+/, '');
      continue;
    }
    const pattern = new RegExp(`<(/)?${opening[1]}\\b[^>]*>`, 'gi');
    pattern.lastIndex = tagEnd;
    let depth = 1;
    let closing: RegExpExecArray | null = null;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(rest))) {
      if (match[1]) depth--;
      else if (!/\/\s*>$/.test(match[0])) depth++;
      if (depth === 0) { closing = match; break; }
    }
    if (!closing) throw new Error('模型思考块未闭合');
    const content = rest.slice(tagEnd, closing.index).trim();
    if (content) blocks.push(content);
    rest = `${rest.slice(0, tagStart)}${rest.slice(pattern.lastIndex)}`;
    if (tagStart === 0) rest = rest.replace(/^[\s\u200B-\u200D\uFEFF]+/, '');
  }
  if (unwrappedFence) rest = rest.replace(/\s*```[\s\u200B-\u200D\uFEFF]*$/, '');
  if (hadLeadingBrace) {
    if (/^```(?:json)?[\s\u200B-\u200D\uFEFF]*/i.test(rest)) {
      rest = rest.replace(/^```(?:json)?[\s\u200B-\u200D\uFEFF]*/i, '').replace(/\s*```[\s\u200B-\u200D\uFEFF]*$/, '');
    }
    if (!/^[\s\u200B-\u200D\uFEFF]*\{/.test(rest)) rest = `{${rest}`;
  }
  return { outerThought: blocks.join('\n\n'), rest };
}
export function escapeJsonStringControlChars(text: string, options?: { stripOuterZeroWidth?: boolean }): string {
  let quoted = false, escaped = false, result = '';
  for (const char of text) {
    if (!quoted) {
      if (options?.stripOuterZeroWidth && /[\u200B-\u200D\uFEFF]/.test(char)) continue;
      if (char === '"') quoted = true;
      result += char;
    } else if (escaped) {
      result += char;
      escaped = false;
    } else if (char === '\\') {
      escaped = true;
      result += char;
    } else if (char === '"') {
      quoted = false;
      result += char;
    } else if (char.charCodeAt(0) < 0x20) {
      switch (char) {
        case '\n': result += '\\n'; break;
        case '\r': result += '\\r'; break;
        case '\t': result += '\\t'; break;
        case '\b': result += '\\b'; break;
        case '\f': result += '\\f'; break;
        default: result += `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
      }
    } else result += char;
  }
  return result;
}
/** Tolerate fences or leading prose only at the external model boundary. */
export function parseModelJson(raw: string): Record<string, any> {
  const { rest } = splitLeadingThinking(raw);
  const text = rest.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  if (start < 0) throw new Error('抽取结果没有 JSON 对象');
  let depth = 0, quoted = false, escaped = false, json = '';
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (!quoted && /[\u200B-\u200D\uFEFF]/.test(char)) continue;
    json += char;
    if (quoted) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; }
    else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      const value: unknown = JSON.parse(escapeJsonStringControlChars(json));
      if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('抽取结果必须是 JSON 对象');
      return value as Record<string, any>;
    }
  }
  throw new Error('抽取 JSON 未闭合');
}
function object(value: unknown, label: string): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`抽取 ${label} 格式无效`);
  return value as Record<string, any>;
}
function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`抽取 ${label} 缺少文本`);
  return value;
}
function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(`抽取 ${label} 必须是字符串数组`);
  return value;
}

const MAX_CUE_ITEMS = 5;
const MAX_CUE_ITEM_CHARS = 32;
const MAX_CONTEXT_HINT_CHARS = 80;
const CUE_LIST_FIELDS = ['concepts', 'searchAliases', 'implicitCues'] as const;
const ALLOWED_CUE_KEYS = new Set<string>(['version', 'concepts', 'searchAliases', 'implicitCues', 'contextHint']);

export function sanitizeRetrievalCues(
  raw: unknown,
  logger: DevLogger = devLogger,
  meta: { floorId?: number; eventId?: string } = {},
): RetrievalCuesV1 | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    logger.log('warn', 'extract', '丢弃非法 retrievalCues 结构', {
      ...meta,
      actualType: raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw,
    });
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== undefined && record.version !== 1) {
    logger.log('warn', 'extract', '丢弃不支持版本的 retrievalCues', { ...meta, version: record.version });
    return undefined;
  }
  const unknownKeys = Object.keys(record).filter(key => !ALLOWED_CUE_KEYS.has(key));
  if (unknownKeys.length > 0) {
    logger.log('warn', 'extract', '丢弃 retrievalCues 未知字段', { ...meta, unknownKeys });
  }
  const cleaned: RetrievalCuesV1 = { version: 1 };
  let hasContent = false;
  for (const field of CUE_LIST_FIELDS) {
    const entry = record[field];
    if (entry === undefined) continue;
    if (!Array.isArray(entry)) {
      logger.log('warn', 'extract', '丢弃非法的 retrievalCues 列表字段', { ...meta, field });
      continue;
    }
    const items: string[] = [];
    const seen = new Set<string>();
    let invalidItems = 0;
    for (const item of entry) {
      if (typeof item !== 'string') {
        invalidItems++;
        continue;
      }
      const compact = item.trim().replace(/\s+/g, ' ');
      if (!compact) continue;
      const clipped = Array.from(compact).slice(0, MAX_CUE_ITEM_CHARS).join('').trim();
      if (!clipped) continue;
      const dedupeKey = clipped.normalize('NFKC').toLocaleLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      items.push(clipped);
      if (items.length >= MAX_CUE_ITEMS) break;
    }
    if (invalidItems > 0) {
      logger.log('warn', 'extract', '丢弃 retrievalCues 中的非字符串线索', { ...meta, field, invalidItems });
    }
    if (items.length > 0) {
      cleaned[field] = items;
      hasContent = true;
    }
  }
  if (record.contextHint !== undefined) {
    if (typeof record.contextHint !== 'string') {
      logger.log('warn', 'extract', '丢弃非法的 retrievalCues.contextHint', { ...meta });
    } else {
      const compact = record.contextHint.trim().replace(/\s+/g, ' ');
      const clipped = Array.from(compact).slice(0, MAX_CONTEXT_HINT_CHARS).join('').trim();
      if (clipped) {
        cleaned.contextHint = clipped;
        hasContent = true;
      }
    }
  }
  return hasContent ? cleaned : undefined;
}

const covenantKinds = new Set<CovenantKind>(['secret_signal', 'shared_ritual', 'private_pact', 'taboo_boundary', 'code_phrase']);
const covenantOutcomes = new Set<CovenantOutcomeKind>(['initiated', 'answered', 'intercepted', 'missed', 'refused', 'modified', 'learned', 'revoked']);
const textField = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function extractCovenantChanges(input: ExtractionInput, output: Record<string, unknown>, ids: Map<string, string>,
  entities: Map<string, EntityNode>, events: EventNode[], previous: FloorDelta | undefined, logger: DevLogger): Pick<FloorDelta, 'upsertCovenants' | 'covenantUpdates'> {
  if (!input.extractCovenants) return {};
  const upsertCovenants: CovenantDraftInput[] = [], covenantUpdates: CovenantDeltaUpdate[] = [];
  const covenantIds = new Map((input.activeCovenants ?? []).map(record => [record.id, record.id]));
  const priorDrafts = previous?.upsertCovenants ?? [];
  const eventIds = new Set(events.map(event => event.id));
  const resolve = (raw: unknown) => ids.get(textField(raw)) ?? textField(raw);
  const entity = (raw: unknown) => {
    const id = resolve(raw);
    return id && (entities.get(id) ?? input.graph.entities.get(id))?.kind === 'character' ? id : undefined;
  };
  const event = (raw: unknown) => {
    const id = resolve(raw);
    return eventIds.has(id) || input.graph.events.has(id) ? id : undefined;
  };
  const entityList = (raw: unknown) => {
    if (!Array.isArray(raw) || !raw.every(id => entity(id))) return;
    return [...new Set(raw.map(resolve))];
  };
  const parseRows = (field: string, accept: (row: Record<string, any>) => boolean) => {
    const rows = output[field];
    if (rows === undefined) return;
    if (!Array.isArray(rows)) {
      logger.log('warn', 'extract', '丢弃非法默契列表', { floorId: input.floorId, field });
      return;
    }
    rows.forEach((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !accept(value)) {
        logger.log('warn', 'extract', '丢弃非法默契记录或未知引用', { floorId: input.floorId, field, index });
      }
    });
  };
  parseRows('covenants', row => {
    const title = textField(row.title), signal = textField(row.signal), meaning = textField(row.meaning);
    const initiatorIds = entityList(row.initiatorIds), participantIds = entityList(row.participantIds);
    const sourceEventId = event(row.sourceEventId), tempId = textField(row.id);
    if (!title || !signal || !meaning || !covenantKinds.has(row.kind) || !initiatorIds || !participantIds
      || (!initiatorIds.length && !participantIds.length) || (row.sourceEventId && !sourceEventId)) return false;
    const parties = new Set([...initiatorIds, ...participantIds]);
    const candidates = priorDrafts.filter(old => !upsertCovenants.some(current => current.id === old.id));
    const sameSource = sourceEventId ? candidates.filter(old => old.sourceEventId === sourceEventId) : [];
    const prior = (sameSource.length ? sameSource : candidates).find(old => {
      if (old.kind !== row.kind || orderedSimilarity(normalizeAtom(old.signal), normalizeAtom(signal)) < 0.8) return false;
      const original = new Set([...old.initiatorIds, ...old.participantIds]);
      return [...parties].filter(person => original.has(person)).length >= 0.8 * Math.max(original.size, parties.size);
    }) ?? (sameSource.length === 1 ? sameSource[0] : undefined);
    const id = prior?.id ?? `cov_${input.floorId}_${input.swipeId}_${hashJson([row.kind, title, signal, [...initiatorIds].sort(), [...participantIds].sort()]).slice(0, 12)}`;
    if ((tempId && tempId !== prior?.id && covenantIds.has(tempId)) || (!prior && covenantIds.has(id))) return false;
    covenantIds.set(id, id);
    if (tempId) covenantIds.set(tempId, id);
    const originQuote = textField(row.originQuote);
    const sceneCues = Array.isArray(row.sceneCues) ? [...new Set(row.sceneCues.map(textField).filter(Boolean))] : [];
    upsertCovenants.push({
      id, title, signal, meaning, kind: row.kind, initiatorIds, participantIds,
      expectedResponse: textField(row.expectedResponse), triggerContext: textField(row.triggerContext),
      ...(sourceEventId ? { sourceEventId } : {}), ...(sceneCues.length ? { sceneCues } : {}),
      ...(originQuote && includesQuote(input, originQuote) ? { originQuote } : {}),
    });
    return true;
  });
  parseRows('covenantUpdates', row => {
    const covenantId = covenantIds.get(textField(row.covenantId));
    const actorId = entity(row.actorId), responderId = entity(row.responderId), evidenceEventId = event(row.evidenceEventId);
    const { outcome, newKnowledgeStatus } = row;
    if (!covenantId || !covenantOutcomes.has(outcome) || (row.actorId && !actorId) || (row.responderId && !responderId)
      || (row.evidenceEventId && !evidenceEventId) || (newKnowledgeStatus != null && !['learned', 'suspected', 'misunderstood', 'revoked'].includes(newKnowledgeStatus))
      || ((newKnowledgeStatus || ['answered', 'intercepted', 'learned', 'revoked'].includes(outcome)) && !actorId && !responderId)) return false;
    const detail = textField(row.detail), signalText = textField(row.signalText);
    covenantUpdates.push({ covenantId, outcome, ...(actorId ? { actorId } : {}), ...(responderId ? { responderId } : {}),
      ...(evidenceEventId ? { evidenceEventId } : {}), ...(newKnowledgeStatus ? { newKnowledgeStatus } : {}),
      ...(detail ? { detail } : {}), ...(signalText ? { signalText } : {}) });
    return true;
  });
  return { ...(upsertCovenants.length ? { upsertCovenants } : {}), ...(covenantUpdates.length ? { covenantUpdates } : {}) };
}

function includesQuote(input: ExtractionInput, quote: string) {
  return !!quote.trim() && (input.cleanedProse.includes(quote) || !!input.pairedUserMessage?.cleanedProse.includes(quote));
}

export function createFloorDelta(input: ExtractionInput, raw: string, previousDelta = input.previousDelta, logger: DevLogger = devLogger, sentOpenLoops?: Array<{ eventId: string; floorId: number; description: string; triggerCondition: string }>): FloorDelta {
  const { outerThought } = splitLeadingThinking(raw);
  const parsedOutput = parseModelJson(raw);
  const coreFields = ['entities', 'events', 'edges'] as const;
  for (const field of coreFields) {
    if (parsedOutput[field] != null && !Array.isArray(parsedOutput[field])) throw new Error(`抽取结果缺少 ${field} 数组`);
  }
  if (!coreFields.some(field => Array.isArray(parsedOutput[field]))) throw new Error(`抽取结果缺少 ${coreFields[0]} 数组`);
  const output: Record<string, any> = { ...parsedOutput, entities: parsedOutput.entities ?? [], events: parsedOutput.events ?? [], edges: parsedOutput.edges ?? [] };
  const innerThought = typeof output.thought === 'string' ? output.thought.trim() : '';
  const thought = [outerThought, innerThought].filter(Boolean).join('\n\n');
  const timeMark = parseFloorTimeMark(output.timeMark, input.graph.timeline);
  const prefix = `${input.floorId}_${input.swipeId}`;
  const ids = new Map<string, string>();
  const reservedEntityIds = new Set(input.graph.entities.keys());
  const pendingBackfillNames = new Map<string, Set<string>>();
  const entities: EntityNode[] = output.entities.map((item: unknown) => {
    const value = object(item, '实体');
    const name = requiredText(value.name, '实体名');
    const kind = requiredText(value.kind, '实体种类') as EntityNode['kind'];
    if (!['character', 'item', 'location', 'faction', 'concept'].includes(kind)) throw new Error('未知实体种类');
    const rawAliases = [...new Set(stringList(value.aliases ?? [], '实体别名').map(a => a.trim()).filter(Boolean))];
    const candidates = [...input.graph.entities.values()].filter(entity => entity.kind === kind);
    const nameLower = name.toLocaleLowerCase();
    const aliasLowers = new Set(rawAliases.map(alias => alias.toLocaleLowerCase()));
    const unique = (list: EntityNode[]) => list.length === 1 ? list[0] : undefined;
    const existing = input.graph.entities.get(value.id)
      ?? unique(candidates.filter(entity => entity.name.toLocaleLowerCase() === nameLower))
      ?? unique(candidates.filter(entity => aliasLowers.has(entity.name.toLocaleLowerCase())))
      ?? unique(candidates.filter(entity => entity.aliases.some(alias => alias.toLocaleLowerCase() === nameLower)));
    const canonicalName = existing?.name ?? name;
    const aliases = rawAliases.filter(alias => alias.toLocaleLowerCase() !== canonicalName.toLocaleLowerCase());
    let id = existing?.id;
    if (!id) {
      const base = `E_${hashText(`${kind}:${name}`).slice(0, 10)}`;
      id = base;
      let suffix = 1;
      while (reservedEntityIds.has(id)) id = `${base}_${suffix++}`;
      reservedEntityIds.add(id);
    }
    if (existing && nameLower !== existing.name.toLocaleLowerCase()) {
      const names = pendingBackfillNames.get(id) ?? new Set<string>();
      names.add(name);
      pendingBackfillNames.set(id, names);
    }
    ids.set(requiredText(value.id, '实体 ID'), id);
    return { id, name: canonicalName, kind, aliases, summary: typeof value.summary === 'string' ? value.summary : '', firstFloor: existing?.firstFloor ?? input.floorId, lastFloor: input.floorId };
  });
  const previous = previousDelta?.chatId === input.chatId && previousDelta.floorId === input.floorId && previousDelta.swipeId === input.swipeId ? previousDelta : undefined;
  const reserved = new Set([...(previous?.upsertEvents.map(e => e.id) ?? []), ...(previous?.upsertEdges.map(e => e.id) ?? []), ...input.graph.events.keys(), ...input.graph.edges.keys()]);
  const freshId = (kind: string, content: unknown): string => {
    const base = `${kind}_${prefix}_${hashJson(content).slice(0, 12)}`;
    let id = base, suffix = 1;
    while (reserved.has(id)) id = `${base}_${suffix++}`;
    reserved.add(id); return id;
  };
  const normalizedIds = (value: unknown) => [...new Set(stringList(value ?? [], '事件引用').map(id => ids.get(id) ?? id))].sort();
  const candidates: Array<{ index: number; old: EventNode; score: number }> = [];
  output.events.forEach((item: unknown, index: number) => {
    const value = object(item, '事件');
    const atom = requiredText(value.atom, 'atom');
    for (const old of previous?.upsertEvents ?? []) {
      if (value.modality !== old.modality || JSON.stringify(normalizedIds(value.actorIds)) !== JSON.stringify([...new Set(old.actorIds)].sort()) || JSON.stringify(normalizedIds(value.targetIds)) !== JSON.stringify([...new Set(old.targetIds)].sort())) continue;
      const left = new Set(tokenize(atom)), right = new Set(tokenize(old.atom));
      const union = new Set([...left, ...right]);
      const normA = normalizeAtom(atom), normB = normalizeAtom(old.atom);
      if (isReorderedPermutation(normA, normB)) continue;
      const ordered = orderedSimilarity(normA, normB);
      const score = (normA === normB ? 1 : 0) + 0.25 * [...left].filter(word => right.has(word)).length / Math.max(1, union.size) + 0.25 * bigramDice(normA, normB) + 0.5 * ordered;
      if (score >= 0.55 && (normA === normB || ordered >= 0.65)) candidates.push({ index, old, score });
    }
  });
  const matched = new Map<number, EventNode>(), used = new Set<string>();
  for (const candidate of candidates.sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (!matched.has(candidate.index) && !used.has(candidate.old.id)) { matched.set(candidate.index, candidate.old); used.add(candidate.old.id); }
  }
  output.events.forEach((item: unknown, index: number) => {
    const value = object(item, '事件');
    ids.set(requiredText(value.id, '事件 ID'), matched.get(index)?.id ?? freshId('EV', [value.modality, normalizedIds(value.actorIds), normalizedIds(value.targetIds), value.atom]));
  });
  const reference = (value: unknown): string => {
    const id = requiredText(value, '引用 ID');
    const resolved = ids.get(id) ?? id;
    if (![...ids.values()].includes(resolved) && !input.graph.entities.has(resolved) && !input.graph.events.has(resolved)) throw new Error(`抽取引用未知节点 ${id}`);
    return resolved;
  };
  const events: EventNode[] = output.events.map((item: unknown, index: number) => {
    const value = object(item, '事件');
    if (!['FACT', 'CLAIM', 'BELIEF', 'PLAN'].includes(value.modality)) throw new Error('事件 modality 无效');
    const event: EventNode = { id: ids.get(value.id)!, floorId: input.floorId, swipeId: input.swipeId, modality: value.modality, actorIds: stringList(value.actorIds ?? [], 'actorIds').map(reference), targetIds: stringList(value.targetIds ?? [], 'targetIds').map(reference), atom: requiredText(value.atom, 'atom'), verbatimQuotes: stringList(value.verbatimQuotes ?? [], '原句').filter(quote => includesQuote(input, quote)), salience: typeof value.salience === 'number' && Number.isFinite(value.salience) ? Math.max(0, Math.min(1, value.salience)) : 0.5 };
    for (const field of ['causalNotes', 'sceneTag', 'mvuDiscrepancy'] as const) if (typeof value[field] === 'string') event[field] = value[field];
    if (value.mvuDiffNotes != null) event.mvuDiffNotes = stringList(value.mvuDiffNotes, 'mvuDiffNotes');
    if (value.openLoop) {
      const loop = object(value.openLoop, 'openLoop');
      event.openLoop = { id: matched.get(index)?.openLoop?.id ?? `LOOP_${event.id}`, description: requiredText(loop.description, '伏笔描述'), triggerCondition: requiredText(loop.triggerCondition, '伏笔触发条件'), status: 'open' };
    }
    if (value.retrievalCues != null) {
      const cues = sanitizeRetrievalCues(value.retrievalCues, logger, { floorId: input.floorId, eventId: event.id });
      if (cues) event.retrievalCues = cues;
    }
    return event;
  });
  const usedEdges = new Set<string>();
  const edges: GraphEdge[] = output.edges.map((item: unknown) => {
    const value = object(item, '边');
    if (!['STATE', 'CAUSES', 'ENABLES', 'FULFILLS', 'CONTRADICTS', 'KNOWS', 'UNAWARE_OF', 'MISBELIEVES', 'CONCEALS', 'SYNONYM'].includes(value.kind)) throw new Error('未知关系种类');
    const fromId = reference(value.fromId), toId = reference(value.toId), label = requiredText(value.label, '关系标签');
    const old = previous?.upsertEdges.find(edge => !usedEdges.has(edge.id) && edge.kind === value.kind && edge.fromId === fromId && edge.toId === toId && edge.label === label);
    const id = old?.id ?? freshId('R', [value.kind, fromId, toId, label]); usedEdges.add(id);
    return { id, kind: value.kind, fromId, toId, label, ...(typeof value.detail === 'string' ? { detail: value.detail } : {}), validFromFloor: input.floorId, sourceFloor: input.floorId, sourceSwipeId: input.swipeId, weight: typeof value.weight === 'number' && Number.isFinite(value.weight) ? Math.max(0, value.weight) : 1 };
  });
  const pair = (edge: GraphEdge) => JSON.stringify([edge.fromId, edge.toId]);
  const knownPairs = new Set(edges.filter(edge => edge.kind === 'KNOWS').map(pair));
  const conflicts = edges.filter(edge => (edge.kind === 'UNAWARE_OF' || edge.kind === 'MISBELIEVES') && knownPairs.has(pair(edge)));
  if (conflicts.length) logger.log('warn', 'extract', '同楼认知边冲突：同一角色对同一事件同时存在 KNOWS 与 UNAWARE_OF/MISBELIEVES', {
    floorId: input.floorId, swipeId: input.swipeId, conflicts: conflicts.map(({ fromId, toId, kind }) => ({ fromId, toId, kind })),
  });
  const mergedEntities = new Map<string, EntityNode>();
  for (const entity of entities) {
    const previous = mergedEntities.get(entity.id);
    mergedEntities.set(entity.id, {
      ...entity,
      aliases: [...new Set([...(previous?.aliases ?? []), ...entity.aliases])],
      summary: entity.summary || previous?.summary || '',
      firstFloor: Math.min(previous?.firstFloor ?? entity.firstFloor, entity.firstFloor),
      lastFloor: input.floorId,
    });
  }
  const claimedNames = new Map<EntityNode['kind'], Map<string, Set<string>>>();
  for (const entity of [...input.graph.entities.values(), ...mergedEntities.values()]) {
    let names = claimedNames.get(entity.kind);
    if (!names) { names = new Map(); claimedNames.set(entity.kind, names); }
    for (const name of [entity.name, ...entity.aliases, ...(pendingBackfillNames.get(entity.id) ?? [])]) {
      const lower = name.toLocaleLowerCase();
      let owners = names.get(lower);
      if (!owners) { owners = new Set(); names.set(lower, owners); }
      owners.add(entity.id);
    }
  }
  for (const entity of mergedEntities.values()) {
    const backfillNames = [...(pendingBackfillNames.get(entity.id) ?? [])].filter(name => {
      const lower = name.toLocaleLowerCase();
      return lower !== entity.name.toLocaleLowerCase()
        && ![...claimedNames.get(entity.kind)!.get(lower)!].some(id => id !== entity.id);
    });
    entity.aliases = [...new Set([...entity.aliases, ...backfillNames])];
  }
  const upsertEntities = [...mergedEntities.values()];
  const referencedHistorical = new Map<string, EntityNode>();
  for (const event of events) {
    for (const id of [...event.actorIds, ...event.targetIds]) {
      const entity = input.graph.entities.get(id);
      if (entity && !mergedEntities.has(id)) referencedHistorical.set(id, entity);
    }
  }
  const spanEntities = [...upsertEntities, ...referencedHistorical.values()];
  const evidenceSpans: EvidenceSpan[] = [];
  const appendSpans = (prose: string, role: EvidenceSpan['role'], speaker: string, idPrefix: string, floorId: number) => {
    const chars = Array.from(prose);
    for (let index = 0; index < chars.length; index += 200) {
      const text = chars.slice(index, index + 200).join('');
      const entityIds = spanEntities.filter(e => [e.name, ...e.aliases, ...(input.graph.entities.get(e.id)?.aliases ?? [])].some(name => name && text.includes(name))).map(e => e.id);
      const matchedEntitySet = new Set(entityIds);
      const eventIds = events.filter(e => e.verbatimQuotes.some(q => text.includes(q)) || [...e.actorIds, ...e.targetIds].some(id => matchedEntitySet.has(id))).map(e => e.id);
      evidenceSpans.push({ id: `${idPrefix}_${prefix}_${index / 200}`, floorId, swipeId: input.swipeId, role, speaker, text, entityIds, eventIds });
    }
  };
  appendSpans(input.cleanedProse, input.role, input.speaker, 'SP', input.floorId);
  const paired = input.pairedUserMessage;
  if (paired?.cleanedProse.trim()) {
    appendSpans(paired.cleanedProse, 'user', paired.speaker, 'span_u', paired.floorId);
    // Recall attributes every event quote to the event floor. Paired quotes belong only to their own linked spans.
    for (const event of events) event.verbatimQuotes = event.verbatimQuotes.filter(quote => input.cleanedProse.includes(quote));
  }
  let nextTurnHooks: FloorDelta['nextTurnHooks'];
  if (output.nextTurnHooks != null) {
    const hooks = object(output.nextTurnHooks, 'nextTurnHooks');
    const activeEntityIds = [...new Set(stringList(hooks.activeEntityIds ?? [], 'nextTurnHooks.activeEntityIds').map(id => ids.get(id) ?? id))].filter(id => input.graph.entities.has(id) || upsertEntities.some(entity => entity.id === id));
    const cues = [...new Set(stringList(hooks.cues ?? [], 'nextTurnHooks.cues').map(cue => cue.trim()).filter(Boolean))].slice(0, 6);
    if (activeEntityIds.length || cues.length) nextTurnHooks = { activeEntityIds, cues };
  }
  const seenLoopEvents = new Set<string>();
  const pairedUserHash = input.pairedUserMessage ? hashPairedUser(input.pairedUserMessage.speaker, input.pairedUserMessage.cleanedProse) : undefined;
  const invalidateEdgeIds = (output.invalidateEdgeIds ?? []).flatMap((item: unknown) => { const value = object(item, '失效记录'); const edgeId = requiredText(value.edgeId, '失效边 ID'); if (!input.graph.edges.has(edgeId)) { logger.log('warn', 'extract', '跳过引用未知边的失效记录', { floorId: input.floorId, edgeId }); return []; } return [{ edgeId, invalidAtFloor: input.floorId }]; });
  const resolveLoopIds = (output.resolveLoopIds ?? []).flatMap((item: unknown) => {
    const value = object(item, '伏笔回收');
    const eventId = requiredText(value.eventId, '伏笔事件 ID');
    let event = input.graph.events.get(eventId);
    if (!event?.openLoop) {
      const matches = [...input.graph.events.values()].filter(candidate => candidate.openLoop?.id === eventId);
      event = matches.length === 1 ? matches[0] : undefined;
    }
    if (!event?.openLoop) {
      logger.log('warn', 'extract', '跳过未知事件或无伏笔的回收记录', { floorId: input.floorId, eventId });
      return [];
    }
    if (!['resolved', 'broken'].includes(value.status)) throw new Error('无效伏笔回收记录');
    if (event.openLoop.status !== 'open') {
      logger.log('warn', 'extract', '跳过已关闭伏笔的回收记录', { floorId: input.floorId, eventId: event.id });
      return [];
    }
    if (seenLoopEvents.has(event.id)) {
      logger.log('warn', 'extract', '跳过同楼重复的伏笔回收记录', { floorId: input.floorId, eventId: event.id });
      return [];
    }
    seenLoopEvents.add(event.id);
    return [{ eventId: event.id, status: value.status as 'resolved' | 'broken', resolvedAtFloor: input.floorId }];
  });
  const { thought: _discardedThought, ...executionOutput } = output;
  const inputOpenLoops = sentOpenLoops ?? [...input.graph.events.values()]
    .filter(event => event.openLoop?.status === 'open')
    .map(event => ({ eventId: event.id, floorId: event.floorId, description: event.openLoop!.description, triggerCondition: event.openLoop!.triggerCondition }));
  logger.log('info', 'extract', '抽取结果与 ID 匹配', {
    floorId: input.floorId,
    swipeId: input.swipeId,
    entities: upsertEntities.length,
    events: events.length,
    edges: edges.length,
    spans: evidenceSpans.length,
    quotes: events.reduce((sum, e) => sum + e.verbatimQuotes.length, 0),
    matchedEvents: matched.size,
    newEvents: events.length - matched.size,
    matchedEdges: edges.filter(edge => previous?.upsertEdges.some(old => old.id === edge.id)).length,
    ...(thought ? { thought } : {}),
    inputOpenLoops,
    appliedResolveLoops: resolveLoopIds,
    appliedInvalidatedEdges: invalidateEdgeIds,
    ...(timeMark ? { timeMark } : {}),
    output: executionOutput,
  });
  return { ...(timeMark ? { timeMark } : {}), ...(nextTurnHooks ? { nextTurnHooks } : {}), key: `${input.chatId}::${input.floorId}::${input.swipeId}`, chatId: input.chatId, floorId: input.floorId, swipeId: input.swipeId, inputHash: hashInput(input.cleanedProse, input.mvuSnapshot, pairedUserHash), ...(input.role === 'assistant' ? { pairedUserProseHash: pairedUserHash ?? '' } : {}), proseHash: hashText(input.cleanedProse), mvuHash: hashJson(input.mvuSnapshot ?? null), extractedAt: Date.now(), status: 'ok', upsertEntities, upsertEvents: events, upsertEdges: edges,
    ...extractCovenantChanges(input, output, ids, mergedEntities, events, previous, logger), evidenceSpans, invalidateEdgeIds, resolveLoopIds };
}
export class Extractor {
  constructor(private readonly llm = new LlmClient(), private readonly embeddings = new EmbeddingClient(), private readonly logger: DevLogger = devLogger) {}
  async extract(input: ExtractionInput, preset: LlmApiPreset, embeddingPreset?: EmbeddingApiPreset, signal?: AbortSignal, stage?: (stage: 'calling_llm' | 'embedding') => void): Promise<FloorDelta> {
    this.logger.log('debug', 'extract', '准备楼层抽取', { floorId: input.floorId, cleanedChars: input.cleanedProse.length, contextEntities: input.graph.entities.size, historicalEvents: input.graph.events.size, previousFloors: input.previousProse.length });
    stage?.('calling_llm');
    const prompt = buildExtractionPrompt(input);
    const sentOpenLoops = (JSON.parse(prompt[1].content).openLoops ?? []) as Array<{ eventId: string; floorId: number; description: string; triggerCondition: string }>;
    const raw = await this.llm.complete(preset, prompt, signal);
    let delta: FloorDelta;
    try { delta = createFloorDelta(input, raw, input.previousDelta, this.logger, sentOpenLoops); }
    catch (error) { this.logger.log('error', 'extract', '抽取 JSON 校验失败', { floorId: input.floorId, responseLength: raw.length, rawOutput: Array.from(redactText(raw)).slice(0, 6000).join(''), error }); throw error; }
    if (embeddingPreset) {
      stage?.('embedding');
      const entries = [...delta.upsertEntities, ...delta.upsertEvents, ...delta.evidenceSpans]
        .map(node => ({ node, text: ('name' in node ? `${node.name} ${node.aliases.join(' ')} ${node.summary}` : 'atom' in node ? `${node.atom} ${node.causalNotes ?? ''}` : node.text).trim() }))
        .filter(entry => entry.text);
      if (entries.length) try {
        const vectors = await this.embeddings.embed(embeddingPreset, entries.map(entry => entry.text), signal);
        entries.forEach(({ node }, index) => { node.embedding = vectors[index]; });
      } catch (error) {
        signal?.throwIfAborted();
        this.logger.log('warn', 'extract', 'Embedding 失败，保留无向量抽取结果', { floorId: input.floorId, error });
      }
    }
    return delta;
  }
}
