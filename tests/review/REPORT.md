# 独立测试报告：@j3s5i3/dsh-ralph（DESIGN.md v0.4 / DSH 0.4.0-rc.1）

- 测试角色：独立测试工程师（未参与实现；只读 `lib/`、`tests/unit/`、`tests/e2e/`、`DESIGN.md`、`REVIEW-rc1.md`）
- 日期：2026-12-29
- 结论：**FAIL（存在已确认缺陷，建议修复后复测）**。现有 43 个单测全绿；独立新增的 77 个对抗单测全绿（证明多数设计条款落实）；5 个“设计偏差复现测试”按预期失败；`apply()` 假 ctx 夹具 31 项检查中 29 项通过、2 个设计偏差已确认。
- 未运行 `tests/e2e/run.ps1`（按任务要求，避免与另一环境共用 `.e2e/`），未启动 DSH、未安装插件、未触碰 `~/.dsh`。

---

## 1. 已实际运行的命令与结果

### 1.1 现有单元测试（原样关键输出）

```
> node --test --test-isolation=none "tests/unit/*.test.mjs"
...
ℹ tests 43
ℹ suites 0
ℹ pass 43
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 38.8205
```

结论：43/43 通过，无失败、无跳过。

### 1.2 新增纯模块对抗单测（全部通过）

```
> node --test --test-isolation=none "tests/review/*.adversarial.test.mjs"
ℹ tests 77
ℹ suites 0
ℹ pass 77
ℹ fail 0
```

### 1.3 新增“设计偏差复现”测试（预期失败，作为证据）

```
> node --test --test-isolation=none "tests/review/design-deviations.test.mjs"
✖ DEVIATION 1: a second-round recheck failure must carry the last successful handoff (DESIGN §5.3, §5.10, §7.2(a)3)
✖ DEVIATION 2: a second-round timeout error must carry the last successful handoff (DESIGN §5.10, renderRoundTimeout)
✖ DEVIATION 3: JSON encoding does not keep the objective/handoff single-line for U+2028/U+2029 (DESIGN §5.5)
✖ DEVIATION 4: the post-startWorker abort path must not leave an unhandled rejected promise
✖ DEVIATION 5: a synchronous throw from dispose must not replace an already captured result (DESIGN §5.3)
ℹ tests 5
ℹ pass 0
ℹ fail 5
```

这些文件是**故意**断言 DESIGN 要求、因此在当前实现上失败的；不是测试自身写错。修复实现后它们应转绿。

### 1.4 `apply()` / `lib/index.js` 夹具（DSH 自带 Node 运行时，不启动 DSH）

命令：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE tests/review/apply-harness.mjs
```

结果：**31 项检查：29 PASS / 0 FAIL / 2 个偏差已确认**。覆盖了 `apply()` 注册的工具/守卫/提示段/监听器、假 `ctx.subagents` seam 下的完整 1 轮/2 轮流程、报告工具注册与 `workerDeny`、报告两阶段提交（含 PTC）、报告校验失败重试、待处理输入、post-execute 失败、无报告、非 completed stopReason、`startActivation` 失败、历轮工作者 restrict、预检/每轮复检（服务缺失、provider/capability、preset/broken、深度、计划模式、宽权限/allowAuto 组合、容量、busy、同目录/并发）、取消与卸载、报告工具注册失败的 fail-fast。

### 1.5 宿主/配置探测（只读）

- `tests/review/schema-probe.mjs`（在 DSH 运行时加载 `lib/index.js` 的 `Config`）：

```
SCHEMA omitted => {"maxRounds":64,"defaultRounds":16,"toolName":"ralph","allowAuto":false}
  NORMALIZED workerDenyLen= 29 first= ralph hasSubagent= true agentOptions= undefined
SCHEMA workerDeny=[] => {"workerDeny":[],...}
  NORMALIZED workerDenyLen= 0 first= undefined hasSubagent= false agentOptions= undefined
SCHEMA agentOptions={} => {"agentOptions":{},...}
  NORMALIZED ... agentOptions= {}
