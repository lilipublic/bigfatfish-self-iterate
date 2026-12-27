# 包工头 · 任务卡与验收

本地化 orchestrator–worker：云端 DeepSeek 做规划/验收（包工头），本地 Qwen4-35B 做批量执行（执行组）。

## 工具

- **foreman_task_create** — 建任务卡（title, goal, inputs, deliverables, accept, budget, stop, worker）。返回 id 与整张卡，直接 send_agent_message 给执行组。
- **foreman_task_list** — 看任务台账（可按状态过滤）。
- **foreman_task_get** — 读整张卡（含验收记录、回报文件提示）。
- **foreman_task_update** — 状态流转 + 验收门。accepted 必须带非空 evidence；rejected 必须带 evidence 或 note。
- **foreman_spawn_worker** — 新开一个干净 Qwen4 worker 会话（agents.create, provider qwen4-local, standard preset）并 followup 任务卡；自动 workspace.attachSession。
- **foreman_attach_workspace** — 给已存在 session 补挂 HarnessWork 工作区。
- **foreman_cost** — ① 从 DSH .dshw-usage.json 汇总近 N 天按天×模型的云端 token 与记账成本、今日、余额；② 扫 ~/.dsh/sessions 的 assistant usage（provider local/qwen4-local）按天汇总本地 Qwen 的 新输入/缓存读/输出/合计 tokens；③ 粗估省下多少（本地 tokens × 同期云端 deepseek-flash 均价）。

## 数据

默认根目录 D:/HarnessWork/foreman；每个任务 tasks/<id>.json、.md、.report.md。全部本地文件，插件不发任何网络请求。

## 局限

- 「一任务一干净上下文」目前是流程约定（一任务一卡，只把卡发给执行组），不是硬隔离。
- 本地 Qwen token 已计量（扫 session 日志，含缓存读）；省下金额是粗估（均价，不分输入/输出/缓存价差）。