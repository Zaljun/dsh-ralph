# 独立测试与审查记录：@j3s5i3/dsh-ralph（v0.4 实现）

本文件记录 `DESIGN.md` v0.4 落地后的**独立**测试与审查。实现由 `lead` 完成；两名独立子智能体未参与实现，只读取设计/实现并自行运行测试：

| 角色 | 子智能体 | 边界 | 产物 |
|---|---|---|---|
| 独立测试工程师 | `ralph-tester` | 不修改 `lib/`、`tests/unit/`、`tests/e2e/`、文档；新增测试仅在 `tests/review/` | `tests/review/REPORT.md`（原始报告 + §7 修复后复测）、`tests/review/*.adversarial.test.mjs`、`design-deviations.test.mjs`、`apply-harness.mjs`、`*-probe.mjs` |
| 独立代码审查者 | `ralph-reviewer` | 只读（不改任何文件），对照 rc.1 宿主源码逐条核实 API 与生命周期 | 审查报告（结论见本文 §2） |

两名子智能体均未安装插件、未触碰真实 profile（`~/.dsh`）；e2e 只使用工作区 `.e2e/` 下的隔离 `DSH_HOME` 与 headless profile。第一轮复测避免共用 `.e2e/` 目录，e2e 由实现者与测试者（第二轮）分别独立运行。

---

## 1. 第一轮独立结果

### 1.1 独立测试工程师（仅静态阅读 + 单测 + 自建夹具；不跑 e2e）

| 命令 | 结果 |
|---|---|
| `node --test --test-isolation=none "tests/unit/*.test.mjs"` | 43/43 通过 |
| `node --test --test-isolation=none "tests/review/*.adversarial.test.mjs"` | 77/77 通过（7 个文件） |
| `node --test --test-isolation=none tests/review/design-deviations.test.mjs` | 0/5（5 个故意断言设计要求的失败用例，作为缺陷证据） |
| `$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE tests/review/apply-harness.mjs` | 31 项：29 PASS，2 项偏差确认 |
| `Config` schema 探测（DSH 自带 Node 运行时） | 省略 → 默认 29 项禁用列表；显式 `workerDeny: []` → 空列表；`agentOptions: {}` 保留；`defaultRounds` 夹到 `maxRounds` |

第一轮确认的问题（均已修复，详见 §3）：

1. 中：第 2 轮起的每轮复检失败不带上轮交接。
2. 中：第 2 轮起的轮次超时不带上轮交接，且 `renderRoundTimeout` 是死代码；超时文本未受 `maxResultChars` 约束。
3. 中/低：`startWorker` 返回后二次检查发现已中止时，`aborted` Promise 留下 unhandled rejection。
4. 低：`JSON.stringify` 不转义 U+2028/U+2029（及 U+0085），可伪造 `Ralph round:` 标题行。
5. 低：插件卸载未统一释放按 agent 保存的 disposer。
6. 低：同步 throw 的 `dispose()` 会替换已得结果。

另有设计疑问/文档漂移（非确认 bug）：显式 `workerDeny: []` 可关闭默认禁扇出；`workerIds` 在 DESIGN 中残留；`package.json` 与 §6 草案的偏差；`tests/unit` 未覆盖 `apply()`；正常流程无 debug 日志；`agentPreset`/`workerDeny` 不 trim；目录键大小写折叠；`agent/disposed` 未带 `global`；`retirement` 文案硬编码等。

### 1.2 独立审查者（只读，对照 rc.1 宿主源码）

审查者核实了宿主 API 语义并确认多数用法正确（`ctx.tools.register/restrict/guard` 的 scope、`agent/created` 时序与 bail、`tools/result` 同一 exec 对象、`concludeTurn`、PTC 嵌套、`startActivation` 参数与 capability、`getProvider`/`resolveMaxDepth`/`capacityOf`、`permissionPresets.current`、`planMode.get`、`sandboxPolicy`、`defineTool` schema、`ctx.systemPrompt.section`、`defineTool`/错误类构造签名、`Config` 与 Loader、`cordis` 生命周期、打包元数据等）。

新发现的高严重度问题：

- **H1**：`aborted` Promise 在 `Promise.race` 挂上处理器之前已 reject → unhandled rejection。DSH 的 fail-loud（`dsh-app-boot/src/index.ts` 的 `onRejection → proc.exit(1)`；CLI 启动安装该 handler）会将其视为致命错误。
- **H2**：`disposeWorker` 使用 `ctx.fiber.task()`，而 Cordis `_unload()` 在执行 effect disposer 之前**无超时**等待 `execution.tasks`（`cordis/src/fiber.ts:770-798,411-418`），使本插件卸载 effect 的 10 秒上限永远轮不到执行；取消/超时遗留的卡死 teardown 会拖住插件卸载/重载。

并复核确认了 M1/M2/M3 等中危问题（与测试者发现一致）。

