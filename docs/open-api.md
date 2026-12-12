# ChronoWeave 统一记忆开放 API（v1.0.0）

ChronoWeave 在 SillyTavern 页面全局挂载只读门面 `globalThis.ChronoWeaveAPI`，供第三方扩展直接访问当前活动聊天的**记忆图谱、认知与默契舞台、时序与世界线、世界脉搏推演、语义领域事件及正文清洗工具**。

完整 TypeScript 类型定义以 [`src/types/openApi.ts`](../src/types/openApi.ts) 为单一真相源。

---

## 核心保障与安全边界

1. **只读与零密钥暴露**：API 对象及其所有子命名空间均已 `Object.freeze`，返回快照均经过深拷贝、递归冻结与密钥脱敏；绝不暴露 `settings`、`apiKey`、`devLogs`、`controller`/`storage` 引用或大体积 `embedding` 向量。内部 `Map`/`Set` 在边界处统一转换为只读数组，可直接 JSON 序列化。
2. **单一真相源与信息迷雾默认安全**：
   - 历史切面（`asOfFloor`）与角色受限视角（`perspective: { mode: 'character', entityIds }`）直接复用 ChronoWeave 核心投影、认知过滤与默契可见信号引擎，绝不泄露秘密事件、私密默契修订、隐藏楼层章节或秘密自由 ID；
   - 世界推演快照默认 `fogOfWar: 'player'`（仅暴露当前可见的 `active` + `rumor`/`surfaced` 外部可观察迹象），与角色受限视角互斥的 `{ fogOfWar: 'god', perspective: { mode: 'character', ... } }` 会显式抛出 `INVALID_ARGUMENT`。
3. **零副作用与默认零外部计费**：外部调用 `memory.recall`、`cognition.compileStage`、`world.getInjectionPreview`、`temporal.diffSwipes` 均为纯本地计算，绝不改写 `lastRecall` / `lastStageBriefing` / `lastSimulationInjection`、不写入投递回执、不触碰宿主扩展 Prompt 槽位、不发起远端 LLM / Embedding / Rerank 请求。
4. **严格分支一致性**：所有数据返回均封装在统一信封 `ApiSnapshot<T>` 中，携带 `chatId`、`branchSignature`（含楼层、Swipe、正文哈希与隐藏态）与单调递增的 `revision`；切换 Swipe、编辑正文、隐藏楼层或调整截断窗口后，过期快照自动失效，删除事务进行期间拒绝脏读。

---

## 发现机制与生命周期

ChronoWeave 的 `manifest.json` 声明 `loading_order: 15`。为避免与其他扩展加载顺序竞争，请同时兼容同步探测与 `window` 事件监听：

```js
function bindChronoWeave(api) {
  api.ready().then(() => {
    const status = api.getStatus();
    if (!status.chatId) return;
    const { data: timeline } = api.temporal.getTimeline();
    console.log('当前故事时钟:', timeline?.currentClock);
  });

  const offGraph = api.events.on('graph_updated', (ev) => {
    console.log('图谱已更新:', ev.chatId, ev.revision, ev.branchSignature);
  });

  window.addEventListener('chronoweave:api-disposed', () => {
    offGraph();
  }, { once: true });
}

if (globalThis.ChronoWeaveAPI) {
  bindChronoWeave(globalThis.ChronoWeaveAPI);
} else {
  window.addEventListener('chronoweave:api-ready', (e) => {
    bindChronoWeave(e.detail);
  }, { once: true });
}
```

- **就绪广播**：`CustomEvent('chronoweave:api-ready', { detail: api })`
- **卸载广播**：`CustomEvent('chronoweave:api-disposed', { detail: event })`（仅在当前全局生效实例被停用/卸载时触发，同时自动清理 `globalThis.ChronoWeaveAPI`）
- **版本与能力探测**：
  - `api.apiVersion`：`'1.0.0'`
  - `api.schemaVersion`：`1`
  - `api.pluginVersion`：当前插件清单版本（如 `'0.4.0'`）
  - `api.capabilities`：`{ memory: true, cognition: true, temporal: true, world: true, events: true, utils: true, readOnly: true, localRecall: true }`
  - `api.isReady()` / `api.ready()` / `api.getStatus()`

---

## 统一返回信封与错误码

### 返回信封 `ApiSnapshot<T>`

```ts
interface ApiSnapshot<T> {
  readonly chatId: string;
  readonly branchSignature: string;
  readonly revision: number;
  readonly data: ApiValue<T>; // 递归只读；Map/Set 转为只读数组；剔除 embedding
}
```

