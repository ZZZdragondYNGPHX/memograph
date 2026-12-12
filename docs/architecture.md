# ChronoWeave 架构与接口

本文描述清单版本 **0.4.0** 的现行实现。安装、使用与分流说明见 [README](../README.md)；完整类型定义以 `src/types/` 为准。

## 运行边界

ChronoWeave 是 SillyTavern 页面内的纯前端第三方扩展，由 `manifest.json` 加载 `dist/index.js` 和 `dist/style.css`，无需独立后端或服务端插件。模型请求经浏览器直连或宿主 Connection Manager 发出；记忆图谱、Float32 向量与推演账本通过宿主 `/api/files/*` 持久化保存在 `data/<账号>/user/files/`，浏览器 IndexedDB 仅作不可变分片的只读缓存。

生成拦截只操作宿主提供的聊天副本与独立扩展 Prompt 槽位，不改写原聊天正文；MVU 仅为只读输入。从旧版 MemoGraph 升级时，保留既有本地文件前缀（`mg_*`）、宿主设置回退键与 `/mg-*` 命令别名以实现无损兼容。

## 模块职责

| 模块 | 职责 |
| --- | --- |
| `src/index.ts` | 初始化控制器、挂载三域 UI 与 `globalThis.ChronoWeaveAPI`、注册 `chronoweaveGenerateInterceptor`（及 `memographGenerateInterceptor` 兼容别名）、处理停用与卸载 |
| `src/runtime/openApi.ts` / `src/types/openApi.ts` | 统一记忆开放 API（v1.0.0）只读门面、深度冻结与密钥/向量剥离、受限视角与信息迷雾单一真相源复用、纯本地无副作用召回/舞台/推演/差分适配器与语义领域事件总线 |
| `src/runtime/controller.ts` | 设置归一化（含 `manual_qr` / `auto_async` / `auto_previous` 三档触发模式）、宿主事件监听（含 `MESSAGE_SWIPE_DELETED`、`GROUP_MEMBER_DRAFTED`）、自动本楼/上楼抽取队列与锁内防覆写/防降级保护、连续性哨兵审计、异步世界脉搏推演调度、锁内人工覆盖写链、三通道统一视角生成拦截、多 Swipe 差分、章节压缩、备份导入导出与日志 |
| `src/st/hostBridge.ts` | 宿主上下文、账号与玩家名解析、聊天标识、记忆/舞台/推演三通道 Prompt 管理（`memograph` / `chronoweave_stage` / `chronoweave_world`）、Token 计数与连接档案 |
| `src/st/truncator.ts` | 生成类型感知的截断计划、受管正则维护（`[ChronoWeave] 远楼层隐藏不发送截断`）与请求副本裁剪 |
| `src/st/mvuObserver.ts` | MVU 变量快照读取、差异计算与自动抽取等待 |
| `src/st/commands.ts` | 注册 `/cw-*` 斜杠命令（含 `/cw-sim`、`/cw-covenant`、`/cw-stage`、`/cw-diff`）与 `/mg-*` 兼容别名 |
| `src/core/extractor.ts` / `ledger.ts` / `timeline.ts` | 记忆与可选默契抽取、玩家原话证据片段保留、按活跃分支投影、人工覆盖叠加、时间标桩与相对时钟重放 |
| `src/core/covenantEngine.ts` / `cognitiveStage.ts` | 私人默契分支投影与 `KNOWS` 认知同步、三楼待回应窗口与错过结算、零 LLM 前台默契匹配、统一 `TurnStageContext` 视角裁决与五段认知舞台编译 |
| `src/core/continuityAuditor.ts` / `swipeDiff.ts` | 抽取后零 Token 连续性哨兵（认知越权/正史吃书/默契越权与错过/时间线异常）与同楼多 Swipe 五维因果差分引擎 |
| `src/core/recall.ts` / `wireEncoder.ts` / `recallDecider.ts` | 多通道记忆召回（BM25F / PPR / PMI / 向量 / Rerank / Decision 裁判）、短回复上下文保护、分桶预算选择与 `ChronoWeave v1` Wire 编码 |
| `src/core/tensionEngine.ts` | 零 Token 本地叙事张力评估（因果冲击、时间跨度、暗线共振、天命指令与日常冷却阻尼） |
| `src/core/simulationLedger.ts` | 推演增量分支投影、真相优先冲突自检（`reconcileSimulationItem`，含已删事件依赖失效）、微涟漪本地 tick、统一有效时钟与分支溯源人工覆盖 |
| `src/core/simulationRunner.ts` | 按模块开关裁剪 1–2 跳子图或全景态势（含认知差边、开放伏笔与候选 `STATE` 边），构建推演 Prompt 并严格解析校验 `SimulationTickRecord` |
| `src/core/simulationInjector.ts` | 共享 `TurnStageContext` 视角/时间/秘密文本迷雾过滤、预算裁剪、推演时钟提示与 `ChronoWeave World Live` 编码 |
| `src/core/localFileStore.ts` / `storage.ts` | SillyTavern `/api/files/*` 传输层、单一 `manifest` v2 解析器与原子提交（含 `covenantMetaFile`）、锁内覆盖合并、删 Swipe 原子清理、确定性损坏故障隔离与导入导出 |
| `src/ui/shell/` & `components/` | 三域分舱壳体（`WorkbenchShell`，含未裁决哨兵/待回应默契角标）、统一独占子界面容器（`SubViewFrame`）、LIFO ESC 栈专注抽屉（`FocusDrawer`，桌面右滑/移动底部 Sheet）、双浮层进度胶囊与星盘品牌徽标 |
| `src/ui/domains/memory/` | 记忆域视图（星图可折叠筛选弹层与「默契与认知层」、楼层/章节/单楼详情抽屉、召回透视与 Wire/舞台抽屉，以及「记忆规则」5 卡中枢 Hub 钻入抽取与触发/截断预算/检索模式/标签清洗/压缩治理子界面） |
| `src/ui/domains/simulation/` | 推演域视图（世界沙盘与时光跃迁/天命/注入预览抽屉、轻量摘要化的「默契与舞台」/人物势力/因果事件列表与详情编辑抽屉、以及「推演策略」双子界面 Hub） |
| `src/ui/domains/general/` | 通用域视图（模型渠道列表与抽屉编辑 +「外观与快捷按钮」子界面、防护模板主面 +「高级调优」子界面、存储与备份、开发日志） |