审查者报告的“未核实/存疑”包括：Desktop 是否走 fail-loud 路径、H2 的真实“卡死 worker + 停用插件”实测、GUI 是否允许对子 agent 会话 fork/rewind、`DSH_INSTALL_DIR` 与宿主不一致时的模块实例共享、原生 `allow` 白名单、真实恢复 worker、真实模型冒烟。

---

## 2. 修复内容（第二轮）

修改文件：`lib/loop.js`（重写取消/竞态与错误渲染路径）、`lib/index.js`（卸载释放、`disposeWorker`、`isRalphWorker`、目录键、每轮 `maxDepth`、权限读取包装、`retirement`、`agent/disposed` global）、`lib/prompt.js`（`jsonLine`）；新增/更新正式单测 `tests/unit/loop.test.mjs`、`prompt.test.mjs`、`config.test.mjs`（43 → 50 个用例）；同步 `DESIGN.md` §5.6/§5.7/§5.10/§6.1/§6.2/§6.4/§7.1 与 §12 实现记录；README 测试命令更新。

| 编号 | 修复 | 关键位置 |
|---|---|---|
| H1 / 3.3 | `aborted` 只由已挂载的 abort 监听 reject，构造后立即 `.catch(() => {})`；先二次检查再进入 race；`onAbort` 先 `startDispose()` 再 reject；`disposeStarted` 防重复 | `lib/loop.js` |
| H2 | `disposeWorker` 不再登记 `ctx.fiber.task`，只用 `activeDisposes` + 卸载 effect 的 10 秒有界等待；`run` 为 async 包装 | `lib/index.js` |
| M2 / 3.1+3.2 | `recheck` 错误在 `previous` 存在时附 `handoffSuffix(previous)` 并经 `boundText(..., maxResultChars)` 写回原错误对象（保 identity/code；不可写则包装同 code + cause）；`RALPH_ROUND_TIMEOUT` 经 `renderRoundTimeout` 重建（含 `cause`）；`AbortError`/`RALPH_UNLOADED` 保持原样；第 1 轮 recheck 不附交接 | `lib/loop.js` |
| M3 / 3.6 | 所有 `dispose()` 调用改为 `Promise.resolve().then(() => run.dispose())`（或 async 包装）；同步抛错不再逃逸/替换结果 | `lib/loop.js`、`lib/index.js` |
| M1 / 3.5 | 卸载 effect 在有界等待 in-flight teardown 后遍历 `disposers` 调用并清空；`agent/disposed` 加 `{ global: true }` | `lib/index.js` |
| L2 / 3.4 | `jsonLine()` 转义 U+0085/U+2028/U+2029 为 `\uXXXX`（仍为合法 JSON，可 `JSON.parse` 还原） | `lib/prompt.js` |
| L1 | `isRalphWorker` 取第一条 descriptor，要求 `session.isOwnSeq(ev.seq)`（排除 fork 继承前缀） | `lib/index.js` |
| L3 | 目录互斥键只在 win32/darwin 折叠大小写 | `lib/index.js` |
| L6 | 每轮 `recheck` 重新读取 `resolveMaxDepth()` 并用于当轮 `startActivation.maxDepth` | `lib/index.js` |
| L8 | `planMode.get`/`sandboxPolicy` 读取/`permissionPresets.current` 抛错包装为 `RALPH_ACTIVATION_FAILED`（带 cause） | `lib/index.js` |
| retirement | 跟随 `config.toolName` 插值（默认文案不变；section 名仍为 `tool:ralph`） | `lib/index.js` |

**DESIGN 同步**：§5.6 伪代码改用非 `fiber.task` 的 `disposeWorker` 并补充取消竞态说明；§5.7 更新 `isRalphWorker`（第一条 + `isOwnSeq`）、卸载释放、`agent/disposed` global、显式空 `workerDeny` 提醒；§5.10 记录复检/超时附交接与取消/卸载例外；§6.4 `inject` 补 `systemPrompt`；§6.1/§6.2 标为历史草案；§7.1 注明实际落地测试；§12 记录全部偏差、修复与已知限制。

---

## 3. 第二轮复核结果

### 3.1 独立测试者复测（全部重新运行）

| 命令 | 结果 |
|---|---|
| `node --test --test-isolation=none "tests/unit/*.test.mjs"` | **50/50 通过**（原 43 + 新增 7） |
| `node --test --test-isolation=none "tests/review/*.adversarial.test.mjs"` | **80/80 通过**（原 77 + 新增 3） |
| `node --test --test-isolation=none tests/review/design-deviations.test.mjs` | **5/5 通过**（第一轮 0/5；现作为回归测试） |
| `$env:ELECTRON_RUN_AS_NODE='1'; & $env:DSH_NODE_EXECUTABLE tests/review/apply-harness.mjs` | **36/36 PASS**（第一轮 31 项，已扩展；DEVIATION A/B 转为 FIXED） |
| `powershell -NoProfile -ExecutionPolicy Bypass -File tests/e2e/run.ps1` | **16/16 PASS，E2E PASS**（真实隔离 profile、桩 LLM、两轮 continue→complete、工作者工具面） |

