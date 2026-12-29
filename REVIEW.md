# 审核记录：dsh-ralph 设计方案

- 被审对象：`DESIGN.md` v0.1（2026-12-24 18:24）
- 审核人：两位未参与设计的独立 agent，只读
  - `factcheck`：逐条核对事实、引用与接口用法（对照运行中的 0.4.0 安装、`cordis_inspect`、旧版 0.3.0-rc.2 源码）
  - `designcritic`：审语义、安全、边界、范围、验证计划与七项决策
- 裁决人：方案作者（lead）。每条给出"采纳 / 部分采纳 / 不采纳 / 已过时"与对应改动；承重事实由作者读原文复核。
- 结果：`DESIGN.md` v0.2

---

## 一、factcheck（事实与接口）

结论：核心机制在 0.4.0 上成立，没有"用了不存在的东西"；4 条重要问题、13 条轻微问题。

### 重要

| # | 问题 | 裁决 | v0.2 的改动 |
|---|---|---|---|
| A1 | SessionGraph 的 `engines.dsh` 引用错误；"精确版本会被拒绝"不成立 | 采纳（已复核：清单现为 `0.3.0-rc.2 \|\| 0.4.0-alpha.1`，版本 0.3.0-alpha.1） | §1.3 改为现状 + 插件管理器日志记录的历史；§6.2 改为"精确版本能通过但会锁死后续版本" |
| A2 | `finally` 里 `await dispose()` 可能把已成功的轮次变成错误 | 采纳 | §5.3、§5.6：`dispose()` 用 catch 包裹，只 `ctx.logger.warn`，不替换已得结果 |
| A3 | `workerDeny` 默认 `['ralph']` 不跟随 `toolName` | 采纳 | §5.7 默认值以 `toolName` 为首项；提示模板用 `<reportToolName>` |
| A4 | 守卫伪码无条件解引用 `execution.agent`，且未规定"不得抛错" | 采纳 | §5.7：无 agent → 拒绝；`delegationDepthOf` 抛错 → 拒绝；返回带 `info` 的 `ToolGuardDenial` |

### 轻微

| # | 问题 | 裁决 | v0.2 的改动 |
|---|---|---|---|
| B1 | `startActivation` 签名出处不全，漏 `cwd?` | 采纳 | §1.3 补 `types.ts:150-195` 与 `cwd?` |
| B2 | `restrict` 抛错的出处不是 `practices.md:19` | 采纳 | §1.3 改为 `dsh-tools\src\index.ts:262-321` |
| B3 | 参数 DSL 没有 `minimum` / `maximum` | 采纳 | §5.1 注明上限由 `execute` 校验并抛 `ToolArgsError` |
| B4 | 代理对截断契约来自 0.2.2-rc.1 的补丁文档，0.3.0-rc.2 源码没有 | 采纳 | §5.4 注明由本方案自行实现 |
| B5 | 旧版措辞是 `N rounds limit` | 采纳 | §5.10 改回旧版措辞 |
| B6 | 声称 worker `agent.ctx` 上的 `restrict` 覆盖 worker 后代 | **不采纳** | 见下方"分歧" |
| B7 | 祖先链 + 保守拒绝会误伤冷恢复的无关子 agent | 已过时 | 守卫改为深度 0 不变式，不再走祖先链 |
| B8 | 预检漏 `continuable` 与 capability | 采纳 | §1.3 补启动前置条件；§5.8 第 4 条 |
| B9 | `ctx.fs.resolve` 的相对路径不按会话工作目录解析 | 已过时 | P1 不再读写文件 |
| B10 | `ctx.fs` 没有 mkdir；写入意图的形状 | 已过时 | 同上；细节记入 P2 运行记录的备注 |
| B11 | devDependencies 漏 `ctx.get()` 的类型增强包 | 采纳 | §6.2 补 `dsh-permission-presets`、`dsh-plan-mode`、`dsh-sandbox-policy`、`dsh-agent-preset-registry` |
| B12 | `ctx.jobs.start` 需要 `JobKindMap` 合并与 `attachController` | 采纳 | §8 P2.3 备注 |
| B13 | "SideChat 实际挂载"只核实到配置行与源码用法 | 采纳 | §1.3 措辞改为"配置行在配置树里，激活状态未核实" |

---

## 二、designcritic（语义、安全、边界、范围、验证）

结论：方向对、骨架可用，但不能直接开工——四个阻断项里三个是安全判据或交接模型问题。