SCHEMA defaultRounds=99,maxRounds=10 => ... NORMALIZED defaultRounds 10 (clamp)
```

结论：schemastery 下“省略 = 缺省 29 项禁用列表”“显式 `workerDeny: []` = 空列表”“显式 `agentOptions: {}`”三者确实被区分；`defaultRounds` 夹到 `maxRounds` 生效。**这个关键安全语义是正确的**。另：`Config` 会原样保留未知配置键与 `agentOptions` 的未知键（见 §4 低风险）。

- `tests/review/host-probe.mjs` / `shape-probe.mjs`：核对 `dsh-subagent` 的 `getProvider`、`resolveMaxDepth`、`capacityOf`、capabilities 字段名（`depthLimit` / `agentPreset` / `agentOptions`）、`HarnessError(message, code, options)`、`tools.guard/register/restrict` 签名、`delegateDepthOf` 读取 `agent.options.subagentDepth` 与 `agent.session.header.delegationDepth`、`subagent/descriptor` 事件在 `data.label` 且持久化、`defineTool` 会把参数/输出 DSL 编译为 JSON schema；`lib/index.js` 在该运行时下可正常 import。均与实现假设一致。

---

## 2. 新增文件与每个测试的结果

均位于 `tests/review/`（未改任何既有文件、`lib/`、`tests/unit/`、`tests/e2e/`）：

| 文件 | 内容 | 结果 |
|---|---|---|
| `report.adversarial.test.mjs` | `validateReport`：类型/缺键/多键/未 trim/状态规则/超长边界（含 UTF-16 长度与 emoji）/不可序列化值/稀疏数组/toJSON 对象 | 10/10 通过 |
| `prompt.adversarial.test.mjs` | objective/previous JSON 编码不可伪造小节标题（换行、CR、`Ralph round:`、反引号、模板标记、10 万+字符 Unicode、代理对与孤立代理项、reportToolName 配置注入边界） | 8/8 通过 |
| `render.adversarial.test.mjs` | `boundText` 极值（0/1/13/14/15…）、代理对不劈开、maxResultChars 计入信封、五种 render 的有界性/诊断/handoff | 8/8 通过 |
| `guard.adversarial.test.mjs` | 非配置工具名放行、缺/空 agent 拒绝、深度各种输入（0/-0/字符串/NaN/超界/抛错）、精确拒绝文案、getter 抛错边界 | 6/6 通过 |
| `config.adversarial.test.mjs` | 缺省、显式 `workerDeny: []`、去重、`run_code` 过滤、`reportToolName === toolName`、非法值矩阵、`defaultRounds` 夹取、`resolveMaxRounds`、空白边界（记录在案） | 11/11 通过 |
| `loop.adversarial.test.mjs` | 用假 seam：continue→complete、blocked、budget-limited、非 completed stopReason 全枚举、无报告/空值、startWorker 抛错、result 拒绝、recheck 抛错/异步取消、取消即返回且只 dispose 一次、dispose 异步拒绝不覆盖结果、报告快照、maxResultChars、rounds 清理、childId/maxDepth/signal/prompt 传递 | 19/19 通过 |
| `report-runtime.adversarial.test.mjs` | 工具定义形状、非法参数不暂存、待处理输入、两阶段提交、终局守卫、错误结果丢弃、同/异 execution、多次成功先到为准、PTC 成功/失败/缺外层/多次嵌套、dispose 幂等与监听器释放 | 15/15 通过 |
| `design-deviations.test.mjs` | 5 个设计偏差复现（见 §3） | 0/5 通过（预期失败） |
| `apply-harness.mjs` | 不启动 DSH 的 `apply()` 集成夹具 | 31 项：29 PASS，2 偏差确认 |
| `schema-probe.mjs` / `shape-probe.mjs` / `host-probe.mjs` / `scratch-unhandled.mjs` | 只读探测与最小复现 | 探测输出见 §1.5 |

> 说明：对抗单测文件中的 `DOCUMENTED EDGE` 用例断言的是**当前已观察到的边界行为**（不是设计违规），用于把“不可达/非 JSON 入参”的理论边界留在记录里，不计入缺陷清单。

---

## 3. 已确认的问题（按严重度）

### 3.1 中：第 2 轮起的“每轮复检失败”不带上一轮交接

- **位置**：`lib/loop.js:33`（`await recheck(round)` 的错误直接冒出，不在带 `previous` 的渲染路径里）；错误由 `lib/index.js:334-356` 构造。
- **复现**：`tests/review/design-deviations.test.mjs` DEVIATION 1；或 `tests/review/apply-harness.mjs` DEVIATION B。
  - 假 seam：第 1 轮提交合法 `continue` 报告；第 2 轮前 `recheck` 抛出 `RALPH_PLAN_MODE`（或全访问 / 容量满 / provider / 深度 / 服务缺失）。
  - 实际：错误消息仅为 `Ralph cannot run while the session is in plan mode (including a pending switch).`，**没有** `Last successful handoff:`，也没有上一轮报告正文。
- **预期**：DESIGN §5.3“任何一轮失败都是错误，并带上最后一份成功的交接”；§5.10 错误文本“有上一份交接时附 `Last successful handoff:`”；§7.2(a)3 明确“第 2 轮前把父会话切到计划模式或全访问 → 第 2 轮被拒且附第 1 轮交接”。
- **影响**：父模型在中途权限/容量变化被拒时丢失上一轮已做工作的结构化交接；与明确验收条款不符。
- **备注**：第 1 轮 recheck 失败无需 handoff；第 2 轮起的 `startWorker` 失败、`result` 拒绝、非 completed、无报告等路径**都**正确带 handoff（已测），唯独 recheck 路径没有。

### 3.2 中：第 2 轮起的轮次超时不带上一轮交接（`renderRoundTimeout` 是死代码）

- **位置**：`lib/loop.js:66-78` / `lib/loop.js:81`（取消/超时走 `abortReason()` 直接抛出）；`lib/index.js:374-378` 的 `RALPH_ROUND_TIMEOUT` 文案；`lib/render.js:76` 的 `renderRoundTimeout` **从未被调用**。
- **复现**：DEVIATION 2。第 1 轮 `continue`；第 2 轮挂起后以 `RALPH_ROUND_TIMEOUT` 中止信号。实际错误消息为 `Ralph round 2 exceeded the round timeout.`，无 handoff。
- **预期**：DESIGN §5.10 错误文本列表（“Ralph round N exceeded the round timeout.” 且“有上一份交接时附 `Last successful handoff:\n<pretty JSON>`”）；§5.3“任何一轮失败都是错误，并带上最后一份成功的交接”；`renderRoundTimeout` 正是为此存在。
- **影响**：同上，超时后父模型丢失交接。

### 3.3 中/低：`startWorker` 返回后、二次检查发现已中止时留下未处理的 Promise 拒绝

- **位置**：`lib/loop.js:66-74`。`aborted` 在 `new Promise` 执行器里当 `signal.aborted` 为真时立即 `reject(abortReason())`，随后第 73 行 `if (signal.aborted) throw abortReason()` 在 `Promise.race` 挂上处理器之前抛出，导致 `aborted` 的拒绝永远无人处理。
- **复现**：DEVIATION 4；独立脚本 `tests/review/scratch-unhandled.mjs`。

```
thrown: RALPH_ABORTED
unhandled rejections: 1 [ 'RALPH_ABORTED' ]
disposeCalls: 1
rounds.size: 0
```

- **触发条件**：worker 已发布/`startActivation` 已返回后、进入 `Promise.race` 前 `signal` 变中止（例如发布期间的同步中止、或取消/超时恰好落在该窗口）。在真实宿主中 `startActivation` 在发布前会在 `throwIfAborted` 处被中止，所以常见取消路径走的是 `startWorker` reject 分支（安全）；但 loop 的第 73 行“startActivation 返回后二次检查”正是 DESIGN §5.6 明示需要的路径，该路径会产生未处理拒绝。
- **预期**：取消/超时返回正确原因，且不产生 unhandled rejection。Node 默认策略下未处理拒绝会终止进程；DSH 可能另有处理器，但这是实现缺陷。
- **建议**：把 `if (signal.aborted) throw abortReason()` 放到构造 `aborted` 之前，或对 `aborted` 先挂一个 no-op catch，或先 dispose 再抛。

### 3.4 低：JSON 编码并不能保证数据槽“单行”——U+2028/U+2029（及 U+0085）未转义

- **位置**：`lib/prompt.js:13,16`（`JSON.stringify(objective)` / `JSON.stringify(previous)` 直接拼入模板）。
- **复现**：DEVIATION 3。objective 含 `\u2028Ralph round: 99 of 99.` 时，按 Unicode 换行切分 prompt 会得到伪造的标题行：

```
["Ralph round: 99 of 99.","Ralph round: 1 of 5.","Ralph round: 98 of 99.\",\"evidence\":[]..."]
```

- **预期**：DESIGN §5.5“目标与上一轮报告都做 JSON 编码（单行），因此数据内容无法伪造出与模板小节标题同形的行”。`JSON.stringify` 不会转义 U+2028/U+2029（它们进不了 `.split('\n')` 的测试，但被许多 Unicode 感知的显示/分词器当作换行）。
- **严重度**：低（提示注入硬化；交接本来就是注入通道，设计只承诺防“意外的结构混淆”）。建议在 JSON 字符串化后额外转义 `\u2028`/`\u2029`。

### 3.5 低：插件卸载未“统一释放”按 agent 保存的 disposer

- **位置**：`lib/index.js:125`（`disposers` Map）、`:203`/`:206`（set）、`:219`（仅在 `agent/disposed` 删除）；`:131-139` 的卸载 effect 只等待 `activeDisposes`，**从不遍历 `disposers` 调用清理**。
- **复现**：`apply-harness.mjs` DEVIATION A。模拟一个历轮工作者（descriptor label 匹配）创建后卸载全部插件 effect：该 agent 的 restrict 仍在（`restrictions.length === 1`），其 cleanup 从未调用（`effectDisposed.length === 0`，`restrictionsLifted === 0`）。
- **预期**：DESIGN §5.7“监听器按 agent 保存 disposer；`agent/disposed` 时移除，**插件卸载时统一释放**”。
- **影响**：当前主要是残留限制/报告工具到 agent 自己释放为止；对已结束或被续聊的工作者不构成放大权限，但违反生命周期约定，且 `disposers` Map 在卸载后可能继续持有引用（随插件闭包 GC 才释放）。

### 3.6 低：同步 throw 的 `dispose()` 会替换已得结果（仅契约外防御缺口）

- **位置**：`lib/loop.js:82`（`await Promise.resolve(run.dispose()).catch(...)` 中 `run.dispose()` 先于 `Promise.resolve` 求值）、`:59`（取消路径同样）。
- **复现**：DEVIATION 5。seam 的 `dispose` 同步抛出时，`runRalphLoop` 以 `sync dispose failure` 拒绝，而不是返回已完成的 `complete` 结果。
- **预期**：DESIGN §5.3 “`dispose()` 的失败只 `ctx.logger.warn`，绝不替换已得结果”。
- **说明**：真实 `dsh-subagent` 的 `dispose()` 是返回 Promise 的方法（`manager.dispose` → `close` → async `finishDisposal`），不会同步抛；因此这是 seam 契约外的防御缺口，严重度低。仍建议用 `try { await Promise.resolve().then(() => run.dispose()) } catch {}` 形态包住同步抛。

### 3.7 低/设计疑问（不是确认 bug）：配置可主动关闭 D8 的“禁扇出”防护

- `lib/config.js:97-105` + `lib/../index.js:195`：显式 `workerDeny: []` 会被当作空禁用列表（schemastery 下已核实是显式语义，非误填）。此时工作者仍能看到 `subagent`/`subagent_fork`/`send_message` 等工具，只剩 `ralph` 的深度 0 守卫阻止“再起 ralph”；**工作者可派生自己的子 agent**，与 DESIGN D8“P1 禁止轮内扇出”和 §5.7 workerDeny 的理由不一致。
- 这可能是运维主动放开的选择（schema 注释表明是有意区分 omitted 与 []），但与“P1 禁止轮内扇出”的安全姿态冲突；建议至少在文档/校验里明确警告或禁止为空。

---

## 4. 与 DESIGN.md v0.4 的一致性核对（D1–D12 与主要条款）

| 决策/条款 | 结果 | 依据 |
|---|---|---|
| D1 报告工具唯一通道、不写文件 | 落实 | `lib/` 无 fs 写；`attachReportRuntime` 注册 `ralph_report`；harness 走通报告提交/落账 |
| D2 宽权限拦截（继承沙箱模式 + 预设身份；两个开关；每轮复检） | 落实 | harness 覆盖 11 组组合（danger-full-access/identity auto/默认模式/双开关）均符合；`permissionPresets.current` 对 Auto 的推导在源码上确认只有 sandbox=danger-full-access 时才是 `auto`，因此 `allowAuto` 实际需要 `allowFullAccess` 同时为真 |
| D3 计划模式（含 pending）每轮拒绝 | 落实 | harness active/pending/false/null 均测；中途切换在下一轮被拒 |
| D4 默认 16、上限 64、夹取 | 落实 | 单测 + schema probe + harness |
| D5 省略 `name`、label 带 `Ralph r<6> round n` | 落实 | harness 检查 spec 无 `name`、label 正则、同一 run 共享 tag |
| D6 不套 Host 子路由、仅 `agentOptions` 固定 | 未见偏差 | `startActivation` 未传模型选择；`agentOptions`/`agentPreset` 仅在配置时传入；继承父模型由宿主默认 |
| D7 P1 不写运行记录/文件 | 落实 | `lib/` 无文件 I/O；无状态文件 |
| D8 P1 禁扇出、默认 workerDeny 含 subagent 系列与控制工具 | 默认落实；显式 `workerDeny: []` 可关闭（见 3.7） | `DEFAULT_WORKER_DENY_EXTRA` 与 DESIGN §5.7 逐项一致（29 项含 toolName）；`restrict` 按预期调用 |
| D9 无文本兜底；报告工具注册失败 fail-fast | 落实 | harness 模拟 register 抛错 → listener 抛出 → `startActivation` 拒绝 → `RALPH_ACTIVATION_FAILED`，未起模型调用 |
| D10 `roundTimeoutMs` 默认 0，可为每轮墙钟上限 | 落实（但超时错误缺 handoff，见 3.2） | `index.js:371-379` 每轮 `AbortSignal.timeout`；中止原因映射正确 |
| D11 系统提示段默认开、可关、文案/retirement/order | 落实 | harness 逐字核对 §5.1 的 description、section text、retirement、`TOOL_SUBAGENT` order；`promptSection:false` 时无段且 description 追加策略句 |
| D12 包名 `@j3s5i3/dsh-ralph` | 落实 | package.json:2 |
| §5.2 报告工具四道约束（concludeTurn、终局守卫、权威 `tools/result` 两阶段提交含 PTC、待处理输入拒绝） | 落实 | `report-runtime` 15 项对抗测 + harness 真实 PTC 流程；`tools/result` 的 exec 身份同一性已从 `dsh-tools/src/pipeline.ts` 源码确认（createExecution 的 execution 同时传给 execute 和 notifyResult） |
| §5.3 轮次状态机与终态 | 基本落实；**错误交接缺 recheck/timeout** | 3.1/3.2；其余 stopReason/无报告/启动失败/result 拒绝/budget-limited 均正确 |
| §5.4 校验规则与 `maxHandoffChars` 精确边界 | 落实 | 对抗测覆盖键集合、trim、状态规则、UTF-16 长度边界、超长拒绝不截断 |
| §5.5 固定模板 + 数据槽 JSON 编码 | 基本落实；U+2028/2029 边界见 3.4 | 模板正文逐句核对一致；换行/伪造标题/反引号/代理对均不能产生模板标题行（除 U+2028/2029） |
| §5.6 启动 spec 与取消/收尾 | 基本落实；见 3.3/3.5 | spec 字段（provider/label/childId/prompt/parent/signal/delivery/maxDepth/agentPreset/agentOptions）核对无误；取消即返回、dispose 后台跟踪、卸载等待上限均在 |
| §5.7 守卫 + 工作者工具面 + 卸放清理 | 守卫/工具面/续聊识别/过滤 `run_code` 均落实；卸放清理见 3.5；`agent/disposed` 未传 `{global:true}`（与 `agent/created` 不对称；design 代码片段本身也未传，属设计级风险） | harness + host 源码 |
| §5.8 预检 11 项与每轮复检 | 落实（顺序略有不同但不影响 fail-closed；首轮 busy 在 recheck 容量之前） | harness 覆盖每类错误码 |
| §5.9 配置字段/默认值 | 字段与默认值一致；schema 省略/空的区分正确 | schema-probe + 单测 |
| §5.10 文本/可观测性/日志 | 文本正确；错误 handoff 有 3.1/3.2；正常流程无 `debug` 日志（只有 warn）；错误 recheck 文案未受 `maxResultChars` 约束 | 源码检查 |
| §5.11 错误码 | 16 个码全部出现且映射正确 | grep + harness 触发大部分 |
| §6.1/6.2 目录与 package.json 草案 | **偏离**：无 `src/`（README 说明 lib 为手写 ESM）、无 `lib/types/*.d.ts`、`exports` 无 `types` 条件且额外暴露内部子路径、无设计草案里的 `devDependencies` | package.json:8-21；README:16 |
| §6.3 cordis.patch.yml | 一致 | 3 行 insert |
| §6.4 入口导出 | 基本一致；`inject` 增加 `systemPrompt`（实际用到该服务，必要且合理） | index.js:81-82 |
| §7.1 单元测试计划 | **部分缺口**：`tests/unit` 没有 `worker-setup`/`preflight`/`lifecycle`/`Config`（验收表里的“worker-setup、preflight、lifecycle”）对应的单测文件；`lib/index.js` 不被现有 43 个单测覆盖（只由 e2e/我的夹具覆盖） | 文件列举 |
| §7.3 文档要求 | README/DETAIL 均有“仅用户明确要求时用、完成是自报、权限范围、P1 限制” | README/DETAIL |

### 4.1 其他小偏差/文档漂移（低）

1. **`workerIds` 不存在**：DESIGN §5.3 的流程与 §7.1 的 loop 用例提到 `workerIds.add/delete`；实现只用 `rounds` + descriptor label 识别。功能上不依赖它，属设计文档残留/漂移。
2. **`disposers` 的卸载释放**：见 3.5。
3. **日志级别**：DESIGN §5.10 说正常流程 `debug`；实现只有 `safeWarn`（警告）与 dispose/卸载相关 warn，没有任何 debug 日志。
4. **`retirement` 文案硬编码 “The ralph tool…”**（`lib/index.js:227`）：当配置自定义 `toolName` 时仍写 ralph；section 名固定 `tool:ralph` 是设计既定，但 retirement 的文案不一致。低。
5. **`agentPreset` 与 `workerDeny` 不做 trim**：`normalizeConfig` 接受 `' preset '` 与 `' '` 这样的禁用名（`config.js:109-113,101-104`）；工具名/provider 却严格拒绝首尾空白。低。
6. **目录键统一小写**（`index.js:324`）：在大小写敏感文件系统上会把 `/tmp/A` 与 `/tmp/a` 视为同一目录，过度互斥；Windows 上必要。低（跨平台）。
7. **recheck 错误文本未套 `maxResultChars`**（index.js:334-356 固定文案，含配置的 provider/agentPreset 名字）：超长配置值可能使错误文本超过上限；低。
8. **`agentOptions` / 顶层未知配置键不被 schema 拒绝**（schema-probe）：schemastery 原样保留未知键并传给 `startActivation.agentOptions`；若宿主 agentOptions 校验严格，可能在本轮启动失败（RALPH_ACTIVATION_FAILED）。低/待真实宿主验证。
9. **`Config` 允许 `toolName`/`reportToolName` 含内部换行等字符**，由 `normalizeConfig` 仅在 apply 时做首尾/保留名校验；`toolName`/`reportToolName` 的 `prompt` 插值注入属配置信任边界（报告只作 hardening 注记）。
10. **`agent/disposed` 未带 `{global:true}`**：按 dsh-scope 源码，根作用域监听器仍能收到后代事件；若插件被装进作用域则可能收不到 disposed → `disposers` Map 残留。当前 bundle 挂 profile 根，风险低；需要真实 Cordis 挂载验证。
11. **`validateReport` 的理论边界**（非 JSON 入参不可达，不算 bug）：稀疏数组空洞通过 `every`（JSON.stringify 后变成 `null`）；带原型 `toJSON` 的非普通对象可通过并绕过长度测量；own getter 抛错会逸出。已用 `DOCUMENTED EDGE` 测试记录。
12. **`RALPH_ROUND_FAILED` 前允许 `stopReason` 为 undefined**：已测可用，文案 `stopReason: undefined`；宿主结果类型可扩展，处理符合“未知值按未正常结束”。

---

## 5. 没做/做不到的检查（明确说明）

1. **没有运行 `tests/e2e/run.ps1`、没有启动真实 DSH Host**（任务要求）。因此以下 e2e/真实宿主断言**未独立验证**：
   - 真实 `--dump-config` 包含 `dsh-ralph` 行；
   - 真实 `agent/created` 时序、工作者第一次请求里 `ralph_report` 出现且 `workerDeny` 工具消失、工具清单恰等于预期；
   - 真实 `tools/result` 对报告工具与 PTC 的落账（虽从 dsh-tools pipeline 源码确认 exec 身份同一，且我的假 ctx 夹具走通）；
   - 真实取消/卸载/会话归档/删除（`workspace/session-stop`、3s release timeout）、`roundTimeoutMs` 的真实 AbortSignal 时序；
   - 原生根注册表 `config.allow` 白名单过滤 `ralph_report` 的 fail-fast 行为（V13）；
   - 真实 `agent/created` 的 listener 异常是否如预期让 `startActivation` 拒绝（我的夹具模拟了该契约）；
   - `ctx.on('agent/disposed')` 实际到达、`ctx.systemPrompt.section` 的卸载自动释放（我只做了源码推断/假 ctx）；
   - 计划模式/宽权限/Auto 在真实 `permissionPresets`/`sandboxPolicy` 服务中的值；
   - 真实模型冒烟、`callTimeoutMs` 与 timeout-policy 映射。
2. **未安装插件、未修改 profile、未触碰 `~/.dsh`**；`Config` 与 `apply` 的验证是在 DSH 自带 Node 运行时里 **import 插件模块 + 假 ctx**，没有启动 DSH 进程。
3. **未用真实 Cordis 容器运行 `apply`**：假 ctx 模拟了 `ctx.effect`/`ctx.on`/`ctx.tools`/`ctx.fiber` 的生命周期语义（包括 `autoDisposers` 代表 Cordis 的自动释放），但无法替代真实 Cordis 的序列调度、异常隔离与 fiber 时序；若需最终确认，应跑 e2e。
4. **未验证 npm 发布物**（无 `src/`、无 `.d.ts`）与真实 `plugin_manager install_bundle` 加载；也未验证 `--patch` 绝对路径加载路径解析（`loadHost` 的 fallback 逻辑只在 DSH Node 运行时用 `DSH_INSTALL_DIR` 实测通过）。
5. **未做跨进程/同目录并发真实协调**（P1 明确不做）；未做性能/内存长期测试。
6. **未验证 `workerDeny` 默认名单与当前 DSH 实际工具表的一致性**（例如未来新增的 `plugin_manager`/`present` 等）；只核对了实现与 DESIGN 名单逐项一致。

若必须补一个 e2e，我建议优先验证：**第 2 轮 recheck 失败（计划模式/全访问）时错误文本包含第 1 轮交接**，以及真实取消发生在 `startActivation` 返回后不再出现 unhandledRejection（在 DSH 的 `--json` 进程 stderr/退出码上观察）。

---

## 6. 总体结论

- **当前实现是可工作的 P1 骨架**：43 个既有单测全绿；独立对抗测试证明报告校验、模板数据槽（除 U+2028/2029）、渲染截断、守卫、配置归一化、报告两阶段提交/终局守卫/PTC、禁止扇出默认名单、每轮复检矩阵、禁扇出、worker 生命周期、fail-fast 等核心设计都确实落实。
- **但实现尚未完全满足 DESIGN.md v0.4 的验收条款**：至少 2 个中等缺陷（第 2 轮起的 recheck 错误与超时错误丢失上一轮交接，违背 §5.3/§5.10/§7.2(a)3，且 `renderRoundTimeout` 死代码佐证）、1 个取消窗口的 unhandled rejection（3.3）、1 个提示单行保证的 U+2028/U+2029 缺口、1 个卸放清理缺失。核心路径与多数安全属性可用，问题集中在错误路径与边界。
- **可交付判定：FAIL（修复 3.1、3.2、3.3 后复测可望通过；3.4–3.7 建议一并修）**。其中 3.1/3.2 是设计明确要求的父模型可观测性，不应以“只是文案”忽略；3.3 视宿主 unhandledRejection 策略可能升级为进程级问题。

（本报告未修改任何实现/既有测试；所有复现代码在 `tests/review/` 下，可直接重跑。）

---

## 7. 修复后复测（2026-12-29，第二轮）

**复测结论：PASS（无阻断项；原 6 项确认缺陷与 H1/H2、L1/L3/L6/L8、retirement 均已独立验证修复；未发现修复引入的新的高/中/低确认缺陷）。** 第一轮的缺陷记录保留在 §3，以下为当前状态。

### 7.1 本轮实际运行的命令与结果

| 命令 | 结果 |
|---|---|
| `node --test --test-isolation=none "tests/unit/*.test.mjs"` | **50/50 通过**（原 43 + 实现者新增 7；无失败/跳过） |
| `node --test --test-isolation=none "tests/review/*.adversarial.test.mjs"` | **80/80 通过**（7 个文件；我新增了 3 个针对修复边界的对抗用例） |
| `node --test --test-isolation=none "tests/review/design-deviations.test.mjs"` | **5/5 通过**（第一轮为 0/5；这些用例现在作为回归测试） |
| `$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE tests/review/apply-harness.mjs` | **36/36 PASS**（上一轮 31 项；扩展了假 ctx 建模与修复回归） |
| `powershell -NoProfile -ExecutionPolicy Bypass -File tests\e2e\run.ps1` | **16/16 PASS，E2E PASS**（真实隔离 profile + 真实 Host + 桩 LLM） |

e2e 原样输出：

```
[PASS] composed config contains the dsh-ralph row
[PASS] headless exit 0
[PASS] no loader warnings on stderr
[PASS] ralph tool_call emitted
[PASS] ralph tool_result succeeded
[PASS] two rounds reported and committed
[PASS] final text present
[PASS] stub saw 4 non-auxiliary model calls
[PASS] parent request offers ralph
[PASS] worker requests carry the round prompt
[PASS] worker 1 request offers ralph_report
[PASS] worker 2 request offers ralph_report
[PASS] workers do not see ralph
[PASS] workers do not see denied tools
[PASS] parent final request still offers ralph
[PASS] worker 1 tool list equals parent minus workerDeny plus ralph_report
E2E PASS
```

### 7.2 逐项核验第一轮发现

| 第一轮发现 | 当前实现与验证 | 结论 |
|---|---|---|
| **3.1 / M2：第 2 轮起 recheck 失败缺 handoff** | `lib/loop.js:35-47` 的 `withHandoff()` 在 `previous` 存在时追加 `handoffSuffix(previous)` 并用 `boundText` 按 `maxResultChars` 截断；`loop.js:64-68` 包裹 recheck 抛错。DEVIATION 1 通过（错误对象身份与 code 不变、含完整上一轮 JSON）；我新增了 `loop.adversarial` 的“有界 + 身份/code 保留”和“message 不可写时包装同 code”两个用例，均通过。`apply-harness` 中第 2 轮 plan mode / 全访问 / 容量耗尽三条路径均断言含 `Last successful handoff`，全部通过；第 1 轮失败仍不带 handoff。 | **已解决** |
| **3.2 / M2：第 2 轮起超时缺 handoff，`renderRoundTimeout` 未用** | `lib/loop.js:54-59` 的 `mapAbortError()` 将 `RALPH_ROUND_TIMEOUT` 经 `renderRoundTimeout({round,lastReport})` 重建（含 handoff、受 `maxResultChars` 约束）；`loop.js:63,69,83,117` 统一经过它；`RALPH_UNLOADED` / `AbortError` 保持原对象。DEVIATION 2 通过；实现者新增的首轮/第 2 轮 timeout 单测通过；`renderRoundTimeout` 不再是死代码。 | **已解决** |
| **3.3 / H1：startWorker 返回后二次检查的 unhandledRejection** | `lib/loop.js:98-105,111-114`：`aborted` 先构造并挂 `.catch(()=>{})`，先检查 `signal.aborted` 才添加 `onAbort`，`onAbort` 仅拒绝一次。DEVIATION 4 通过（20ms 后 `unhandledRejection` 计数为 0）；实现者新增单测通过；我的 `scratch-unhandled.mjs` 及 `loop.adversarial` 的取消测试均未再出现未处理拒绝。 | **已解决** |
| **3.4 / L2：U+0085/U+2028/U+2029 破坏“单行 JSON”保证** | `lib/prompt.js:12-17` 新增 `jsonLine()`，额外转义 U+0085/U+2028/U+2029；`lib/prompt.js:29,32` 使用。DEVIATION 3（修改后）通过；实现者新增 prompt 单测通过；我新增 `prompt.adversarial` 用例对 objective 与 previous 两个槽做无原始分隔符、Unicode 行切分仅 1 个标题、`JSON.parse` 完整往返验证，通过。 | **已解决** |
| **3.5 / M1：插件卸载未统一释放 per-agent disposer** | `lib/index.js:130-146` 在卸载 effect 中等待 in-flight teardown（≤10s）后遍历 `disposers` 调用并清空；`:237` 的 `agent/disposed` 监听加 `{global:true}`。`apply-harness` 的 FIXED A 断言请求卸载后 resumed worker 的 cleanup 被调用（`effectDisposed=1`、`restrictionsLifted=1`、`restrictions=[]`），通过；当前轮 worker 正常 teardown 与卸载路径也通过。 | **已解决** |
| **3.6 / M3：同步 throw 的 dispose 替换结果** | `lib/loop.js:94-96` 取消路径与 `:122-127` 正常路径改用 `Promise.resolve().then(() => run.dispose())` 并 catch；`lib/index.js:155-166` 的 `disposeWorker` 改为 async 包装 `run`，同步 throw 变 rejection 且在 catch 内处理。DEVIATION 5 通过；实现者新增单测通过。 | **已解决** |
| **H2：`ctx.fiber.task` 让 Cordis 卸载无上限等待** | `lib/index.js:155-166` 不再调用 `ctx.fiber.task`，直接 async `run()` + `activeDisposes` 跟踪；卸载 effect 有界等待。我核对了 Cordis `fiber.ts:787` 确实在 effect disposers（`:788`）之前无超时地 `await Promise.allSettled(execution.tasks)`，因此该修改方向正确。`apply-harness` 的 `fiberTaskCalls === 0` 断言通过；H2 用例以 60ms 的 in-flight dispose 证明卸载 effect 等待 activeDisposes 后再释放，通过。 | **已解决** |
| **L1：fork 继承前缀的 descriptor 误伤** | `lib/index.js:176-189` 改为只取第一条 `subagent/descriptor`，且 `session.isOwnSeq(ev.seq)` 为 false 时直接不算。我核对宿主 `foldSubagentDescriptor` 使用 `events.find`（第一条，`descriptor.ts:170-175`，注释说明每个会话只追加一个 descriptor），`SessionEvent` 带 `seq`（`types.ts:499-503`），`Session.isOwnSeq` 存在（`session.ts:114`）。`apply-harness` 新增用例：own 单 descriptor 识别；fork 继承前缀（isOwnSeq=false）+ 后续 own descriptor 不识别；多 own descriptor 取第一条；无 `isOwnSeq` 时回退第一条——全部通过。DESIGN §5.7 写的是“最后一条 descriptor”，现在的实现与宿主语义（第一条）一致，属应更新设计措辞的文档漂移，非代码缺陷。 | **已解决（附文档建议）** |
| **L3：目录键全平台小写** | `lib/index.js:343` 只在 `process.platform === 'win32' / 'darwin'` 时折叠大小写。源码核对通过；本轮是在 Windows 上运行的，非 Windows 的运行时行为未实机验证（见 §7.4）。 | **已修复（源码核对）** |
| **L6：每轮复检后的 maxDepth 未用于当轮启动** | `lib/index.js:336,356,390,415`：`roundMaxDepth` 在每次 recheck 时重新 `requireDepth()` 并用于 `startActivation.maxDepth`。`apply-harness` 新用例：第 1 轮 depth=1、第 2 轮前改为 3 → 第 2 个 spec `maxDepth=3`；中途改为 0 → 下一轮 `RALPH_DEPTH_EXCEEDED` 且附 handoff，均通过。 | **已解决** |
| **L8：权限状态读取抛错未归类** | `lib/index.js:364-371` 包裹 `planMode.get`、`sandboxPolicy.overrideOf/defaultMode`、`permissionPresets.current`，抛错转为 `RALPH_ACTIVATION_FAILED`。`apply-harness` 对三种读取分别抛错验证 code 与文案，均通过。 | **已解决** |
| **retirement 文案不跟随 toolName** | `lib/index.js:245` 改为 `The ${config.toolName} tool ...`；`apply-harness` 新用例确认自定义 `toolName: 'loop_it'` 时 retirement 为 `The loop_it tool ...`，section 名仍为 `tool:ralph`。默认 `ralph` 下与旧文案一致。 | **已解决** |

### 7.3 对 DEVIATION 3 测试修改的公允性复核

实现在 `prompt.js` 转义了 U+0085/U+2028/U+2029。原断言 `prompt.includes(JSON.stringify(objective))` 要求的是修复前的原始字符表示（原始 U+2028 仍在 JSON 字符串值里），对于修复后的等价 JSON 转义形式必然失败；若继续保留它，只能通过去掉转义修复来满足，方向相反。修改后的测试（我进一步补强）：

1. 断言 prompt 含 `escaped(objective)` / `escaped(previous)`（即把上述三个字符写成 `\uXXXX` 的合法 JSON）；
2. 断言 `JSON.parse(escaped(objective))` 与原 objective 深相等，`JSON.parse(escaped(previous))` 与原 previous 深相等（完整往返）；
3. 从 prompt 中实际取 objective 行与 handoff 行再 `JSON.parse`，分别还原为原值；
4. 断言 prompt 不含原始 U+0085/U+2028/U+2029；
5. 用 Unicode 行切分后，标题行仍只有 `Ralph round: 1 of 5.`。

这比原断言更严格，没有放松要求；**公允**。独立新增的 `prompt.adversarial` 用例也按同样方式验证并通过。

### 7.4 修复后新增/修改的测试与夹具

`apply-harness.mjs`（现 36 项全 PASS）本轮修正的建模：

- `defineTool`：假 ctx 直接使用宿主真实 `defineTool`，按编译后的 JSON Schema 形状断言（`parameters.type/properties/required`、`output.schema.required`、`json` → `{}`、`timeoutMs` 仅配置时存在等），不再用 DSL 形状。
- `systemPrompt.section`：模拟 Cordis 把 section/`ctx.on` 的 disposer 归属到插件 ctx，`unloadPlugin()` 同时释放 `effects` 与 `autoDisposers`；section 卸载后从 `state.sections` 移除。
- agent ctx：`effect()` 返回单次生效的 disposer，activation 销毁时调用这些 disposer；`activate` 状态与 `agent/disposed` 对齐；补充 `session.seq`、`isOwnSeq` 与第一条 descriptor 的 fork 前缀模型。
- 修复回归：FIXED A/B 改为普通 PASS 用例；新增 retirement、isRalphWorker、L6、L8、H2（fiber.task 计数与卸载等待）、mid-loop plan/full/capacity handoff 断言。
- 计数：`loop.adversarial` 21（+2）、`prompt.adversarial` 9（+1），总计 80。

`design-deviations.test.mjs` 的标题/顶部注释更新为“第一轮偏差的回归测试（已修复）”，DEVIATION 3 按 §7.3 补强；没有删除或放宽任何原始要求。

### 7.5 是否发现修复引入的新问题

**未发现新的确认缺陷（高/中/低）。** 仅记录以下非阻断边界观察，供后续整理：

1. `jsonLine(value)` 仍假定 `JSON.stringify(value)` 返回字符串；若**绕过当前工具/循环契约**直接调用 `buildRoundPrompt({ objective: undefined })`，`JSON.stringify(undefined)` 为 `undefined`，`.replace` 会抛 TypeError（修复前会插值成文本 `undefined`）。当前 `ralph` 工具在 execute 前校验 `objective` 为非空字符串，loop 的 `previous` 只会是已校验报告或 `undefined`（走 none 分支），不可从真实调用到达；如希望公共函数更宽容可加保护。
2. `withHandoff` 在 message 可写时原地修改原 Error 对象；当前 `index.js` 的 recheck 每次构造新 `RalphError`，不会跨轮/跨运行复用；若有外部调用者复用同一个错误对象并发跑多个 loop，可能出现 handoff 文本叠加。属 API 使用边界，不影响当前插件。
3. 超时错误现在被重建为新 `RalphError`（保留 code，cause 指向原错误），不再保留原错误对象身份；DESIGN 未要求对象身份，实际 code/文本均正确。
4. L1 的“第一条 descriptor”与 DESIGN §5.7 的“最后一条 descriptor”措辞不一致；实现与宿主 `foldSubagentDescriptor` 一致（宿主每个会话追加且只追加一个 descriptor，fork 继承前缀的 isOwnSeq=false 不计），建议更新 DESIGN 文案而非改代码。

### 7.6 仍未覆盖 / 仍未改变的残余（非本轮阻断项）

- e2e 已运行并通过，但 e2e 只覆盖正常两轮成功路径与工具面；**未**实机验证：真实 `workspace/session-stop`/归档/永久删除/3s release timeout、真实 `roundTimeoutMs` 取消时序、真实 `stopReason: refusal`（父归档）、真实原生 `config.allow` 白名单过滤 `ralph_report`（V13）、真实并发/同目录、真实模型冒烟。相关逻辑仍只有假 ctx/假 seam 覆盖，或只由静态源码核对。
- 未在非 Windows 平台实机验证 L3（本轮在 Windows 上运行；仅源码核对 `process.platform` 分支）。
- 第一轮报告中属于**设计疑问/文档漂移、未要求本轮修复**的项仍然存在：显式 `workerDeny: []` 可关闭 D8 禁扇出（只剩 `ralph` 深度守卫）；`package.json` 无 `src/`、无 `lib/types/*.d.ts`/`types` exports、无 devDependencies；`workerIds` 在 DESIGN 中残留；正常流程无 debug 日志；`agentPreset`/`workerDeny` 不做 trim；`reportToolName` 等配置值可含换行（配置为信任边界）；`agentOptions`/顶层未知键不被 schemastery 拒绝；`validateReport` 的稀疏数组/toJSON/getter 理论边界。这些不是本轮修复引入的回归，且不属于已确认的高/中缺陷；是否处理由后续决定。
- 未用真实 Cordis 容器直接运行 `apply`；假 ctx 已按 Cordis 的 effect/监听器归属、卸载顺序（卸载 effect 最后执行）和 `section` 自动释放建模，但真实 Cordis 的异常隔离/时序仍以 e2e 和源码核对为准。
- 未安装/修改 profile、未触碰 `~/.dsh`；`Config` schema 仍以 DSH 自带 Node 运行时只读探测（本轮未重新运行 schema-probe，前轮结果未变）。

### 7.7 最终结论

**PASS。** 第一轮报告的 6 项确认发现全部修复并由独立测试覆盖；H1/H2 与 L1/L3/L6/L8、retirement 的修复也逐项验证。单测 50/50、独立对抗 80/80、偏差回归 5/5、`apply()` 夹具 36/36、真实宿主 e2e 16/16 全部通过。未发现新的确认缺陷；§7.5/§7.6 的非阻断观察与残余项不影响本轮交付判定，但建议后续把 e2e 扩展到真实取消/卸载/删除和时间窗口，并更新 DESIGN 中与宿主一致的 descriptor 措辞。
