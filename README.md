# 包工头 · dsh-foreman

DeepSeek Harness 的本地化 **orchestrator–worker** 插件：云端大脑（我）当包工头，本地 Qwen4-35B 当执行组。

## 它做什么

| 工具 | 作用 |
|---|---|
| foreman_task_create | 建任务卡：目标 / 输入 / 交付物 / 验收线 / 预算 / 停手条件 → 返回可直接 send_agent_message 的整张卡 |
| foreman_task_list | 列任务卡（id / 状态 / 标题 / 更新时间） |
| foreman_task_get | 读一张卡的全文 + 回报文件是否存在 |
| foreman_task_update | 状态流转 + 验收：dispatched / reported / accepted / rejected / blocked；accepted 必须有 evidence；rejected 必须写清哪条没过 |
| foreman_cost | 从 DSH 的 .dshw-usage.json 读云端用量：按天×模型 token / 记账成本、合计、今日、余额 |

数据（本地，不联网）：D:/HarnessWork/foreman/tasks/<id>.json + .md + .report.md。
配置在 cordis.patch.yml 的 foreman 行：root / usageFile / timezone。

## 包工头工作流

1. foreman_task_create(...) → 得卡
2. send_agent_message(worker, 卡文) → 状态改 dispatched
3. 执行组在本地跑；回报写 <id>.report.md，回一句摘要
4. foreman_task_update(id, status='accepted'|'rejected', evidence=...) → 验收门
5. foreman_cost → 成本表

## 边界（如实说）

- 任务卡 + 验收 + 成本表是已实现的；*上下文隔离* 靠「一任务一卡 + 只把卡发给执行组」的约定，不是硬隔离。
- 本地 Qwen 的 token 没有记账，foreman_cost 只有云端 DSH 用量。
- 专有/私有：未开源（license: UNLICENSED）。