### 阻断

| # | 问题 | 裁决 | v0.2 的改动 |
|---|---|---|---|
| B1 | 宽权限判据按预设名判断，漏掉 Auto（固定为全访问沙箱 + 审阅模型）、自定义预设、显式沙箱覆盖 | 采纳（已复核 `dsh-permission-presets\README.md:32,60,85`、`dsh-experimental-auto-review\README.md:12,66`、`dsh-sandbox-policy\src\index.ts:232`） | §3.4、§5.8 第 9 条：按继承沙箱模式 + 预设身份判断 |
| B2 | 报告"谁写的、何时写的"没有绑定：路径可预测 + 目录可写 → 工作者可预写后续轮次报告 | 采纳（结构上解决） | 改用报告工具后，只有本轮工作者能提交（按 `exec.agent.id` 绑定），没有可预写的文件 |
| B3 | 把最不可靠的一环（工作者自愿写文件）当主路径，把能在工作者上下文内校验并重试的报告工具推到 P2 | 采纳 | §3.2：报告工具进 P1；不写任何文件；审计靠会话日志 |
| B4 | "状态目录可写"预检证明的是插件能写；安全服务缺失时"跳过检查"是 fail-open | 采纳 | §5.8 第 3 条：三个安全服务缺失即 `ToolContextUnavailableError`；探测项随文件一起去掉 |

### 重要

| # | 问题 | 裁决 | v0.2 的改动 |
|---|---|---|---|
| I1 | 祖先链守卫既漏判（已结束的工作者被续聊）也误伤（冷恢复的无关子 agent），且 `parentSession` ≠ 子 agent | 采纳（已复核 `depth.ts:29-37`） | §3.3、§5.7：只允许委派深度 0 的 agent 调用 |
| I2 | 取消 / 卸载 / 中断 / 归档语义有缺口 | 采纳 | §5.3、§5.6：组合信号、`RALPH_UNLOADED`、dispose 失败不替换结果、归档与父 agent 被替换的预期 |
| I3 | 读报告的失败模式（读错误、符号链接、TOCTOU、读阻塞）没有定义 | 已过时 | 不再读文件 |
| I4 | "文件存在就只认文件、无效即失败"过严；兜底"取最后一个块"有歧义 | 采纳 | §5.4 全函数表：暂存优先；否则要求最终消息里恰有一个合法块 |
| I5 | 工作者工具面无约束：换目录 / 换主机、人机交互工具卡死、跨会话副作用 | 部分采纳 | §5.7 默认 `workerDeny` 覆盖三类；"每轮结束核对工作者工作目录"未进 P1（结果落定时工作者已 teardown），留 P2 |
| I6 | 提示注入的缓解被高估 | 采纳 | §5.5 数据槽 JSON 编码；§5.12 如实写信任模型 |
| I7 | `run.json` 语义不足（终态、原子性、篡改、清理、仓库污染） | 已过时 | P1 不写运行记录；P2 用 storage |
| I8 | 集成测试依赖真实模型配合；实机门禁没有通过标准 | 采纳 | §7.2 拆成确定性不变量与有通过标准的真实模型冒烟；§7.3 重写验收标准 |
| I9 | 使用策略丢了 "direct human" 限定；"use the goal tools" 假定部署里有 goal 工具 | 采纳 | §5.1 描述改写 |
| I10 | 预检漏计划模式 `pending`、provider 能力、预设可用性、容量竞态 | 采纳 | §5.8 |
| I11 | `Run record` 追加在末尾会被截掉；错误文本未声明有界；输出 schema 未给 | 采纳 | 去掉 runDir；§5.10 错误文本有界；§5.1 给出精确 schema |

### 建议

