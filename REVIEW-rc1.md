# 审核记录：DESIGN.md v0.3 × DSH 0.4.0-rc.1

- 日期：2026-12-29
- 被审对象：`DESIGN.md` v0.3（2026-12-26，目标基线 `0.4.0-alpha.2`）
- 运行环境：DSH `0.4.0-rc.1`（Desktop profile；`cordis` 4.3.0、`schemastery` 3.21.0、全部 `@deepseek-ai/dsh-*` 0.4.0-rc.1）
- 审核人：三位未参与设计的独立 agent，全程只读
  - `rc1-delta`：版本漂移核对（接缝表逐条、升级指南新增条目、打包与门禁、工具名）
  - `rc1-critique`：独立设计审视（先形成自己的清单，再读上一轮 `REVIEW.md` 比对）
  - `rc1-trace`：关键机制的源码静态追踪
- 裁决人：方案作者（lead）。"复核"列注明哪些承重事实由作者读原文或运行时契约亲自核实，其余为审核人核实、作者未复核。
- 结论：**骨架在 rc.1 上成立，v0.3 不能直接作为开发依据**。4 个阻断项、11 个重要项、11 条建议；上一轮（v0.1→v0.2）的裁决复核后基本正确，v0.2→v0.3 的 alpha.2 适配此前没有独立审核。

---

## 1. 阻断项

| # | 问题 | 裁决 | 复核 | 修订方向 |
|---|---|---|---|---|
| Z1 | 版本基线是 alpha.2；rc.1 的 `cordis` 4.3.0 / `schemastery` 3.21.0 与方案 peer 范围 `~4.2.2-alpha.4` / `~3.20.2-alpha.4` 不符。门禁只查 `engines.dsh`（`^0.4.0-alpha.2` 在 rc.1 通过），所以不会报错，但声明与实际不符 | 采纳 | 已复核（安装内 `package.json`；`@deepseek-ai/dsh-tools@0.4.0-rc.1` 已发布到 npm） | `engines.dsh` 与 dsh-* peer 改 `^0.4.0-rc.1`，`cordis ~4.3.0`、`schemastery ~3.21.0`，devDependencies 对齐 rc.1；§9.1 改成"每次 DSH 版本变化必须重跑的事实清单" |
| Z2 | 报告工具比它替换掉的旧版 `structured_output` 更松：缺 `concludeTurn()`（报告即终局）、终局守卫、只在权威 `tools/result` 成功后落账的两阶段提交、待处理输入时拒绝提交；多了文本兜底与"最后一次为准"。工作者可以先报 complete 再继续改工作区 | 采纳 | 已复核（读 `OLD\dsh-subagent\src\structured.ts:96-153`） | `ralph_report` 补齐四道约束（含 PTC 外层等待）；兜底删除或严格定义；工具注册失败 fail-fast |
| Z3 | 工作者后代无人清理：`dispose()` 不停工作者派生的后代；`drainDescendants` 只接受树根。v0.3 允许工作者扇出，与 §2.2"轮内扇出是非目标"自相矛盾；轮末删除 `workerIds` 后新生后代不再受 `workerDeny` 治理 | 采纳 | 已复核（`cordis_inspect` Service `subagents`：`drainDescendants` "Ordinary members are ignored"；`ctx.subagents` 没有按目标释放他人 activation 的方法） | P1 禁扇出（与旧版"一轮一个全新子 agent"一致）；扇出留到 P3 |
| Z4 | 宽权限与计划模式只在第 1 轮前检查一次。长循环期间权限会变，每轮工作者的策略是委派时刻捕获的 | 采纳 | 已复核（Auto 集成卸载会把 live Auto 会话迁到 `danger-full-access`：`dsh-experimental-auto-review\src\index.ts:800-809`） | 每轮开头复检深度 / 容量 / 计划模式 / 宽权限；`allowFullAccess` 拆成"放行全访问模式"与"放行 Auto 身份" |

## 2. 重要项

