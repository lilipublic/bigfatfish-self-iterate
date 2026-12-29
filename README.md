# 大肥鱼 · 自我迭代（BigFatFish Self-Iterate）

DeepSeek Harness 的本地化 **orchestrator–worker** 插件：云端大脑（我）当包工头，本地 Qwen4-35B 当执行组。

## 它做什么

| 工具 | 作用 |
|---|---|
| foreman_task_create | 建任务卡：目标 / 输入 / 交付物 / 验收线 / 预算 / 停手条件 → 返回可直接 send_agent_message 的整张卡 |
| foreman_task_list | 列任务卡（id / 状态 / 标题 / 更新时间） |
| foreman_task_get | 读一张卡的全文 + 回报文件是否存在 |
| foreman_task_update | 状态流转 + 验收：dispatched / reported / accepted / rejected / blocked；accepted 必须有 evidence；rejected 必须写清哪条没过 |
| foreman_spawn_worker | **开一个全新 Qwen4 worker 会话**（fresh context，qwen4-local → 8083），把任务卡 followup 进去，并自动 attach 到 DSH 的 HarnessWork 工作区（`workspace.attachSession`）| 
| foreman_attach_workspace | 把已有 session 挂到 HarnessWork 工作区（让 DSH 会话列表能看到它）| 
| foreman_cost | 云端：.dshw-usage.json 按天×模型 token/记账成本；本地：扫 ~/.dsh/sessions 的 assistant usage（provider local/qwen4-local）按天汇总 新输入/缓存读/输出/合计；粗估省下多少（本地 tokens × 同期云端 deepseek-flash 均价） |
| foreman_mode | 查看/切换执行组模式：`qwen` = 主脑指挥本地千问（默认）；`self` = 主脑用当前会话同一 provider/model 派生 fresh 子代理（自我迭代，没有千问也能用） |

数据（本地，不联网）：D:/HarnessWork/foreman/tasks/<id>.json + .md + .report.md。
配置在 cordis.patch.yml 的 foreman 行：root / usageFile / timezone。

## 两种执行组模式（v0.3.0）

- **`qwen`（主脑 → 千问）**：`foreman_spawn_worker` 用 `workerProvider` / `workerModel` 开 fresh worker，默认 `qwen4-local` / `kvmem-polystrata-qwen4`（8083，本机 Qwen4）。主脑（DeepSeek 或任意云端大脑）负责建卡、派活、验收；千问只干活。
- **`self`（主脑 → 自我迭代）**：不需要本地千问。`foreman_spawn_worker` 读取**主控当前会话的 `agent.model.current()`**（缺失时回退 `agentDefaultModel.currentSelection()`），用**同一个 provider / model** 开 fresh 子代理当 worker；主脑指挥“另一个自己/子代理”干活。适合只有云端模型、没有 8083 的机器。
- 模式持久化在 `<root>/settings.json`（`{"mode":"qwen"|"self"}`，默认由 `config.defaultMode` 决定，默认 `qwen`）。切换只影响**之后** spawn 的 worker，不改变已经在跑的 worker。子代理同样受 `maxContinuations`/自动续写（另装 `dsh-auto-continue`）等现有机制保护。

## 启用/停止 + 自动续写（v0.4.0）

- **一键启用/停止插件**：设置页顶部「⏸ 停止插件 / ▶ 启用插件」写入 `<root>/settings.json` 的 `enabled`。停止后：自动续写停止、`reported/blocked` 自动唤醒停止、`foreman_spawn_worker` 拒绝派活；任务看板仍可查看，可随时重新启用。
- **内建自动续写**（不再需要另装 `dsh-auto-continue`）：只有在 `enabled=true`、`mode=qwen`、`autoContinue=true` 且这次请求的 provider 是 `workerProvider`（或含 `qwen`，即千问 worker）时，若 `agent/request-finish` 的 reason 为 `max-tokens`，插件等 agent idle 后自动 `followup` 一条续写消息（`source.kind='bigfatfish-continue'`）：从断点继续写、不重复已输出内容、写文件/代码时继续工具调用直到任务完成。
- 连续续写上限 `maxContinuations`（默认 8，可在 settings/配置改）；正常 `stop`/`tool-calls` 后计数清零；等待期间有新的用户/上下文消息插入或取消则不再补发。
- 只对千问 worker 生效：主脑自己的云端会话、self 模式的同模型子代理不会自动续写（避免多花钱/递归）。

