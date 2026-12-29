# 大肥鱼 · 自我迭代（BigFatFish Self-Iterate）

制作者：[冥河老师145](https://space.bilibili.com/498677379)（B站 · UID 498677379）

本地化 orchestrator–worker：主脑（云端 DeepSeek 或当前会话模型）定目标、做规划/验收；执行组有两种形态：**主脑 → 指定模型执行组**（默认，worker 模型可自选：千问 / GPT / DeepSeek 大肥鱼 等 DSH 已配置模型），或 **主脑 → 同模型 fresh 子代理 / 自我迭代**。

## 工具

- **foreman_task_create** — 建任务卡（title, goal, inputs, deliverables, accept, budget, stop, worker）。返回 id 与整张卡。
- **foreman_task_list** — 看任务台账（可按状态过滤）。
- **foreman_task_get** — 读整张卡（含验收记录、回报文件提示）。
- **foreman_task_update** — 状态流转 + 验收门。accepted 必须带非空 evidence；rejected 必须带 evidence 或 note。非主控调用 reported/blocked 时，若插件已启用且设置允许，会自动唤醒主控验收。
- **foreman_spawn_worker** — 按当前模式新开一个干净 worker 会话（agents.create, standard preset）并 followup 任务卡 + 总目标；qwen 模式用设置里选定的 workerProvider/workerModel（默认 qwen4-local / kvmem-polystrata-qwen4，设置页或 foreman_worker_set 可改），self 模式用主控当前 `agent.model.current()` 的 provider/model（回退 `agentDefaultModel.currentSelection()`）。自动 workspace.attachSession。插件处于「已停止」时拒绝派活。
- **foreman_goal_get / foreman_goal_set** — 读取 / 设置「自我迭代总目标」（text / deadline / accept；clear=true 清空），写入 `<root>/goal.json`；总目标会注入任务卡、worker prompt、自动唤醒。
- **foreman_plan_create** — 把总目标拆成结构化任务计划（DAG）：`items[]` 每项 title/description/accept/dependsOn/inputs/deliverables/budget/stop，id 缺省 P1..Pn；校验重复/缺依赖/环；写 `<root>/plan.json`；enforce（默认 true）+ autoAdvance（默认 true）；已有计划需 replace:true。worker 不能调用。
- **foreman_plan_get** — 查看计划进度 done/total、各任务项状态/依赖/绑定任务卡/ready/evidence/note/下一可执行项。
- **foreman_plan_next** — 为第一个 ready 项生成任务卡并绑定（in_progress）；已有进行中/待派发计划任务卡则返回它，不重复建卡。worker 不能调用。
- **foreman_plan_update** — 主脑手动修正计划项：status（pending/in_progress/blocked/done；done 需 evidence；pending 清 taskId）、note、evidence、title。worker 不能调用。
- **foreman_task_review** — 主脑对一个带写入隔离（isolate worktree/branch）的任务做独立只读评审：插件读取该任务分支相对 base 的已提交 diff，调用评审模型（全新独立上下文、无任何工具、不能改文件，默认用 spawn 时捕获的主脑模型；可用 provider/model 覆盖）输出 verdict `clean|issues` + findings，并绑定当前 HEAD commit。worker 不能调用。
- **foreman_worker_set** — 列出或选择执行组模型：传 provider + model（必须是 DSH 已注册的模型）写入 settings.json 的 workerProvider/workerModel 并切到 qwen 模式；list=true 只列可用模型。外部 API Key 由 DSH 的模型配置负责，本插件不保存密钥。
- **foreman_list_peers** — 内置跨会话通信：列出产线任务里的主脑 / worker session id 与在线状态（最近 20 条）。
- **foreman_send_message** — 内置跨会话通信：`to` + `content`，给主脑或 worker 投递一条 followup 消息（离线自动 resume）。权限：worker 只能发给自己的主脑，主脑只能发给自己任务卡上的 worker。无需第三方 `dsh-agent-message`。
- **foreman_attach_workspace** — 给已存在 session 补挂工作区。
- **foreman_archive_worker** — 归档用完的 worker 会话（workspaceRegistry.archiveSession，可 undo）。
- **foreman_mode** — 查看/切换执行组模式：`qwen` 或 `self`；写入 `<root>/settings.json`，只影响之后 spawn 的 worker。
- **foreman_cost** — ① 从 DSH `.dshw-usage.json` 汇总近 N 天按天×模型的云端 token 与记账成本、今日、余额；② 扫 `~/.dsh/sessions` 的 assistant usage（provider local/qwen4-local）按天汇总本地 Qwen 的新输入/缓存读/输出/合计 tokens；③ 粗估省下多少（本地 tokens × 同期云端 deepseek-flash 均价）。

## 设置页界面

- 位置：DSH **设置 → 大肥鱼 · 自我迭代**（slot `settings.section`，id `foreman`，order 35）。
- 顶部：插件运行状态、**停止插件 / 启用插件**、**自动续写 开/关**、刷新。
- **🎯 自我迭代总目标**卡片：目标正文 textarea + 期限 + 达成标准；保存 / 清空。
- **🧭 自我迭代计划（任务拆分）**面板（v0.8.0）：显示 plan id/title、进度 done/total、enforce/autoAdvance、每个任务项（状态符号 ✓/▶/⛔/○ ready、标题、绑定的任务卡 taskId、dependsOn、note）；尚未创建时提示用 foreman_plan_create 建任务拆分 DAG。数据由 `/bigfatfish/api/state` 的 `plan` 字段提供。
- **写入隔离 / 评审 / 合并（v0.9.0，v0.9.1 修 cwd，对标 Kimi Code Tower）**：plan_create 支持 `repo/isolate/requiresReview`；isolate=true 时每个任务 spawn 前创建独立 git branch `foreman/<taskId>` + worktree `<root>/worktrees/<taskId>`，提示/卡片里的 repo 路径自动替换，并写 `tasks/<id>.worker.md`；**worker 会话 cwd 保持 `D:\HarnessWork`**（Windows 沙箱对新建子目录做 workspace grant 会 Win32 5 拒绝），提示要求用绝对路径/`Set-Location`/`git -C <worktree>` 在 worktree 内改动并 commit；worker 必须 git commit 才能被评审。worker reported 时自动调用独立只读评审（无工具、独立上下文，只看任务卡+git diff≤120KB），也可手动 foreman_task_review。accepted 门禁：requiresReview 任务必须 review.verdict=clean 且 review.commit==当前 HEAD；新 commit 会使旧评审过期；issues 不允许 accepted。accepted 且 autoMerge 时自动 `git merge --no-ff` 回 base 分支（要求主仓在 base 且干净；冲突 abort 并拒绝验收）；merge commit 记入 `isolation.mergeCommit`。计划面板/任务列表显示隔离分支、合并状态、评审 verdict/findings。
- **🧩 执行组模型（worker）**下拉：列出 DSH 所有已注册 provider / model（`ctx.get('llm').listProviders()` / `listModels()`），选择即保存并切到 qwen 模式；可刷新模型列表。外部 API Key / Base URL 在 DSH 自己的模型 / 供应商设置里配置，插件不保存密钥。
- 两张模式卡片：主脑 → 指定模型执行组；主脑 → 自我迭代（同模型子代理）。点击切换并持久化。
- 任务统计 + 任务看板（状态、标题、id、worker、更新时间、回报文件提示、验收 evidence/note 摘要），5 秒自动刷新。
- **📜 产品迭代列表**（v0.7.0）：默认只显示最新 5 条，可点「查看完整名单」展开全部版本；数据来自 `changelog.json`（`state.changelog`），每条含版本/日期/标题/迭代点/commit。
- 页脚制作者：冥河老师145（B站，链接 space.bilibili.com/498677379）；显示当前版本号与「跨会话通信已内置」。
- Host 路由（same-origin，受 DSH 认证保护）：
  - `GET /bigfatfish/api/state`（含 mode/enabled/workerProvider/workerModel/goal/tasks）
  - `GET /bigfatfish/api/models`（`?refresh=1` 强制刷新）
  - `GET /bigfatfish/api/goal` / `POST /bigfatfish/api/goal`
  - `POST /bigfatfish/api/settings`（enabled / autoContinue / maxContinuations / continuePrompt / mode）
  - `POST /bigfatfish/api/mode`
  - 兼容旧路径：`/foreman/api/*`

## 启用 / 停止与自动续写（v0.4.0）

- `<root>/settings.json` 字段：`mode`（qwen|self）、`enabled`（默认 true）、`autoContinue`（默认 true）、`maxContinuations`（默认 8，1–50）、`continuePrompt`。
- 停止（`enabled=false`）后：自动续写停、`reported/blocked` 自动唤醒停、`foreman_spawn_worker` 拒绝；界面仍可查看任务。
- 自动续写（监听 `agent/request-finish`）：仅当 enabled、mode=qwen、autoContinue、该会话是本插件按 worker 模式 spawn 的 worker（spawnedModes 记录）且结束原因为 `max-tokens` 时，等 `agent.whenIdle()` 后 `agent.followup` 一条 `source.kind='bigfatfish-continue'` 的消息；连续次数受 maxContinuations 限制；正常结束清零；等待期间插入新的用户/上下文消息则取消。主脑会话与 self 子代理不触发。因此选定的 GPT / DeepSeek / 千问 worker 都支持自动续写。

## 数据

默认根目录 `~/HarnessWork/foreman`（本机安装覆盖为 `D:/HarnessWork/foreman`）；每个任务 `tasks/<id>.json`、`.md`、`.report.md`，总目标 `goal.json`，任务拆分计划 `plan.json`，运行期设置 `settings.json`。全部本地文件；插件自身不发网络请求（模型调用由 DSH 的 provider 完成）。

## 局限

- 「一任务一干净上下文」目前是流程约定（一任务一卡，只把卡发给执行组），不是硬隔离。
- worker 活跃时重载/重装本插件可能中止运行中的 worker 会话；请等其结束或回报后再操作。
- 本地 Qwen token 已计量（扫 session 日志，含缓存读）；省下金额是粗估（均价，不分输入/输出/缓存价差）。
- 总目标只负责「定下来 + 注入 + 提醒」；自动推进由 v0.8.0 的 plan.json 任务拆分 DAG 驱动：accepted 自动标 done 并生成下一张 ready 卡；rejected 重置、blocked 标记、全部 done 自动完成计划。计划内容与验收 evidence 仍由主脑给出，插件执行结构门禁与状态机（不是无中生有地自己决定目标/验收）。worker 不能建卡/拆计划/验收/退回；只有主脑能 accepted/rejected；默认同一时间只允许一个活跃 worker（config.singleWorker，force 可并行）。
- **worktree 只隔离写入，不是安全沙箱**（Kimi Code 文档同款边界）：worker 仍能读仓库/其他可读文件并以你的权限运行工具；评审模型只拿任务卡 + git diff（>120KB 截断），不读整个仓库；自动合并只检查主仓在 base 分支且工作区干净，不自动 rebase；失败会 merge --abort 并拒绝验收。任务分支与 worktree 默认保留，需手动 `git worktree remove` / `git branch -D` 清理。
- 外部 API 模型必须先由 DSH 配置 provider / API Key；模型目录枚举失败的 provider 会在下拉旁提示，且不能用它当 worker。
- 内置跨会话通信只覆盖「大肥鱼产线的主脑 ↔ 其 worker」；不是 `dsh-agent-message` 的全功能替代（不含任意会话发现、steer/inject、投递回执、原生消息卡片）；需要这些时仍可另装 `dsh-agent-message`，两者可共存。

## 产品迭代列表 / 每次新项目都要有（工作区约定）

- 每个新项目 / 新版本都要维护产品迭代列表：机读 `changelog.json` + 人读 `CHANGELOG.md`，且在产品 UI 里展示（默认最新 5 条，可展开完整名单）。
- 制作者署名统一写 B站名：**冥河老师145**（UID 498677379）。