| # | 问题 | 裁决 | 复核 | 修订方向 |
|---|---|---|---|---|
| I1 | 取消 / 卸载可能不释放父回合：执行器不放弃已启动的工具体，`dispose()` 等工作者空闲，`result` 在 teardown 之后才落定 | 采纳 | 已复核（`contracts.ts:60-66`；追踪确认 `result` 落定顺序） | `Promise.race([activation.result, abort])`；中止后不 await `dispose()`（后台跟踪）；卸载等待设上限；增加每轮墙钟上限配置 |
| I2 | `workerDeny` 在 rc.1 上既漏又冗余：漏 `session_send_message`、`list_agents`、`wait_agent`、`cua_run_code`；`schedule_*` 与 goal 工具宿主已对子 agent 拒绝 | 采纳 | 已复核（工具名；`dsh-tool-schedule\src\index.ts:315`、`dsh-tool-goal\src\authority.ts:66`） | 默认名单补漏；已拒项标为纵深防御；§5.12 补"宿主各插件自己的授权模型" |
| I3 | 被续聊 / 冷恢复的工作者不受治理：`workerIds` 是运行态集合，恢复后已空 | 采纳 | 审核人核实 | 用持久标记识别（工作者日志里的 `subagent/descriptor.label` 前缀）；恢复时只施加 `workerDeny`，不注册报告工具 |
| I4 | 使用策略被无谓收窄：被劝阻的是工具的 `guidance` 字段，不是 `ctx.systemPrompt.section()` | 采纳 | 已复核（`practices.md:18`） | 增加可配置的 `tool:ralph` 系统提示段（默认开），启用时工具描述不再重复使用策略 |
| I5 | 兜底解析的输入不是"最终消息"（可能是累计文本流；只数合法块） | 采纳 | 审核人核实 | 随 D9 处置：删兜底则本项消失；保留则须精确定义 |
| I6 | 报告工具注册失败只记日志，整轮白跑；`disposers` 只增不减 | 采纳 | 审核人核实 | 工作者工具面注册失败时抛错让创建失败（归为 `RALPH_ACTIVATION_FAILED`）；监听 `agent/disposed` 清理 |
| I7 | 验证计划缺口；V6（桩 LLM）现在可回答 | 采纳 | 已复核（`ctx.llm.registerAdapter(providers, adapter)`，`dsh-llm\src\index.ts:391`；`abstract stream()` `:292`） | 单元补 `lifecycle` / `report-tool` / `seam` / `index`；集成补每轮复检、禁扇出、冷恢复工作者、工作者工具集等于预期、报后继续改工作区 |
| I8 | 深度 0 ≠ 根会话：fork / rewind / side / 无人值守根会话也是深度 0 | 采纳（措辞） | 审核人核实 | 描述与拒绝文案改"top-level session (delegation depth 0)"；§5.7 列明已知缺口 |
| I9 | 计划模式的机制描述错了：它是提示段 `plan:policy`，没有 agent-local 工具限制 | 采纳 | 部分复核（`get()` 返回 `{ active, pending }`） | 理由改为"计划模式只是父的提示级承诺，工作者既不知情也无结构性约束" |
| I10 | D7 的审计理由过强：`delivery: 'caller'` 可用临时会话，删除会话会删掉工作者会话 | 采纳 | 已复核（`README.md:63`） | 如实写限制；不用 `deferContext()` 逐轮写父会话（旧版刻意不让中间报告进入父上下文） |
| I11 | `agent/created` 监听器返回真值会被 serial 当作 bail，静默吞掉后续监听器 | 采纳 | 两位审核人核实 | 监听器必须返回 `undefined`、不得抛错（工作者注册失败除外）、不用 `prepend`、不 await `whenIdle()`；注册用 `{ global: true }` |

## 3. 建议（摘要）

| # | 建议 | 裁决 |
|---|---|---|
| S1 | `maxConcurrentRuns: 2` 与"同工作区并发不支持"矛盾 | 采纳：同目录默认只允许一个运行 |
| S2 | 工作者继承父会话当前的执行主机与目录 | 采纳（写明） |
| S3 | `agentPresets.resolve` 对坏预设返回 `{ broken }` 不抛错 | 采纳（预检加判） |
| S4 | 取消语义引用实现，`types.ts:172-179` 的文档与实现相反 | 采纳 |
| S5 | 模板加"目标优先于交接" | 采纳 |
| S6 | 模板别让工作者"忽略"协作指令，改成"本轮没有可用的协作通道" | 采纳 |
| S7 | 旧版默认轮数 = 上限，新默认 16 是行为变化 | 采纳（§10 点明） |
| S8 | `ralph_report` 不应标 `isConcurrencySafe: true` | 采纳（随 Z2 终局守卫解决） |
| S9 | 压缩不会在轮次内发生；重放 / rewind 会起新会话 | 采纳 |
| S10 | `dsh-workspace-changes` 不记录子 agent 会话的改动 | 采纳（§5.10 写明） |
| S11 | 后台作业在 owner 销毁时 teardown；持久终端行为未核实 | 采纳（写入已核实 / 未核实清单） |