## 界面（v0.3.0）

安装后在 DSH **设置 → 包工头**（Settings 的 section，slot `settings.section`）显示“包工头 · 自动优化”面板：

- 两张模式卡片（主脑 → 千问执行组 / 主脑 → 自我迭代），点击即切换并持久化；
- 任务统计（待派发 / 执行中 / 待验收 / 已通过 / 已退回 / 阻塞）；
- 任务看板：状态、标题、任务 id、worker、更新时间、是否有回报文件、验收 evidence/note 摘要，每 5 秒刷新。

面板数据来自 Host 端 same-origin JSON 路由（`ctx.on('webserver/request')`，受 DSH 现有认证保护）：

- `GET /foreman/api/state` → `{ ok, mode, counts, total, tasks, workerProvider, workerModel, root, generatedAt }`
- `POST /foreman/api/mode` body `{"mode":"qwen"|"self"}` → 保存并返回最新 state

注意：本插件是 Host-only + 一个 Client Settings 面板；没有 iframe、没有第二个页面。任务卡仍由主控 Agent 通过 `foreman_*` 工具创建/验收。

## 包工头工作流

1. foreman_task_create(...) → 得卡
2. send_agent_message(worker, 卡文) → 状态改 dispatched
3. 执行组在本地跑；回报写 <id>.report.md，回一句摘要
4. foreman_task_update(id, status='accepted'|'rejected', evidence=...) → 验收门
5. foreman_cost → 成本表

## 注意事项
- **不要在 worker 跑时热重载本插件**：set_plugin 会 dispose 旧 plugin 实例 → 它 spawn 出来的 worker 会被 aborted（2026-12-28 00:45 踩过：cc2e9e41 被 disposed）。
- fresh worker 的 prompt 是「系统prompt + 任务卡」，实测 ~32k tokens（tools 定义为主）。

## 边界（如实说）

- 任务卡 + 验收 + 成本表是已实现的；*上下文隔离* 靠「一任务一卡 + 只把卡发给执行组」的约定，不是硬隔离。
- 本地 Qwen token 已计量（扫 session 日志，含缓存读）；省下金额是粗估（按同期 deepseek-flash 均价，不分输入/输出/缓存价差）。
- 专有/私有：未开源（license: UNLICENSED）。
- v0.1.3：foreman_spawn_worker 现在会在给 worker 的 prompt 里写上主控 session id，并要求完成后用 send_agent_message 回摘要（修 v0.1.2 之前 worker 干完但主控收不到通知的缺陷）；meta.parentSession 也记主控。

- v0.1.4：DSH 重启后 workspace 记录不再有 path 字段 → pickWorkspace 依次按 path / title(HarnessWork) / lead session 所在 workspace 匹配，修复 attach 找不到工作区。

- v0.1.5：防 worker 递归 spawn（worker 调用 foreman_spawn_worker 一律拒绝 + 任务记录 leadSessionId + dispatched 后不允许重复 spawn，需 force）；回传改为 foreman_task_update status=reported，send_agent_message 只作可选（DSH 重启后新会话的工具集里没有它）。

- v0.1.6：spawned worker 改用 ctx.root.agents.create（ownerCtx=root，不再属于插件 fiber）→ 插件热重载不再 dispose 正在跑的 worker。

- v0.1.8：加 foreman_archive_worker（workspaceRegistry.archiveSession / undo）——用完的 worker 会话要归档，不归档用户自己在用的会话。

- v0.2.0 (foreman_loop step1): foreman_task_update(status=reported|blocked) 时，若调用者不是 lead，插件会 agent.followup(lead) 自动唤醒主控「来验收」——不再靠 schedule 定时提醒。