### 通用查询选项

```ts
interface ApiViewOptions {
  asOfFloor?: number; // 非负整数，回放至该楼层（含）的历史切面
  perspective?: { mode: 'omniscient' } | { mode: 'character'; entityIds: string[] };
}
```

### 结构化错误 `ChronoWeaveApiError`

所有异常均以 `ChronoWeaveApiError` 抛出，携带稳定字段 `error.code`：

| 错误码 | 含义 |
| --- | --- |
| `DISPOSED` | ChronoWeave 已停用或卸载，旧 API 引用失效 |
| `NOT_READY` | 尚未初始化完成、存在未决删楼/删 Swipe 事务，或严格群聊模式下当前发言人未解析 |
| `NO_ACTIVE_CHAT` | 当前无已加载的活动聊天，或聊天尚未同步完成 |
| `INVALID_ARGUMENT` | 参数类型、楼层范围、槽位枚举或互斥选项组合无效 |
| `FEATURE_DISABLED` | 对应功能（如认知舞台或世界脉搏推演）在当前聊天未开启 |
| `NOT_FOUND` | 指定的实体、事件、楼层或推演快照在当前切面/视角下不存在 |

---

## 接口总览

### 1. `memory`（记忆图谱与本地召回）

| 方法 | 说明 |
| --- | --- |
| `memory.getSnapshot(options?)` | 获取当前（或指定 `asOfFloor` / `perspective`）完整脱敏图谱快照（`activeFloorSwipes`、`entities`、`events`、`edges`、`spans`、`timeline`、`chapters`） |
| `memory.listEntities(options?)` | 列出实体数组 |
| `memory.getEntity(entityId, options?)` | 按 ID 读取单个实体（不可见或不存在抛 `NOT_FOUND`） |
| `memory.resolveEntity(nameOrAlias, options?)` | 按 ID、规范名或别名解析实体（多义冲突抛 `INVALID_ARGUMENT`） |
| `memory.listEvents(options?)` | 列出事件数组（受限视角自动移除派生 `retrievalCues`） |
| `memory.listEdges(options?)` | 列出关系边数组（`STATE`/`CAUSES`/`KNOWS` 等） |
| `memory.listOpenLoops(options?)` | 列出当前仍处于 `open` 状态的伏笔（附加 `eventId`） |
| `memory.listChapters(options?)` | 列出状态为 `ok` 且符合切面/视角约束的章节摘要 |
| `memory.listSpans(options?)` | 列出原句证据片段 |
| `memory.getChronicle(options?)` | 获取楼层编年表（抽取状态、截断分区与故事时钟；受限视角自动脱敏正文与隐藏楼层） |
| `memory.getTruncationPlan()` | 获取当前截断计划 |
| `memory.getLastRecall()` | 获取当前分支与当前截断窗有效的最近一次正式召回快照（过期返回 `null`） |
| `memory.recall(queryText, options?)` | 纯本地无副作用召回。`options` 支持 `scope?: 'all' \| 'truncated'`（默认 `'all'`，无需依赖截断窗口即可检索全量记忆）、`useStoredEmbeddings?: boolean`（默认 `false`，开启后仅复用已驻留内存的向量，绝不发起远端请求）、`totalTokens?: number`、`asOfFloor`、`perspective` |

### 2. `cognition`（认知边界、默契与舞台）

| 方法 | 说明 |
| --- | --- |
| `cognition.assessKnowledge(actorId, targetId, { asOfFloor }?)` | 评判角色对事件/实体/边的认知状态（`KNOWN` / `BELIEVED` / `MISBELIEVED` / `UNAWARE` / `UNKNOWN` / `CONFLICTED`）、证据边、习得楼层与理由 |
| `cognition.getCharacterProfile(actorId, { asOfFloor }?)` | 汇总该角色视角下的实体、可见事件、可见边与当前有效状态槽 |
| `cognition.getPerspectiveView(perspective, { asOfFloor }?)` | 获取指定角色（或多人共同）视角下的完整脱敏图谱 |
| `cognition.getTurnContext(options?)` | 解析本轮在场角色、当前发言者、生效视角与历史时间边界（`options` 支持 `queryText`、`asOfFloor`、`perspective`） |
| `cognition.compileStage(options?)` | 纯本地无副作用编译本轮认知舞台（含 `@COVENANT_STAGE`、`@TRUTH_SYNC`、`@EPISTEMIC_LANES`、`@LOOPS_NOW`、`@RELATIONS` 与 `promptText`） |
| `cognition.getLastStageBriefing()` | 获取当前分支有效的最近一次正式认知舞台简报（过期返回 `null`） |
| `cognition.listCovenants(options?)` | 列出私人默契；受限视角自动回退受众可见暗号，裁剪不可见参与者、历史与待回应邀约并重算 `lifecycle` / `lastTriggeredFloor` |
| `cognition.listContinuityAlerts(options?)` | 列出连续性哨兵告警（受限视角自动拦截涉及秘密楼层、不可见默契文本或未授权证据的告警） |

