# 大肥鱼 · 自我迭代（BigFatFish Self-Iterate）

本地化 orchestrator–worker：主脑（云端 DeepSeek 或当前会话模型）做规划/验收，执行组有两种形态：**主脑 → 本地千问（Qwen）**（默认），或 **主脑 → 同模型 fresh 子代理 / 自我迭代**（无需本地千问）。

## 工具

- **foreman_task_create** — 建任务卡（title, goal, inputs, deliverables, accept, budget, stop, worker）。返回 id 与整张卡。
- **foreman_task_list** — 看任务台账（可按状态过滤）。
- **foreman_task_get** — 读整张卡（含验收记录、回报文件提示）。
- **foreman_task_update** — 状态流转 + 验收门。accepted 必须带非空 evidence；rejected 必须带 evidence 或 note。非主控调用 reported/blocked 时，若插件已启用且设置允许，会自动唤醒主控验收。
- **foreman_spawn_worker** — 按当前模式新开一个干净 worker 会话（agents.create, standard preset）并 followup 任务卡；qwen 模式用 workerProvider/workerModel（默认 qwen4-local / kvmem-polystrata-qwen4），self 模式用主控当前 `agent.model.current()` 的 provider/model（回退 `agentDefaultModel.currentSelection()`）。自动 workspace.attachSession。插件处于「已停止」时拒绝派活。
- **foreman_attach_workspace** — 给已存在 session 补挂工作区。
- **foreman_archive_worker** — 归档用完的 worker 会话（workspaceRegistry.archiveSession，可 undo）。
- **foreman_mode** — 查看/切换执行组模式：`qwen` 或 `self`；写入 `<root>/settings.json`，只影响之后 spawn 的 worker。
- **foreman_cost** — ① 从 DSH `.dshw-usage.json` 汇总近 N 天按天×模型的云端 token 与记账成本、今日、余额；② 扫 `~/.dsh/sessions` 的 assistant usage（provider local/qwen4-local）按天汇总本地 Qwen 的新输入/缓存读/输出/合计 tokens；③ 粗估省下多少（本地 tokens × 同期云端 deepseek-flash 均价）。

## 设置页界面

- 位置：DSH **设置 → 大肥鱼 · 自我迭代**（slot `settings.section`，id `foreman`，order 35）。
- 顶部：插件运行状态、**停止插件 / 启用插件**、**自动续写 开/关**、刷新。
- 两张模式卡片：主脑 → 千问执行组；主脑 → 自我迭代（同模型子代理）。点击切换并持久化。
- 任务统计 + 任务看板（状态、标题、id、worker、更新时间、回报文件提示、验收 evidence/note 摘要），5 秒自动刷新。
- Host 路由（same-origin，受 DSH 认证保护）：
  - `GET /bigfatfish/api/state`
  - `POST /bigfatfish/api/settings`（enabled / autoContinue / maxContinuations / continuePrompt / mode）
  - `POST /bigfatfish/api/mode`
  - 兼容旧路径：`/foreman/api/*`

## 启用 / 停止与自动续写（v0.4.0）

- `<root>/settings.json` 字段：`mode`（qwen|self）、`enabled`（默认 true）、`autoContinue`（默认 true）、`maxContinuations`（默认 8，1–50）、`continuePrompt`。
- 停止（`enabled=false`）后：自动续写停、`reported/blocked` 自动唤醒停、`foreman_spawn_worker` 拒绝；界面仍可查看任务。
- 自动续写（监听 `agent/request-finish`）：仅当 enabled、mode=qwen、autoContinue、请求 provider 为 workerProvider 或名称含 qwen，且结束原因为 `max-tokens` 时，等 `agent.whenIdle()` 后 `agent.followup` 一条 `source.kind='bigfatfish-continue'` 的消息；连续次数受 maxContinuations 限制；正常结束清零；等待期间插入新的用户/上下文消息则取消。主脑会话与 self 子代理不触发。

## 数据

默认根目录 `~/HarnessWork/foreman`（本机安装覆盖为 `D:/HarnessWork/foreman`）；每个任务 `tasks/<id>.json`、`.md`、`.report.md`。全部本地文件，插件不发任何网络请求。

## 局限

- 「一任务一干净上下文」目前是流程约定（一任务一卡，只把卡发给执行组），不是硬隔离。
- worker 活跃时重载/重装本插件可能中止运行中的 worker 会话；请等其结束或回报后再操作。
- 本地 Qwen token 已计量（扫 session 日志，含缓存读）；省下金额是粗估（均价，不分输入/输出/缓存价差）。
