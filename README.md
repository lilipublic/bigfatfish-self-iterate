# 包工头 · dsh-foreman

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

数据（本地，不联网）：D:/HarnessWork/foreman/tasks/<id>.json + .md + .report.md。
配置在 cordis.patch.yml 的 foreman 行：root / usageFile / timezone。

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