### 3. `temporal`（相对时钟、状态演化与多 Swipe 差分）

| 方法 | 说明 |
| --- | --- |
| `temporal.getTimeline(options?)` | 获取相对时钟与里程碑（受限视角自动脱敏秘密楼层锚点） |
| `temporal.getFloorClock(floorId, options?)` | 查询指定楼层的时钟信息 |
| `temporal.getTimeSpan(floorStart, floorEnd, options?)` | 计算楼层区间的时间跨度标签（如 `D1·晨 ~ D3·夜`） |
| `temporal.getEntityStateHistory(entityId, { slot?, asOfFloor?, perspective? }?)` | 查询实体的状态槽完整历史区间；`slot` 可选 `'holder' \| 'location' \| 'life' \| 'faction' \| 'health'` |
| `temporal.getStatesAtFloor(entityId, floorId, { slot?, perspective? }?)` | 查询实体在指定历史楼层的有效状态槽 |
| `temporal.getEventTemporalMeta(eventId, options?)` | 查询事件的双时间轴元数据（故事时间、记录楼层、抽取时间戳及各角色习得楼层） |
| `temporal.getSnapshotAsOf(floorId, { perspective? }?)` | 精确重放至指定楼层的历史切面图谱快照 |
| `temporal.diffSwipes(floorId)` | 本地投影指定楼层各候选 Swipe 在事实、认知、状态、默契、推演五个维度的因果分叉报告 |

### 4. `world`（世界脉搏推演）

| 方法 | 说明 |
| --- | --- |
| `world.getStatus()` | 返回当前聊天推演开关 `enabled`、是否已加载投影 `available` 与是否正在推演 `running` |
| `world.getSnapshot(options?)` | 获取世界推演快照。默认 `fogOfWar: 'player'`（仅返回可见外部迹象 `observableSummary`，隐藏 `latent`/`vetoed`/`diverged` 及内部动机）；传入 `{ fogOfWar: 'god' }` 返回完整上帝视角投影（禁止与 `perspective.mode === 'character'` 混用） |
| `world.getInjectionPreview(options?)` | 纯本地无副作用生成经过视角与信息迷雾过滤的世界脉搏注入文本 |

### 5. `events`（语义化领域事件）与 `utils`（公共工具）

- `events.on(eventName, listener)` 返回取消订阅函数，单个监听器异常（含返回 Rejected Promise）已自动隔离，不影响主流程与其他订阅者。支持事件：
  - `ready`、`disposed`
  - `chat_changed`、`graph_updated`、`covenants_updated`、`simulation_updated`
  - `recall_completed`、`stage_compiled`
  - `extraction_status`（附带当前 `activeJobs`）
- `utils.cleanTags(text)`：按 ChronoWeave 当前生效的全局/角色标签清洗规则净化正文并返回 `CleanResult`。
- `utils.estimateTokens(text)`：复用 ChronoWeave 本地 Token 估算器。

---

## 典型接入示例

### 示例 1：角色视角防穿帮检索

```js
const api = globalThis.ChronoWeaveAPI;
if (api?.isReady()) {
  const { data: lin } = api.memory.resolveEntity('林霜');
  const { data: recall } = api.memory.recall('北墙密道', {
    scope: 'all',
    totalTokens: 1200,
    perspective: { mode: 'character', entityIds: [lin.id] },
  });
  console.log('林霜视角下可回忆的事件数:', recall.activatedEventIds.length);
}
```

### 示例 2：物品持有者与位置演化追踪

```js
const api = globalThis.ChronoWeaveAPI;
const { data: keyItem } = api.memory.resolveEntity('青铜钥匙');
const { data: history } = api.temporal.getEntityStateHistory(keyItem.id, { slot: 'holder' });
for (const slot of history) {
  console.log(`f${slot.validFromFloor}..${slot.invalidAtFloor ?? 'now'}: ${slot.valueId}`);
}
```