逐项确认：3.1/3.2（recheck 与超时交接、有界、保 code/cause/identity）、3.3/H1（无 unhandledRejection）、3.4/L2（转义与往返、仅 1 个标题）、3.5/M1（卸载释放、resume worker cleanup 被调用）、3.6/M3（同步抛错被吞、结果保留）、H2（`fiberTaskCalls===0`，卸载等待 in-flight dispose 的实测）、L1（own/fork 前缀/多 descriptor/无 `isOwnSeq` 回退）、L3（仅源码核对）、L6（第 2 轮 maxDepth 改用新值、归 0 时下一轮 `RALPH_DEPTH_EXCEEDED` 附交接）、L8（三种抛错均归类）、retirement（自定义 `toolName`）。

对 `DEVIATION 3` 测试断言的修改（实现者改为转义后，原断言 `prompt.includes(JSON.stringify(objective))` 检查的是修复前表示）：测试者复核认为公允，并进一步补强为“转义后合法 JSON + 两处数据槽各自 `JSON.parse` 还原 + 无原始分隔符 + 按 Unicode 换行切分仅 1 个标题”。

测试者结论：**PASS**。未发现修复引入的新确认缺陷。非阻断观察：`jsonLine(undefined)` 在绕过契约时曾会抛 TypeError（现已加固为 `'null'`）；`withHandoff` 原地修改错误消息在错误被复用时可能叠加（当前生产路径每次新建错误，不会发生）；超时错误重建保留 code/cause 但不保留对象身份（设计未要求）；DESIGN §5.7 原“最后一条 descriptor”措辞已改为“第一条”。

**收尾加固后的最终重跑**（实现者，在两名子智能体复核之后）：`jsonLine(undefined)` 防御改为 `JSON.stringify(value) ?? 'null'`（仅影响绕过契约的非法入参）。重跑：unit **50/50**、`tests/review/*.test.mjs` **85/85**（80 对抗 + 5 回归）、`apply-harness.mjs` **36/36 PASS**、e2e **16/16 PASS**。

### 3.2 独立审查者复核

结论：**修复已验证，可交付（通过）**。没有剩余高/中严重度问题；H1/H2/M1/M2/M3 与 L1/L2/L3/L6/L8/retirement 均按描述落实；四种取消/竞态路径、正常完成与同步 dispose 场景均无未处理拒绝、无重复 dispose、无结果被 dispose 覆盖；未发现新缺陷。复核时运行：unit 50/50、design-deviations 5/5、`tests/review/*.test.mjs` 82/82（tester 更新前的数量），`apply-harness.mjs` 27 PASS / 2 FAIL 为 tester 尚未更新的旧断言（第二轮已由 tester 更新为 36/36 PASS）。

审查者保留的非阻断项（已写入 `DESIGN.md` §12.2b 已知限制或本文件 §4）：`withHandoff` 第 1 轮错误未截断（题短，低）；`RALPH_UNLOADED`/AbortError 不附交接（按 §5.10 例外）；L7 result 拒绝文案仍写 "could not be started"；`snapshotEvents()` 已 deprecated；`loadHost` 仅支持 Desktop/安装内场景；卸载释放若未来引入异步 cleanup 应 `await`/`catch`；unload effect 的 `activeDisposes` 只取一次快照（极窄竞态）；插件停用后再启用时仍 live 的旧 worker 不再受 `workerDeny` 约束（防御性工具面，非沙箱边界）。

---

## 4. 仍未实机验证 / 已知限制

- e2e 覆盖正常两轮成功路径与工具面；真实 `workspace/session-stop`、归档、永久删除、3s release timeout、`roundTimeoutMs` 的真实取消时序、`stopReason: refusal`、原生 `allow` 白名单过滤 `ralph_report`（设计 V13）、真实并发与同目录、真实模型冒烟、冷恢复/续聊 worker 均未在真实宿主实机验证。
- 没有验证 npm 发布物与真实 `plugin_manager install_bundle` 装载（e2e 用 `--patch` 直接加载 `lib/index.js` 的绝对路径 overlay；bundle 的 `exports`/`icon`/`locale`/`dsh.bundle.patch` 元数据已由审查者对照宿主打包源码核对）。
- `tests/unit` 只覆盖纯模块（config/report/prompt/render/guard/loop/report-runtime）；`apply()`/预检/生命周期/`Config` schema 由真实宿主 e2e 与 `tests/review/apply-harness.mjs`（假 ctx，非真实 Cordis 容器）覆盖，后者不在 `npm test` 内。
- 需要以 `DSH_INSTALL_DIR` 或 Desktop 可执行文件路径定位宿主包；若宿主与解析到的安装不同，模块实例不共享会导致 `instanceof HarnessError` 失效。
- 设计文档 §6.1/§6.2 为历史草案，实际工程形态见 §12.1（纯 ESM JS、无构建、无 `src/`/`.d.ts`）；`workerIds` 集合未实现。
- 显式 `workerDeny: []` 会关闭默认禁扇出策略（配置信任边界，已在 README/DESIGN 提醒）。