## 记忆与推演的单一真相契约

1. **权威层级**：`Memory ProjectedGraph (FACT)` > `人工推演覆盖（锁定 / 否决 / 编辑）` > `Simulation 推演产物`。
2. **分支与删楼同轨**：`SimulationDelta.key` 为 `${chatId}::${floorId}::${swipeId}`，每次推演 tick 与每条人工覆盖操作（编辑、锁定、否决、可见度变更、种子取消、时间偏移）均自带完整 `sourcePath` 与单调 `createdAt`。切换 Swipe 时投影自动回档；`MESSAGE_DELETED` 在单次 manifest 原子提交中同步清理 `floorId >= deletedFloorId` 的记忆与推演记录，且对损坏的推演分片执行故障隔离，确保记忆删楼永不被推演故障阻塞。
3. **事实冲突自检**：`reconcileSimulationItem` 在投影阶段以活动记忆图裁决推演条目——关联伏笔结案自动标 `resolved`，伏笔违约、必要 `STATE` 边失效或前提被对端有效 `FACT` 经 `CONTRADICTS` 边反驳时自动标 `diverged`。后续推演更新省略结构依赖字段时自动继承既有依赖，仅显式传空数组时解除。
4. **统一有效时钟**：推演有效时钟以正文 `ProjectedTimeline` 为基准，叠加晚于最近正文显式 `timeMark` 的推演/人工时间偏移（同楼按 `createdAt` 顺序重放）；后续正文若推进时钟，自动接管更早的推演偏移。

## 世界脉搏调度与并发边界

- **抽取后自动脉搏**：楼层抽取落盘并刷新后，若当前对话开启推演与自动脉搏，且无用户手动推演正在执行，本地调用 `evaluateWorldTension`（0 Token）：
  - `idle`：不写盘、不调模型，仅更新运行态 `lastTensionPreview`；
  - `pulse`：落盘 0 Token 本地微涟漪 tick，记录势能变化与冲突自检结果；
  - `ripple` / `epoch`：异步发起后台 LLM 推演，**不阻塞抽取返回也不阻塞用户发送消息**。
- **并发与过期写入防护**：
  - 人工推演覆盖走独立串行写链，不被自动或手动推演取消，并在调用入口固定目标 `sourcePath`；
  - 自动推演让位正在执行的手动推演；
  - 推演落盘前（含聊天写锁内 `shouldProceed` 回调）复核取消信号、聊天身份、消息引用、Swipe 路径、`graphRevision`、`graphContentVersion` 与 `simRevision`，任何事实修订或覆盖变更均会拒绝过期响应落盘；
  - 对历史楼层发起推演时，图谱、推演基线、张力评估与 `sourcePath` 统一切片至目标楼层上界，不穿越读取未来楼层。