## 4. 静态追踪结论（rc.1 源码）

| 问题 | 结论 | 对方案的意义 |
|---|---|---|
| `agent/created` 里注册的 `ralph_report` 是否赶上工作者第一次请求 | 成立（创建在监听器落定后才 resolve，初始 prompt 之后才入队，第一次工具快照更晚） | V2 关闭；监听器必须返回 `undefined` |
| 工作者 `agent.ctx` 上的 `restrict` 覆盖谁 | 覆盖工作者自己继承到的工具；不覆盖本作用域自己的注册；不覆盖工作者的子 agent | 逐个后代施加的假设成立；P1 禁扇出后无后代 |
| `delegationDepthOf` | 根 agent 为 0；仍从包根入口导出；读不到时抛错 | 守卫的 `try/catch → 拒绝` 正确；拒绝的 `info` 会落进 `tool/result` |
| `startActivation({ childId, delivery: 'caller' })`、省略 `name` | 成立；本地子 agent 无论 delivery 都进父目录，名称取第一个空闲 `agent-N` 且永不复用；`result` 落定后 `dispose()` 返回同一事务 | V4、V5 关闭 |
| 发布后 `exec.signal` 中止是否取消 `continuable` 子 agent | 不取消 | abort → `dispose()` 桥接必需 |
| `AbortSignal.any` | 可用（Node 24.22.3） | V7 关闭 |
| `ralph_report` 的 `exec.agent` | 是工作者自己，`exec.agent.id === childId`；`exec.signal` 是工作者自己回合的信号 | 按 `exec.agent.id` 绑定轮次成立 |
| 权限相关签名与委派策略 | 与方案 §1.3 / §5.8 一致 | 判据成立；服务缺失时子 agent 不写任何覆盖，所以预检 fail-closed 必要 |
| `agentPresets.resolve` / `resolveMaxDepth` / `capacityOf` | 未知 id 抛 `agent-preset/not-found`；坏预设返回 `{ broken }`；不传 `maxDepth` 时管理器不做任何深度校验；`capacityOf` 对非 live caller 抛 `UNAUTHORIZED` | 预检 #5 加判 `broken`；每轮显式传 `maxDepth`；#7 必须 catch |
| 父 agent 被替换 | `startActivation` 抛 `UNAUTHORIZED`；父被 dispose 时 `exec.signal` 中止 | §5.6 成立 |

追踪新发现、方案没预料到的约束（择要）：原生根注册表的 `allow` 白名单会按名字过滤掉 `ralph_report`；`delivery: 'caller'` 让会话持久化变成可选；祖先被归档时后代 pre-step 直接拒绝（`stopReason: 'refusal'`）；守卫拒绝走 post-result（post-execute 仍执行），守卫抛错走 final-result（post-execute 不执行）。

## 5. 版本漂移核对的其余修正

- §7.2(a)2 的夹具：`ctx.tools.execute` 在 rc.1 是批量形状 `{ calls: [{ type: 'tool-call', id, name, arguments }], signal, agent }`。
- §7.2(b)：`listDescendants(parent.id, signal?)`。
- §1.3 守卫行措辞："抛错等价于拒绝"改为"抛错变成工具错误结果（同样不派发）"。
- §1.3"已有参照"行：SideChat 与 SessionGraph 现在都在运行中的配置树里；SessionGraph 清单已放宽为 `0.3.0-rc.2 || ^0.4.0-alpha.1`。
- §1.3"Team / 会话搜索"行：5 个会话搜索工具现在由 `dsh-tool-session-query` 注册。
- §1.3 `agent/created` 行：补 `payload.source` / `payload.signal?`、`Scoped<Agent>` 作用域过滤、"不得 await `agent.whenIdle()`"、`permission-presets` 用 `prepend: true` 钉权限。
- 升级指南 `v0.4.0-alpha.2`（14 条）与 `v0.4.0-alpha.3`（1 条）对方案均无未适配的影响；索引顶部没有 `v0.4.0-rc.1` 一节。
- 安装内没有 `.d.ts`，`skipLibCheck` 的依据需在 rc.1 的 npm 包上重新核实。

## 6. 决策复审