| # | 建议 | 裁决 | v0.2 的改动 |
|---|---|---|---|
| S1 | 默认与上限拆成两个配置 | 采纳 | `defaultRounds: 16`、`maxRounds: 64` |
| S2 | 目标加长度上限 | 采纳 | `maxObjectiveChars: 8192` |
| S3 | `stateDir` 校验 | 已过时 | 不再有状态目录 |
| S4 | 名称永久占用、目录条目增长；label 带运行短码 | 采纳 | §5.6、§9.3 |
| S5 | P2 排序：wall-clock 预算优先；未核实 API 标注 | 采纳 | §8 |
| S6 | 加聚合上限 | 采纳 | `maxConcurrentRuns: 2` |
| S7 | 同工作区并发要么加锁要么明示不支持 | 采纳（明示） | §5.8、§9.3 |
| S8 | 重放 / 分叉会起新运行 | 采纳（明示） | §9.3 |
| S9 | 子会话持久化取决于部署 | 采纳 | §5.10 |
| S10 | 日志通道与级别；卡片标题 i18n | 采纳 | §5.10 |
| S11 | alpha 期间可收紧版本范围 | 采纳（备注） | §6.2 |
| S12 | 说明 `deferContext()` / `concludeTurn()` 故意不用 | 采纳 | §5.1 |
| S13 | 报告路径用绝对路径 | 已过时 | 不再写文件 |

### 审核人提出、方案原先没回答的问题

| 问题 | v0.2 的回答 |
|---|---|
| `ralph` 是否允许子 agent 调用 | 不允许；只允许委派深度 0（§5.7） |
| 聚合预算 | `maxConcurrentRuns`（§5.9） |
| 与 goal、归档、关闭的交互 | §5.6、§9.3 |
| 状态目录保留与敏感内容 | P1 无文件 |
| 用户中止后留下什么 | 工作区可能半改；工作者子会话仍在目录里；无运行记录（§5.10、§9.3） |
| DSH 重启后的孤儿 | 不自动恢复（§9.3） |
| 模型可见文本的语言 | 英文（§5.10） |
| alpha 期间的版本策略 | `^0.4.0-alpha.1`，正式版前可收紧（§6.2） |
| 日志通道 | `ctx.logger`（§5.10） |

### 七项决策

| # | 审核人判断 | 作者结论 |
|---|---|---|
| D1 交接 | 部分同意：载体对，优先级规则反对；建议拆成生产者 / 载体 | 采纳拆分；生产者定为报告工具，载体为内存 + 会话日志 |
| D2 宽权限 | 反对现行判据，同意默认拒绝 | 采纳，判据换成继承沙箱模式 + 预设身份 |
| D3 计划模式 | 同意，补 `pending` | 采纳 |
| D4 轮数默认 16 | 同意，建议默认 / 上限分离 | 采纳（16 / 64） |
| D5 工作者命名 | 同意省略 `name` | 采纳 |
| D6 套用 Host 默认子路由 | 同意但要限定优先级 | **不采纳**：官方 `subagent` 工具只在开启模型选择时套用（`dsh-tool-subagent\src\index.ts:198-203`），ralph 不暴露模型选择；默认继承父会话模型，`agentOptions` 覆盖 |
| D7 P1 含 `run.json` | 同意保留，但要先补语义 | 不采纳（P1 不写运行记录）；语义问题随文件一起消失，P2 用 storage |

---

## 三、分歧与作者的自查更正

**分歧：`restrict` 是否覆盖工作者的后代。** factcheck 认为覆盖（作用域链上限制取交），designcritic 认为不覆盖（子 agent 不导入父 agent 的 agent-local 限制）。作者按源码判为**不覆盖**：

- `AP\dsh-subagent-spawn-in-process\README.md:84`："The parent's agent-local tool restrictions are not imported."
- `AP\dsh-subagent\src\child-agent.ts:160-176`：子 agent 的组合来自 `composeFrom(childCtx, parent.ctx)`（预设层），不是父 agent 的 ctx 层。
- `AP\dsh-exec-host-policy\README.md:75`：同一机制的实现是"在每个 Agent 上各持一个 `restrict`"。

因此 v0.2 在每个工作者后代创建时单独施加限制；V3 留作实测。

**作者自查更正（审核之外发现）：**

- D6：读 `dsh-tool-subagent\src\model-selection.ts` 后确认官方工具只在 `modelSelection: true` 时套用默认子路由，撤回 v0.1 的建议。
- V5（signal 是否取消已发布的运行）：`continuable` 后端不调用 `start()`，`SubagentActivationSpec.signal` 只管发布前；abort → `dispose()` 桥接是必需的。已从"未决"改为"已答"。

---

## 四、审核人未核实、仍留给开发期的项

- 链接工程下 peer 拦截的实机效果（V1）。
- `dispose()` 的幂等性（源码显示共享 memoized 事务；V5 实测）。
- 桩 LLM 路由在隔离 profile 里的可行性（V6）。
- SideChat 的激活状态、SessionGraph 未进配置树的原因（与本方案无关）。