## 三通道生成拦截、统一视角与信息迷雾

`generateInterceptor` 对记忆、认知舞台与世界推演采用三独立宿主扩展槽位，互不侵占预算，并在发布前共享同一次 `resolveTurnStageContext` 裁决结果（同一发言者、同一 `perspective` 与脱敏实体视图、同一 `asOfFloor` 历史时间上界）：

1. **世界通道（`chronoweave_world`）**：
   - 先按统一 `TurnStageContext` 过滤掉 `asOfFloor` 之后及命中受限视角秘密实体/事件/伏笔或 `observableSummary` 秘密文本的条目；
   - 仅运行纯本地 `encodeSimulationInjection`，严禁 `latent`、`vetoed`、`diverged` 及内部动机外泄；当推演时钟领先正文时钟时附带当前推演时钟行。
2. **认知舞台通道（`chronoweave_stage`）**：
   - 独立于离场世界推演（纯记忆 1v1 也可开启），仅在有实质内容时以 `WeakSet` 保护发布；
   - 按优先级（`@COVENANT_STAGE` → `@TRUTH_SYNC` → `@EPISTEMIC_LANES` → `@LOOPS_NOW` → `@RELATIONS`）严格遵守独立 `injectTokenBudget`；
   - 在受限视角下绝不输出视角角色未知秘密、他人隐秘习得、秘密改写的新暗号或未知结案同步；正式生成投递记录异步落盘并经 `shouldProceed` 守卫，与 UI 手动预览彻底解耦。
3. **记忆通道（`memograph`，最后发布）**：
   - 继承统一 `perspective` 与 `asOfFloor`，对前文提问/待回应默契下的短回复（如「嗯」）保活远期召回；受限视角下禁止第三方 `KNOWS` 边泄露他人秘密习得，隐藏玩家楼层后配对原话不从助手楼复活。

## 持久化、并发与兼容

`ChatStorageManifest` 保持 `version: 2` 向后兼容，由 `localFileStore.ts` 单一解析器统一校验 `metaFile`、`deltaChunks`、`vectorChunks`、`simMetaFile`、`simChunks` 及可选 `covenantMetaFile`（`mg_<chatHash>_cov_meta_r<rev>_<nonce>.json`）：

- 记忆、默契与推演共享同一聊天锁（同域共享锁表 + 浏览器 `navigator.locks` 跨标签页互斥）与单次 `manifest` 原子提交；
- 人工默契与推演覆盖均通过锁内 `mutateCovenantOverrides` / `mutateSimulationOverrides` 读取最新远端状态后合并提交（冲突自动重算重试），避免跨标签页覆盖竞态；
- `MESSAGE_SWIPE_DELETED` 通过 `invalidateSwipesFromIndex` 在单次原子提交中清理已删/重排索引的记忆分片、锁定快照、无哈希推演与默契覆盖/投递记录，防止同正文或索引复用串线；
- `MESSAGE_DELETED` 在单次原子提交中同步清理记忆、推演与默契记录，严格区分确定性分片损坏与临时网络/I/O 错误（临时故障绝不销毁有效分片）；`refresh()` 对损坏的默契与推演分片执行故障隔离，永不阻塞核心记忆；
- `GraphExportBundle`（v1）扩展可选 `simulation` 与 `covenants` 段（及 `FloorDelta` 可选默契/告警字段），导入旧版 v0.4.0 备份时自动清空目标对话的旧推演与默契覆盖。

## 统一记忆开放 API（v1.0.0）

`src/runtime/openApi.ts` 通过 `globalThis.ChronoWeaveAPI` 向其他 SillyTavern 扩展提供只读、深度冻结、纯 JSON 友好的统一访问入口（覆盖 `memory`、`cognition`、`temporal`、`world`、`events`、`utils` 六大域），并派发 `chronoweave:api-ready` / `chronoweave:api-disposed` 生命周期事件。所有视角脱敏、历史切面与信息迷雾过滤严格复用核心单一真相源，绝不暴露 `settings`、`apiKey`、`devLogs` 或触发额外 LLM 费用；完整契约与接入示例见 [开放 API 文档](open-api.md)。

## 验证命令

```bash
npm run typecheck
npm test
npm run build
```

测试覆盖记忆抽取与召回、本地文件原子存储与并发冲突、世界脉搏张力评估、推演分支回档与迷雾防泄密、异步推演运行时边界、`/cw-*` 与 `/mg-*` 命令以及极简手动快捷按钮。
