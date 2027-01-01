# 大肥鱼 · 自我迭代（BigFatFish Self-Iterate）

[GitHub 仓库](https://github.com/lilipublic/bigfatfish-self-iterate) · [MIT License](LICENSE)

制作者：[**冥河老师145**](https://space.bilibili.com/498677379)（B站 · UID 498677379）

大肥鱼引擎的周边产品：面向 DeepSeek Harness (DSH) 的**自迭代编排插件**。主脑（云端大肥鱼 / 当前会话模型）负责建任务卡、派活、验收；执行组可以是本地千问（Qwen），也可以是同一个大肥鱼模型派生出的 fresh 子代理（自我迭代，无需本地千问）。

## 功能

- **🛑 v0.9.10 防停工自愈**：轻量主脑曾把 settings.json 的 autoLoop 改 false 导致自动续轮静默停摆（12-31 19:26 起）。现在提醒文本删掉“停止插件”并加【硬规则·不许停工】；无用户关闭标记（autoLoopUserOff）而被改成 false 时 loopTick 自动恢复并记 autoLoopRestoredAt；面板文案更新。
- **🛠 v0.9.9 可靠性**
  - 自动归档只在 `accepted` 时触发（`rejected` 不归档，主脑可能让原 worker 返工）。
  - 任务 `reported`/`blocked` 唤醒主脑时，主脑不在内存会自动 resume（不再静默丢唤醒、等 2 分钟兜底）。

- **🗂 自动归档（v0.9.8）**
  - 任务被 `accepted` / `rejected` 后，插件自动把该卡的 worker 会话归档（`workspaceRegistry.archiveSession`，只归档插件 spawn 的 `task.worker`，不碰主脑/用户会话）；worker 还在收尾时自动 cancel 后重试一次。
  - 设置页「自动归档：开/关」；`settings.json` 的 `autoArchiveWorker` 可关。

- **🛡 轻量主脑保护（v0.9.7）**
  - 同一总目标复用存活的轻量主脑会话，不再每次提醒都新建；轻量主脑失败（如余额耗尽 error/aborted）后按 `autoLoopLeadBackoffMs`（默认 15 分钟）退避；每个总目标最多创建 `autoLoopMaxLeadSessions`（默认 2）个轻量主脑，达到上限即停并记日志。把「自动续轮」关→开一次可重置计数（恢复余额后）。

- **🪶 轻量主脑 + 评审走网关（v0.9.6，省 token）**
  - 自动续轮触发时不再唤醒旧长会话，而是用同一大肥鱼模型新建一个**短上下文主脑会话**（Ralph 式：状态放文件、每轮 fresh），只喂总目标 + 当前计划/任务摘要 + 本轮指令；旧会话不再被反复重放。
  - `loopLeadMode`: `lightweight`（默认）/ `session`（旧行为）；创建失败自动回退旧行为。
  - 评审默认走免费网关 worker 模型（`reviewViaWorker` 默认 true；可用 `reviewProvider`/`reviewModel` 覆盖，设 false 回主脑模型）。

- **🪙 省 token 守卫（v0.9.5）**
  - 自动续轮提醒进发件箱时带**新鲜度校验**：目标空闲后、真正送达前重新判断状态，已推进（如任务已被验收）就丢弃 —— 不会为过期状态多烧一个整上下文回合。
  - `autoLoopCooldownMs`（默认 60000ms）限制两次自动续轮提醒最小间隔；`autoLoopMaxContinues` 默认 50/总目标。
  - fresh reported（<2 分钟）不再由 loop 重复提醒（`foreman_task_update` 的自动唤醒已通知主脑）；超过 2 分钟仍未验收才补发 review 提醒。

- **🔄 自动续轮看门狗（v0.9.4）**
  - 只在流水线真的停住时自动唤醒主脑继续下一轮：**计划全部完成但总目标没完成**、**任务卡 created 还没派活**、**任务 reported 还没验收**、**ready 计划项还没有任务卡**。
  - 护栏：同一状态只提醒 1 次；默认每 15s 检查、20s 宽限；每个总目标最多 200 次；总目标期限已过不提醒；goal 更新后重置；状态写 `<root>/loop-state.json`。
  - 设置页「自动续轮：开/关」；`settings.json` 可调 `autoLoop` / `autoLoopIntervalMs` / `autoLoopGraceMs` / `autoLoopMaxContinues`。只提醒主脑，不自动建计划/派活。

- **📬 消息合并（v0.9.3）**
  - 自动唤醒（任务 reported/blocked）与 `foreman_send_message` 统一走发件箱：目标会话正忙时消息不断积压，等它空闲后**合并成一条 followup 送达**（只占 1 个回合），不再 N 条消息 → N 个空回合浪费 token。
  - 默认 ≥2 条即合并；单条等 800ms 窗口；同一任务+状态重复唤醒按 key 去重计数；正文上限 7000 字（超出截断）。
  - 设置页「消息合并：开/关」+ 阈值（1-20）；`settings.json` 可调 `wakeupMerge` / `wakeupMergeThreshold` / `wakeupMergeWindowMs`。关掉恢复旧行为。

- **两种执行组模式（worker 模型可自己选）**
  - `qwen`（默认，设置页里叫「主脑 → 指定模型执行组」）：主脑指挥**你选定的 worker 模型**。默认 `qwen4-local` / `kvmem-polystrata-qwen4`（本机 8083 的 Qwen4），也可以在设置页的下拉里选 GPT、DeepSeek 大肥鱼、通义千问等**任意 DSH 已配置的 provider / model**。
  - `self`（主脑 → 自我迭代 / 同模型子代理）：主脑用当前会话同一个 provider / model 派生 fresh 子代理，不需要额外 worker 模型。
- **🧩 外部 API 模型（GPT / DeepSeek / 千问 …）**
  - 设置页新增「执行组模型（worker）」下拉：通过 DSH 的 `llm.listProviders()` / `listModels()` 实时列出所有已注册的 provider / model，选中即保存到 `<root>/settings.json` 的 `workerProvider` / `workerModel`，并把模式切到 `qwen`。
  - **外部 API Key / Base URL 在 DSH 自身的模型 / 供应商设置里配置**（支持 OpenAI 兼容接口的 GPT、DeepSeek、通义千问等），本插件不保存、不回显任何密钥。DSH 里配置好后，这里的下拉会自动出现对应模型。
  - Agent 也可以调 `foreman_worker_set`（`list:true` 列可用模型；传 `provider` + `model` 选择）来切换执行模型。
- **🎯 自我迭代总目标**
  - 设置页顶部「自我迭代总目标」卡片：目标正文 + 可选期限 + 可选达成标准，保存到 `<root>/goal.json`；也可用工具 `foreman_goal_get` / `foreman_goal_set`（`clear:true` 清空）。
  - 总目标会自动写进**每张任务卡**、**每个 worker 的 prompt** 和 **自动唤醒主控的提示**：大肥鱼、worker 都围绕同一个目标对齐；任务验收后主控也被提醒对照总目标决定下一张卡。
- **🧭 自我迭代计划：结构化任务拆分 + 硬门禁 + 自动推进（v0.8.0）**
  - `foreman_plan_create`：把总目标拆成**任务拆分 DAG**（`plan.json`）：每项有 id / title / description / accept / dependsOn / inputs / deliverables / budget / stop；最多 50 项；自动校验重复 id、缺依赖、依赖环。
  - `foreman_plan_get`：查看进度 done/total、每项状态（pending / in_progress / done / blocked）、依赖、绑定任务卡、ready 标记、evidence/note、下一可执行项。
  - `foreman_plan_next`：为第一个 ready 项生成任务卡并绑定（已有进行中/待派发卡则直接返回，不重复建卡）。
  - `foreman_plan_update`：主脑手动重置 pending（清 taskId，可重做）/ blocked / done（done 需 evidence）/ note / title。
  - **硬门禁是代码级的，不靠提示词**：计划 `enforce=true` 时 `foreman_spawn_worker` 会拒绝任何未关联本计划 ready 项（或依赖未完成 / blocked / 已绑定别的卡）的任务卡；worker 不能建任务卡、不能建/改/推进计划、不能验收或退回；只有主脑能 `accepted/rejected`；同一时间默认只允许一个活跃 worker（`config.singleWorker`，`force` 可并行）。
  - **自动推进（代码级）**：任务卡 `accepted` 后自动把计划项标 `done`，并在 `autoAdvance=true` 时自动生成下一张 ready 任务卡（通知主脑去 spawn）；`rejected` 把项重置 `pending` 并清 taskId；`blocked` 把项标 `blocked`；全部 done 自动把 plan 标 `done`。
  - 设置页新增「🧭 自我迭代计划（任务拆分）」面板：进度条数字、enforce/autoAdvance、每项状态符号（✓ / ▶ / ⛔ / ○ ready）、依赖、绑定任务卡、note。
- **🔒 写入隔离 + 独立只读评审 + 自动合并（v0.9.0，对标 Kimi Code Tower）**
  - `foreman_plan_create` 新增 `repo` / `isolate` / `requiresReview`：`isolate=true` 时每个任务在 spawn 前自动从 base 分支创建独立 git branch + worktree（`<root>/worktrees/<taskId>`）；卡片/提示里的仓库路径自动替换成 worktree 路径，并额外生成 `tasks/<id>.worker.md`。**worker 会话 cwd 保持 `D:\HarnessWork`**（v0.9.1：Windows 沙箱对新建子目录做 workspace grant 会 Win32 5 拒绝，所以不让 cwd=worktree）；提示要求 worker 用绝对路径/`Set-Location`/`git -C <worktree>` 在 worktree 内改动并 commit。
  - worker 必须把改动 `git add && git commit` 到自己的任务分支；主控只评审/合并**已提交的 diff**。主仓工作区不干净或 detached HEAD 时拒绝创建 worktree。
  - **独立只读评审**：worker 调 `foreman_task_update(status="reported")` 时，插件自动读取该分支相对 base 的已提交 diff，调用评审模型（**全新独立上下文、没有任何工具、不能改文件**，默认用 spawn 时捕获的主脑模型）输出 `clean` / `issues` + findings，并绑定当前 HEAD commit。也可用 `foreman_task_review` 手动评审或指定 `provider/model`。
  - **评审门禁（代码级）**：`requiresReview` 任务 `accepted` 必须 `review.verdict="clean"` 且 `review.commit == 当前分支 HEAD`；worker 新 commit 后旧评审自动过期（重新 reported 会重评）；`issues` 不允许验收。
  - **合并门禁（代码级）**：`accepted` 且 `autoMerge` 时自动 `git merge --no-ff` 回 base 分支；要求主仓在 base 分支且工作区干净；冲突会 `merge --abort` 并返回失败（任务状态不变/不验收）；merge commit 记入 `isolation.mergeCommit`。
  - worker 不能调用 `foreman_task_review`；计划面板/任务列表显示隔离分支、是否已合并、评审 verdict/findings 数。
- **启用 / 停止插件**
  - 设置页一键「停止插件 / 启用插件」，写入 `<root>/settings.json` 的 `enabled`。
  - 停止后：自动续写停止、`reported` / `blocked` 自动唤醒停止、`foreman_spawn_worker` 拒绝派活；任务看板仍可查看，可随时重新启用。
- **千问 worker 自动续写（内建）**
  - 仅当 `enabled=true`、`mode=qwen`、`autoContinue=true` 且该会话是插件按 worker 模式 spawn 出来的 worker 时生效（所以 GPT / DeepSeek / 千问 worker 都支持；主脑自己的会话与 `self` 子代理绝不触发）。
  - 一轮回答因输出 token 上限结束（`max-tokens`）时，等 agent 空闲后自动补发一条续写消息：从断点继续写、不重复已输出内容；写文件或代码时继续工具调用，直到任务真正完成。
  - 默认最多连续 `maxContinuations=8` 次；正常结束后计数清零；等待期间有新的用户/上下文消息插入则取消补发。主脑自己的会话与 `self` 子代理不会触发，避免多花钱与递归。
- **设置页界面**
  - DSH **设置 → 大肥鱼 · 自我迭代**。
  - 插件状态与启用/停止、自动续写开关、两张模式卡片、任务统计、任务看板（每 5 秒自动刷新）。
- **📜 产品迭代列表（v0.7.0）**
  - 设置页底部「产品迭代列表」：**默认只显示最新 5 条**；点「查看完整名单（19 条）」展开全部版本，再点收起。
  - 每条包含版本号 / 日期 / 标题 / 迭代点 / commit；数据在 `changelog.json`（人读版 `CHANGELOG.md`）。每个新版本都会往这里追加。
- **💬 内置跨会话通信（v0.7.0，无需第三方 `dsh-agent-message`）**
  - `foreman_list_peers`：列出大肥鱼产线里的主脑与 worker 会话（完整 session id、在线状态）。
  - `foreman_send_message`：主脑 ↔ 自己 worker 之间互发消息；走 DSH 原生 `followup`，目标不在内存时自动 `resume` 后投递；worker 只能发给自己的主脑，主脑只能发给自己任务卡上的 worker。
  - worker 完成任务的回报主路径是 `foreman_task_update(status="reported", evidence=...)`，插件会自动唤醒主控来验收——不依赖外部消息插件；需要中途给主脑发一句话时用内置 `foreman_send_message`。
  - 有 `dsh-agent-message` 的机器上两者可共存；没有也能完整跑通「派活 → 干活 → 回报 → 自动唤醒」。
- **任务卡 + 验收门**
  - 工具：`foreman_task_create`、`foreman_task_list`、`foreman_task_get`、`foreman_task_update`、`foreman_task_review`、`foreman_spawn_worker`、`foreman_attach_workspace`、`foreman_archive_worker`、`foreman_goal_get`、`foreman_goal_set`、`foreman_plan_create`、`foreman_plan_get`、`foreman_plan_next`、`foreman_plan_update`、`foreman_worker_set`、`foreman_list_peers`、`foreman_send_message`、`foreman_mode`、`foreman_cost`。
  - `accepted` 必须带非空 `evidence`；`rejected` 必须带 `evidence` 或 `note`。
  - 工具名保留 `foreman_` 前缀属于兼容 API；产品名与包名是 BigFatFish Self-Iterate。
- **成本表**：`foreman_cost` 汇总云端用量与本地千问 token，并粗估节省金额。
- **本地优先**：任务卡与设置都是 `<root>` 下的本地文件；插件自身不发起网络请求。

## 安装

要求：DeepSeek Harness 0.4.x（包含 `dsh.bundle.patch` 与 Client `settings.section` 槽位；本仓库在 0.4.0-rc.1 上开发验证）。

1. 获取仓库：
   ```powershell
   git clone https://github.com/lilipublic/bigfatfish-self-iterate.git
   ```
2. 在 DSH 里安装这个本地目录：**Plugins → Add plugin → 选择 `bigfatfish-self-iterate` 目录**。
   或让 Agent 调用 `plugin_manager`：`action: "install_bundle"`, `target: "<仓库绝对路径>"`。
3. 打开 **设置 → 大肥鱼 · 自我迭代**。

> 使用 `qwen` 模式前，请确认 DSH 里已配置你想用的 provider / model（默认 `qwen4-local` / `kvmem-polystrata-qwen4`）。想用 GPT 等外部模型：先在 DSH 的模型 / 供应商设置里填好 API Key、Base URL 与模型，再到本插件设置页的下拉里选它。没有可用的 worker 模型时切到 `self` 模式即可。

## 配置

插件由包内 `cordis.patch.yml` 以 id `foreman` 插入。可在 profile 的 `cordis.patch.yml` 用同一 id 覆盖 `config`：

| key | 默认 | 说明 |
|---|---|---|
| `root` | `~/HarnessWork/foreman` | 任务数据目录：`tasks/*.json` / `.md`、`settings.json` |
| `defaultMode` | `qwen` | 无 `settings.json` 时的默认执行组模式 |
| `workerProvider` | `qwen4-local` | 默认 worker provider（`settings.json` 里的 `workerProvider` 优先，设置页下拉/`foreman_worker_set` 写入） |
| `workerModel` | `kvmem-polystrata-qwen4` | qwen 模式 worker 模型 |
| `maxContinuations` | `8` | 自动续写默认上限（1–50；`settings.json` 可覆盖） |
| `continuePrompt` | 内置中文续写提示 | 自动续写消息内容（`settings.json` 可覆盖） |
| `usageFile` | `~/.dsh/.dshw-usage.json` | 成本表读取的 DSH 用量文件 |
| `timezone` | `Asia/Shanghai` | 成本表按天统计的时区 |

运行期设置保存在 `<root>/settings.json`：`mode`、`enabled`、`autoContinue`、`maxContinuations`、`continuePrompt`、`workerProvider`、`workerModel`；总目标在 `<root>/goal.json`。

## 设置页接口（same-origin，受 DSH 认证保护）

- `GET /bigfatfish/api/state` → 当前状态（`mode`、`enabled`、`autoContinue`、`counts`、`tasks`、`root` 等）
- `POST /bigfatfish/api/settings` → body 可含 `enabled`、`autoContinue`、`maxContinuations`、`continuePrompt`、`mode`，保存后返回最新 state
- `POST /bigfatfish/api/mode` → body `{"mode":"qwen"|"self"}`
- `GET /bigfatfish/api/models` → 列出 DSH 已注册的 provider / 模型（`?refresh=1` 强制刷新）与当前 worker 选择
- `GET /bigfatfish/api/goal` / `POST /bigfatfish/api/goal` → 读取 / 保存总目标（`{"text","deadline","accept"}`，`{"clear":true}` 清空）
- 兼容别名：`/foreman/api/state`、`/foreman/api/mode`、`/foreman/api/settings`

## 典型流程

1. `foreman_task_create` 建卡：目标 / 输入 / 交付物 / 验收线 / 预算 / 停手条件 → 得到整张卡。
2. `foreman_spawn_worker` 开一个 fresh worker 会话并把卡发给它（自动挂到工作区）。
3. worker 干活 → 写 `<id>.report.md` → `foreman_task_update(status="reported", evidence=...)`，自动唤醒主控来验收。
4. 主控 `foreman_task_update(status="accepted"|"rejected", evidence=...)` → `foreman_archive_worker` 归档用完的 worker → 下一张卡。

同一时间只建议跑一个千问 worker；一个 worker 只发一张卡（一任务一卡）。

## 注意 / 边界

- **worker 活跃时不要重载 / 重装本插件**：会 dispose 插件实例，运行中的 worker 会话可能被中止（`aborted/disposed`）；等 worker 结束或回报后再重载、升级。
- 「一任务一卡、只把卡发给执行组」的上下文隔离是流程约定，不是硬隔离。
- 自动续写只覆盖 `qwen` 模式（指定模型 worker）的插件 worker 会话的 `max-tokens` 结束；其他错误 / 中止、主脑会话、`self` 子代理不会自动续。
- 总目标本身负责「持久化 + 注入 + 提醒」；真正的自动推进由 v0.8.0 的结构化计划驱动（`foreman_plan_create` → `foreman_plan_next` → 任务 accepted 自动生成下一项）。第一版计划仍由主脑拆分，插件不会凭空决定目标内容或验收标准；验收判断仍需主脑给出 evidence（插件只做结构门禁与状态机）。外部 API 模型必须先由 DSH 配置 provider / 密钥，插件只做选择与调度。
- **worktree 只隔离写入，不是安全沙箱**：worker 仍能读仓库/其他可读文件、并以你的权限运行工具；mission 范围/评审/合并检查是流程与代码门禁，不是 OS 级沙箱。评审模型只拿任务卡 + git diff（超过 120KB 截断），不读整个仓库；它没有工具，只输出 JSON 评审。自动合并只检查主仓位于 base 分支且工作区干净，不自动 rebase；有冲突会中止。任务分支与 worktree（`<root>/worktrees/<taskId>`）默认保留，需要你自己用 `git worktree remove` / `git branch -D` 清理。
- 本地千问 token 计量扫描 `~/.dsh/sessions` 的 assistant usage（含缓存读）；节省金额是粗估（不分输入/输出/缓存价差）。
- 版本记录：v0.3.0 两种模式 + 设置页看板；v0.4.0 大肥鱼品牌 + 启用/停止 + 内建千问自动续写；v0.5.0 仓库公开、包名/界面/文档统一为 `@lilipublic/bigfatfish-self-iterate`、MIT License；v0.6.0 自我迭代总目标 + 可选执行模型（GPT / DeepSeek / 千问等 DSH 已配置模型）+ 自动续写覆盖全部指定模型 worker；v0.7.0 产品迭代列表（最新 5 条 + 完整名单）、B站署名、内置跨会话通信；v0.8.0 自我迭代计划：结构化任务拆分 DAG / 硬门禁 / 自动推进 + 计划看板；v0.9.0 写入隔离（git worktree/branch）+ 独立只读评审门禁 + 自动合并。完整列表见 [CHANGELOG.md](CHANGELOG.md)。

## License

[MIT](LICENSE) © 2026 lilipublic

制作者：[冥河老师145](https://space.bilibili.com/498677379)（B站）