| # | 审核人判断 | 作者结论 |
|---|---|---|
| D1 交接 | 部分同意：报告工具正确；兜底既过宽又掩盖注册失败 | 报告工具补齐终局性与权威提交；兜底见 D9 |
| D2 宽权限 | 同意判据，反对只查一次 | 采纳：每轮复检；拆成两个放行开关 |
| D3 计划模式 | 同意决定，反对理由 | 采纳 |
| D4 轮数 16 / 64 | 同意 | 采纳；§10 点明相对旧版的行为变化 |
| D5 省略 `name` | 同意 | 采纳 |
| D6 不套用 Host 默认子路由 | 同意（上一轮作者不采纳是对的） | 维持；补"每轮继承委派时刻父会话的当前模型" |
| D7 P1 不写运行记录 | 同意不写文件，反对理由 | 维持不写；如实写审计限制 |

新增决策（用户 2026-12-29 确认，已写入 `DESIGN.md` v0.4）：

| # | 决策 | 结论 |
|---|---|---|
| D8 | 轮内扇出 | P1 禁止；`workerDeny` 默认加入 `subagent` 系列与子 agent 控制工具 |
| D9 | 报告兜底 | 删除；工具注册失败即本轮失败 |
| D10 | 每轮墙钟上限 | 提供 `roundTimeoutMs`，默认关闭 |
| D11 | 系统提示段 | 默认开（`tool:ralph`），可关 |
| D12 | 包名 | `@j3s5i3/dsh-ralph`（npm 上已有第三方 `dsh-ralph`） |

## 7. 未核实

- sidechat 插件的会话头是否带 `delegationDepth`；持久终端在 agent 销毁时是否关闭；`dsh-agent-team.defaultEnabled` 的持久化语义；GUI 是否允许对子 agent 会话做 fork / rewind。
- npm `0.4.0-rc.1` 包的 `.d.ts` 是否仍带 `.ts` 扩展名导入。
- `deferLoading` 在当前模型路线上是否被真正执行。
- `dsh-ralph`（第三方）是否收录于用户配置的市场目录。

## 8. 附：插件市场 ralph loop 补位排查

| 名称 | 来源 | 版本 / 时间 | 是什么 | 在 0.4.0-rc.1 上 |
|---|---|---|---|---|
| 官方目录（48 个 bundle） | `plugin_manager list_bundles` | 0.4.0-rc.1 | — | 没有 ralph loop |
| `dsh-ralph` | npm；dshpluginhub.ai；dpharness.com | 1.1.1 / 2026-10-09 | snarktank/ralph 风格的 PRD 循环（`prd.json` + `progress.txt` + git，解析 `<promise>COMPLETE</promise>`） | 调用 0.2.x 的 `ctx.subagents.start()`，rc.1 已无此方法；没有 `engines.dsh`，能加载、循环一跑就失败 |
| `zerosloney/dsh-ralph-loop` | dsh-plugin.market | 0.2.1 / 2026-09-07 扫描 | "RALPH" = Reflect-Assess-Learn-Plan-Handle 认知循环 | 不在 npm；扫描器为 0.1.2-rc.1 时代 |
| `dsh-enhancement-switches` | npm；awesome-dsh-plugin.com | 0.1.6 / 2026-11-12 收录 | 官方 Ralph Loop 的会话级开关 | 官方 ralph 已删；`engines.dsh >=0.2.2-rc.2` 能过门禁，但开关没有对象 |
| `@sakura12/oh-my-deepseekharness` | npm；awesome-dsh-plugin.com | 0.8.1 / 2026-09-22 收录 | 编排层，ralph 模式由原生 ralph 工具驱动 | `engines.dsh` 上限 `<0.3.0`，被版本门禁拒绝 |
| `@x1a0f3n9/dsh-tool-ralph` | npm | 0.2.1-rc.3 | 旧官方包的转发布 | 依赖已删除的 workflow 接缝 |
| `better-dsh`、`liaty8/dsh-muteki-preset` | npm；GitHub | — | 依赖旧 `@deepseek-ai/dsh-tool-ralph` | 依赖包已不存在 |

说明：沙箱内无法联网取完整市场目录；本机发现缓存（约 5000 npm + 5000 GitHub 条目）里没有任何 ralph 命名的条目，但缓存不是目录的完整镜像（已收录的 `dsh-enhancement-switches` 就不在其中），所以"是否出现在 Discover 页"未核实。
