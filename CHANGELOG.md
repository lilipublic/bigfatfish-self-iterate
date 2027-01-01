# 产品迭代列表 · Changelog

**大肥鱼 · 自我迭代（BigFatFish Self-Iterate）**  
制作者：[冥河老师145](https://space.bilibili.com/498677379)（B站，UID 498677379）

> 设置页的「📜 产品迭代列表」默认只显示最新 5 条，点「查看完整名单」展开全部版本。  
> 机读数据在 `changelog.json`；下面这份是同一份内容的人读版。

## v0.9.17 · 2027-01-02 — 修「worker 卡死后重置卡再 spawn 被拒」：setupIsolation 复用已有的任务 worktree/分支，不再报 worktree 目录已存在
- 实测发现（读轻量主脑 session a6a0f542 tail）：worker d1eae977 卡死、主控把卡重置为 created 后，loop 已在 00:27:32 nudged 主脑，但主脑调用 foreman_spawn_worker 时 setupIsolation 报「worktree 目录已存在: ...\worktrees\T20270101-2316-af6e」→ 无法重派，主脑回合结束空转。
- 修复：setupIsolation 发现任务 worktree 已存在且分支 refs/heads/foreman/<taskId> 存在时，直接复用（更新 t.isolation 的 repo/branch/worktreePath 并返回 ok），新 worker 继续在同一个 worktree/分支上干；只有目录存在但分支不存在才报错。
- 配合 v0.9.16 的「dispatched 但 worker >10min 无活动 → stale nudge」：以后 worker 卡死时，主脑收到提醒 → 重置卡 → 重派，不再被 worktree 已存在挡住。

## v0.9.16 · 2027-01-02 — 修自动续轮空转（千问 1 小时不干活）：新增「卡在 dispatched 但 worker 已死/无活动」检测（>10min 提醒主脑重置卡/重派）
- 用户发现：autoLoop=True 但 Qwen 不在开工。根因：当前计划 D3.35 的 worker session-d1eae977 自 23:18 起无活动（>1h），任务卡停在 dispatched；loopNudgeDecision 对 dispatched 一律 return null（以为 worker 还在跑），循环永不提醒 → 空转。
- 修复：loopNudgeDecision 的 in_progress 项里，对 dispatched 任务读取 worker 会话文件 mtime（~/.dsh/sessions/--D-HarnessWork--/<sid>/session.v4.jsonl.zstd，无则用 task.updatedAt）→ 超过 10 分钟无活动就返回 key=stale:<taskId>:<mtime> 的续轮提醒，告诉轻量主脑：先 foreman_task_get 看是否已 report；否则把卡重置为 created 或重新 spawn + nudge 原 worker，不要干等。
- 实测中：主控已手动把 T20270101-2316-af6e 重置为 created，让 auto-loop 重新派活；之后该检测会兜住同类卡死。

## v0.9.15 · 2027-01-02 — 实验规范再收紧：不要只做 A/B 轮测试——把所有能测试的方案都试了（穷举全部可测方案，不设轮次上限）
- 用户：不要只做 A/B 轮测试，要把所有能测试的方案都试了——这是当前 bug 所在。
- brief 实验设计改为：A/B 只是方法不是范围；不设轮次上限；穷举列出并逐个测：KVMem 全部可调组合（budget/reserve/host-mib/sessions/BlockTokens/QueryMaxTokens/query-scorer/LRFU/KvType q5_0/q8_0/rk4v4/disk/hydrate/prefix anchor）、poly18/poly19 × 原生/BasinKV/KVMem 引擎、MoE-Turbo 实测、#1493/#1494 sm75 内核移植构建、UD3.5 适配、engram/UD 量化档等。
- 每个方案单变量、先 m400 3×400（warm 不计）取中位筛，>现基线 3% 复测确认，再 128K/256K needle + 28 题质量门；负结果也写 ledger；每轮停 8083 ≤5 分钟并立即恢复；只有恢复失败/同类 3 次失败/构建不可修复才停；只记候选不改生产。
- engine-2060/STATUS.md 夜间队列同步注明：全部可测方案都要试，不只候选 C1–C5 或 A/B。

## v0.9.14 · 2027-01-01 — 轻量主脑上下文轮换（防长上下文注意分散）+ 实验候选不设轮次上限（全部要试）
- 用户 2027-01-01 晚：① AI 长上下文注意分散要解决；② 实验不设轮次上限（不是“最多 8 轮”）——所有能试的候选都要试。
- 轻量主脑上下文轮换：每 8 次 nudge（autoLoopLeadRotateNudges，默认 8）先把旧轻量主脑归档，再起一个全新短上下文轻量主脑（状态都在 STATUS/plan/tasks 磁盘文件里）；loop-state 记 lastLightweightLead.nudges。
- brief 实验规范改为「不设轮次上限」：方案给的 3–5 个候选 + 主控按 KVMem 参数补的组合，全部都测；同一配置重复测只估噪声（±3% 内无差异），>基线 3% 才复测确认，再上 needle + 质量门。
- brief 新增长上下文规则：只认磁盘状态（STATUS/plan/tasks/loop-state），不凭长会话记忆、不大段复述日志。
- engine-2060/STATUS.md 夜间队列同步改成不设轮次上限。

## v0.9.13 · 2027-01-01 — 轻量主脑 brief 写入「扫全候选 + 复测确认」实验规范（不再只试 2 个候选就下结论）
- 用户 2027-01-01 定：找最优配置要扫全候选（3–5 个都测，不要只试 2 个）+ 复测确认。
- 同一配置重复测只估噪声（±3% 内判无差异）；每候选 m400 3×400（warm 不计）取中位，须比现基线高 >3% 才复测一轮确认；过了再测 128K/256K needle + 28 题质量门。
- 每轮停 8083 ≤5 分钟并立即恢复，恢复失败即停；只记候选、不改生产配置。
- 只改 buildLoopLeadBrief 文案 + 版本文档；无行为/接口变化。

## v0.9.12 · 2027-01-01 — 轻量主脑模型回退：DSH 默认/lead 模型切到 local/Auto 时仍用 deepseek-account/deepseek-flash，不再因“lead 是本地模型/无法确定主脑模型”放弃新建（导致只回退去 nudged 归档的旧 lead）
- v0.9.11 复核：48 个旧轻量主脑已全部归档（leads-archive-done.json 48/48，侧栏清理）；但新建轻量主脑因 sel.provider=local 返回 ok:false → 回退 deliverToSession(旧 leadId) 后卡住。
- 修复：startLightweightLead 在 sel 缺失或 provider=local 时，回退到 cfg.loopLeadProvider||deepseek-account / cfg.loopLeadModel||deepseek-flash。
- 未变：deliverToSession 复用旧主脑、替换前归档旧主脑、pending 清理驱动。

## v0.9.11 · 2027-01-01 — 修轻量主脑会话越堆越多（侧栏 49 个「大肥鱼自动续轮 · 轻量主脑」）：已存在就 resume 复用，不再新建；换新主脑前自动归档旧的；一次性清理历史 49 个轻量主脑会话
- 根因 1（v0.9.7–0.9.10）：loopTick 只在 agents.get(leadSid) 活着时才复用轻量主脑；DSH 重启/空闲回收后 agents.get 返回 null → 直接 startLightweightLead 新建一个会话 → 侧栏堆出 49 个「【大肥鱼自动续轮 · 轻量主脑】」。
- 根因 2：轻量主脑失败（failedAt）后，lightweightLeadsCreated ≥ autoLoopMaxLeadSessions（默认 2）就永久 skip=lead-cap，循环卡死不再干活，直到改目标或手动关开 autoLoop。
- 修复 1：复用走 deliverToSession(lw.sid, …)（内部 resolveAgent 会对不在内存的会话 rootAgents.resume），不再要求 agents.get 存活；只有旧主脑 failedAt 且退避（默认 15min）过后才替换。
- 修复 2：替换前先 archiveLeadSession(oldSid)（active 则 cancel 后重试归档），并把历史主脑 sid 记入 loop-state.lightweightLeadSids（最近 50 个）。
- 修复 3：去掉「failedAt + created≥cap 永久 lead-cap」死锁；改为失败退避后替换（旧主脑先归档，不会堆积）；总提醒上限 autoLoopMaxContinues 仍生效。
- 新增一次性清理：loopTick 检测 foreman/leads-archive-pending.json（sid 列表）→ 逐个 workspaceRegistry.archiveSession → 结果写 leads-archive-done.json 并删除 pending。
- 测试：node --check 通过；loop/coalesce/smoke/lightweight 等测试照旧（本轮未新增测试文件）；实机重载 0.9.11 后观察 49 个旧主脑被归档 + 新主脑只建 1 个并复用。

## v0.9.10 · 2027-01-01 — 修「自动续轮被轻量主脑自己改 settings.json 关掉」导致停工：autoLoop 自愈 + 严禁停工硬规则 + 面板文案
- 根因（实机查到）：轻量主脑 session-a758afed 读到了自动唤醒文本里的“或需要用户决定：foreman_goal_set(clear=true) 或停止插件”，认为下一步要等用户批准（例如要不要短暂停 8083 做 A/B），于是直接编辑 D:\HarnessWork\foreman\settings.json 把 autoLoop 改成 false（2026-12-31 19:26 起），插件拿不到用户关闭标记、又不改 updatedAt → 之后整条产线静默停摆，用户不发消息就不动，表现为“什么事都要我批准”。
- 修复 1：自动唤醒/续轮文本删掉“或停止插件”这一停摆入口，并加【硬规则·不许停工】：不得改 settings.json、不得调 /bigfatfish/api/settings、不得关闭 autoLoop/enabled/停止插件；遇到需要用户批准的事（暂停 8083/动生产配置）写进给用户的 ≤10 行摘要，同时继续做不需要批准的下一件事（只读审计/写方案/建卡给千问）。轻量主脑 brief 同样加这条规则。
- 修复 2（自愈）：writeSettings 只有在设置 API 明确传 autoLoop:false 时才记 autoLoopUserOff=true（用户手动关）。loopTick 发现 autoLoop=false 但没有 autoLoopUserOff 标记、且目标还在 → 自动把它改回 true 并写 autoLoopRestoredAt（并打日志）。轻量主脑/worker 再直接改文件关自动续轮会被立刻改回来。
- 修复 3（面板）：自动续轮说明改为“只有用户在面板点开关/调设置 API 才会真正关闭；被擅自改掉会自动恢复”；轻量主脑说明改为“复用短上下文会话”（不再说每轮新建）。

## v0.9.9 · 2026-12-31 — 自动归档只在 accepted 时触发；reported 唤醒可 resume 主脑
- autoArchiveWorker 只在任务 `accepted`（最终验收通过）时归档 worker；`rejected` 不归档——主脑可能 nudge 同一个 worker 返工（实测 D3.10-25 被 rejected 后轻量主脑立刻 nudge 了原 worker）
- reported/blocked 的自动唤醒改为直接 `deliverToSession` → `resolveAgent`（主脑不在内存时自动 resume）；之前要求 `agents.get(lead)` 存在才唤醒，主脑被卸载后只能等 loop 的 2 分钟兜底（实测 D3.10-25 reported 后主脑 3 分半才被唤醒）
- `test/wakeup.mjs` 新增（reported 时 lead 不在内存 → resume 成功并收到唤醒文本）；`test/autoarchive.mjs` 更新（rejected 不归档）；全部测试通过

## v0.9.8 · 2026-12-31 — 验收/退回后自动归档 worker 会话
- `foreman_task_update` 把任务设为 accepted/rejected 后，自动 `workspaceRegistry.archiveSession` 归档该卡记录的 worker 会话（只归档 `task.worker` 里由插件 spawn 的会话，不碰主脑/用户会话）；返回文本显示“自动归档 worker: session-…”，写入任务 history
- 若 worker 仍在收尾（active turn）：先 cancel 该 worker 当前 turn，等 600ms 重试一次归档；仍失败如实提示（可手动 `foreman_archive_worker` 重试）
- 新设置 `autoArchiveWorker`（默认开），设置页新增「自动归档：开/关」按钮；只在 accepted/rejected 时归档（reported 不归档）
- `test/autoarchive.mjs` 10 项全 PASS（accepted/rejected 归档、无 worker id、worker==lead 不归档、active 先 cancel 再归档、关闭设置、无 registry、reported 不归档）；`loop/coalesce/smoke/lead-guard` 也全过
- 提醒文案更新：验收后无需再手动 `foreman_archive_worker`

## v0.9.7 · 2026-12-31 — 修复没余额时轻量主脑会话狂建 N 个：复用主脑 + 失败退避 + 上限
- 根因：v0.9.6 的自动续轮每次 nudge 都 `startLightweightLead` 新建一个会话；余额耗尽后轻量主脑回合直接 error，流程状态不变，`repeatMs` 到了又建一个新的 → 没有余额时创建 N 个主脑会话
- 修复①：同一总目标下**复用存活的 `lastLightweightLead` 会话**（后续 nudge 直接 followup 给它，不再新建）；只有该会话不在内存/已失败才考虑新建
- 修复②：`agent/request-finish` 发现轻量主脑以 `error` / `aborted` / `blocked` 结束时，把 `failedAt+failReason` 写进 `loop-state.json`；之后 `autoLoopLeadBackoffMs`（默认 15 分钟）内不再新建/提醒
- 修复③：每个总目标最多创建 `autoLoopMaxLeadSessions`（默认 2）个轻量主脑；达到上限后跳过并只记日志。改目标（goalStamp 变化）或把「自动续轮」关→开一次（恢复余额后）会重置计数
- 新增设置 `autoLoopMaxLeadSessions`（1-20，默认 2）、`autoLoopLeadBackoffMs`（1000-3600000，默认 900000）；state API 暴露 `lightweightLeadsCreated` / `lastLightweightLead` / `autoLoopRepeatMs`
- 测试：`node --check` 通过；`test/loop.mjs`、`test/coalesce.mjs`、`test/smoke.mjs` 全 PASS

## v0.9.6 · 2026-12-30 — 轻量主脑会话（Ralph 式 fresh context）+ 评审默认走免费网关
- 自动续轮触发时不再唤醒旧长会话：插件用同一大肥鱼模型（读取 lead 的 provider/model）新建一个短上下文会话（挂到工作区），只喂总目标 + 计划/任务摘要 + 本轮指令 + 省 token 规则（几 KB）；旧主脑会话不再被 nudge，避免每轮重放几百万 token 历史
- `loopLeadMode`: `lightweight`（默认）| `session`（旧行为）；创建失败/无法确定主脑模型时自动回退；`loop-state.json` 记录 `lastLightweightLead`
- 评审默认走免费网关 worker 模型（`reviewViaWorker` 默认 true，可用 `reviewProvider` / `reviewModel` 覆盖；`reviewViaWorker:false` 回到主脑模型评审）
- 设置页新增「轻量主脑：开/关」「评审走网关：开/关」按钮
- 修复：同一停滞状态可在 `autoLoopRepeatMs`（默认 10 分钟，且不短于冷却）后重发提醒（仍受 `autoLoopMaxContinues` 上限约束），避免重载/漏提醒后 loop 永久不再触发；同一状态短时间仍不重复
- 新增 `test/lightweight.mjs`（fresh lead 会话、同模型、紧凑 brief、旧会话不被唤醒、loop-state、session 模式回退）— ALL PASS；loop/coalesce/smoke 仍全过
- 设计参考：kimi-ralph-loop-plugin（Ralph 式 fresh context + 状态文件）、opencode-persistent-mode、Anthropic 上下文工程（子代理隔离 + 压缩）

## v0.9.5 · 2026-12-30 — 省 token 守卫：自动续轮提醒送达前新鲜度校验 + 冷却 + 上限下调
- 自动续轮提醒（loop nudge）进发件箱时带新鲜度校验：目标空闲后、真正 followup 前重新 `loopNudgeDecision`；状态已推进（如任务已验收）则丢弃，不再为过期状态多烧一个整上下文回合（`lastOutboxStats.dropped` 记录丢弃数）
- 新增 `autoLoopCooldownMs`（默认 60000ms）：两次自动续轮提醒的最小间隔；`autoLoopMaxContinues` 默认从 200 下调到 50（每个总目标）
- fresh reported（<2 分钟）不再由 loop 重复提醒——`foreman_task_update` 的自动唤醒已通知主脑；超过 2 分钟仍未验收才补发 review 提醒
- 提醒文本要求主脑在同一回合完成 plan_create → plan_next → spawn_worker，减少回合数；设置页/API 暴露 `autoLoopCooldownMs`
- 测试 `test/loop.mjs` 更新并 ALL PASS（fresh reported 不再重复提醒、stale reported 补提醒、冷却 0 时其余场景照常）；coalesce/smoke 测试仍通过

## v0.9.4 · 2026-12-30 — 自动续轮看门狗（计划完成 / 任务卡未派活 / reported 未验收 → 自动唤醒主脑继续）
- 新增「自动续轮」看门狗（参考 opencode-persistent-mode 的周期监控 + kimi-ralph-loop 的状态文件单一事实源）：计划全部完成但总目标未完成 / 任务卡 created 未派活 / 任务 reported 未验收 / ready 计划项无任务卡 → 宽限期后自动唤醒主脑续轮，不再等 20 分钟定时巡检
- 安全护栏：同一状态只提醒 1 次；默认每 15s 检查、20s 宽限、每个总目标最多 200 次；总目标带期限且已过期不提醒；goal 更新后重置计数；状态写入 `<root>/loop-state.json`（lastNudgeKey / lastNudgeAt / totalNudges）
- 设置页新增「自动续轮：开/关」按钮；`settings.json` 可调 `autoLoop` / `autoLoopIntervalMs` / `autoLoopGraceMs` / `autoLoopMaxContinues`
- 只提醒主脑，不自动建计划/派活（保留主脑决策与验收门）
- 测试 `test/loop.mjs`：计划完成→续轮、created→派活、reported→验收、ready 项→plan_next、关闭不提醒、过期不提醒、同状态不重复 — ALL PASS

## v0.9.3 · 2026-12-30 — 消息合并（发件箱积压自动合并成一条）+ 设置页开关
- 新增「消息合并」发件箱：主脑/worker 正忙时，自动唤醒（`foreman_task_update` 的 reported/blocked）与 `foreman_send_message` 先进发件箱；等目标空闲后合并成一条 followup 送达（只占 1 个回合），不再一条消息一个回合堆几十条
- 合并规则：≥ `wakeupMergeThreshold`（默认 2）条等待即合并；单条先等 `wakeupMergeWindowMs`（默认 800ms）窗口；同一任务+状态的重复唤醒按 key 去重并计数；合并正文上限 7000 字，超出截断并提示
- 设置页新增「消息合并：开/关」按钮与阈值输入（1-20）；`settings.json` 字段 `wakeupMerge` / `wakeupMergeThreshold` / `wakeupMergeWindowMs`；关闭后回退旧行为（逐条直接 followup）
- 测试 `test/coalesce.mjs`：忙时 3 条→1 条合并、重复唤醒去重计数、单条窗口后单发、阈值内立即合并、关闭合并逐条发送、`foreman_send_message` 也走合并 — ALL PASS
- 需要重载/重启 DSH 后生效（插件在 index.js 加载时注册）

## v0.9.2 · 2026-12-29 — 评审模型空输出容错（推理预算耗尽 / 空文本时自动重试与回退）
- 独立评审看到的空输出（raw 为空）会记录 `finishKind` 与 `reasoningChars` 诊断；评审 `maxTokens` 从 4096 提到 8192
- 若首轮空输出且 finish 非 stop（推理把输出预算吃光）：自动去掉 `reasoningEffort` 重试一次
- 若仍为空且同 provider 目录里有 `*pro*` 模型（如 `deepseek-account/deepseek-v4-pro`）：自动回退到该模型复核，review 记录实际使用的 provider/model
- 实测：`deepseek-account/deepseek-flash` 对 D3.9c v3 返回空文本；手动回退 `deepseek-account/deepseek-v4-pro` 得 clean · commit 97b40ca 并成功验收合并

## v0.9.1 · 2026-12-29 — 修复 Windows 沙箱下隔离 worktree 的 worker cwd
- worker 会话 cwd 保持 `D:\HarnessWork`，不再直接设为 worktree 路径：Windows 沙箱对工作目录做 workspace grant 时对 `D:\HarnessWork` 下新建子目录报 Win32 5 访问拒绝，导致所有 pwsh 命令无法运行
- worktree 仍作为独立 git worktree/branch 存在；提示 / worker 卡改为要求用绝对路径（或 `Set-Location` / `git -C`）在 worktree 内改文件与 `git commit`
- 隔离 / 评审 / 合并门禁不变：reported 自动独立只读评审、accepted 要求 clean 且绑定 HEAD、自动 `merge --no-ff` 回 base
- 真实 git 集成测试复跑通过（cwd 保持 `D:\HarnessWork`、worktree 路径改写、自动评审 clean、自动合并）

## v0.9.0 · 2026-12-29 — 写入隔离（worktree/branch）+ 独立只读评审门禁 + 自动合并
- 计划新增 `repo / isolate / requiresReview`：`isolate=true` 时每个任务从 base 分支创建独立 git branch + worktree（`<root>/worktrees/<taskId>`）；worker 的 cwd = worktree，提示/卡片里的仓库路径自动替换为 worktree 路径，并生成 `tasks/<id>.worker.md`
- worker 完成前必须 `git add && git commit` 到任务分支；主控只评审/合并已提交的 diff
- 独立只读评审：worker `reported` 时自动调用评审模型（全新独立上下文、无任何工具、不能改文件）审 diff；也可用 `foreman_task_review` 手动触发或指定 provider/model；verdict `clean/issues` 绑定当前 HEAD commit 并保存 findings
- 验收门升级：`requiresReview` 任务 `accepted` 必须 `review.verdict=clean` 且 `review.commit==当前分支 HEAD`；worker 新 commit 后旧评审自动过期；`issues` 不允许 `accepted`
- 合并门：`accepted`（autoMerge）时自动 `git merge --no-ff` 回 base 分支；要求主仓在 base 分支且工作区干净；冲突会 abort 并拒绝验收；merge commit 记入 `isolation.mergeCommit`
- worker 不能调用 `foreman_task_review`；spawn 时捕获主脑模型作为默认评审模型；计划面板/任务列表显示隔离分支、合并状态与评审 verdict/findings
- 真实临时 git 仓库隔离测试 31 项全过（worktree 创建/路径改写/自动评审/issues 阻断/过期评审重评/自动合并/自动推进）

## v0.8.0 · 2026-12-29 — 自我迭代 2.0：结构化任务拆分 DAG + 硬门禁 + 自动推进
- 新增任务拆分计划（`plan.json`）：`foreman_plan_create` 把总目标拆成带依赖 `dependsOn` / 验收 `accept` 的任务项（最多 50 项，自动校验缺依赖 / 重复 / 依赖环）
- 新增 `foreman_plan_get` / `foreman_plan_next` / `foreman_plan_update`：查看进度、为 ready 项生成任务卡、手动重置 / 阻塞
- 硬门禁（代码级，不靠提示词）：计划 `enforce=true` 时 `spawn_worker` 只允许关联该计划 ready 任务项的任务卡；worker 不能建卡 / 拆计划 / 验收 / 退回；只有主脑可 `accepted/rejected`；同一时间默认只允许一个活跃 worker（`config.singleWorker`，`force` 可并行）
- 自动推进：任务卡 `accepted` 后自动把计划项标 `done` + 自动生成下一张 ready 任务卡并在唤醒 / 结果里通知主脑；`rejected` 重置 `pending`，`blocked` 标 `blocked`；全部完成自动标记 plan `done`
- 设置页新增「🧭 自我迭代计划（任务拆分）」面板：进度 done/total、enforce/autoAdvance、每项状态 / 依赖 / 绑定任务卡 / note

## v0.7.0 · 2026-12-29 — 产品迭代列表 + B站署名 + 内置跨会话通信
- 设置页新增「📜 产品迭代列表」：默认只显示最新 5 条，可展开查看完整名单（全部 17 个版本）
- 制作者署名：B站「冥河老师145」（UID 498677379），写入 package.json / README / 设置页
- 内置跨会话通信工具 `foreman_send_message`（主脑 ↔ worker，目标离线时自动 resume 后投递）与 `foreman_list_peers`；不装 `dsh-agent-message` 也能用
- worker 的回报 / 沟通提示改用内置工具：`foreman_task_update(reported)` 自动唤醒主控 + `foreman_send_message` 补充消息；去掉对第三方 `send_agent_message` 的依赖

## v0.6.0 · 2026-12-29（`ff72414`）— 自我迭代总目标 + 可自选执行模型
- 🎯 自我迭代总目标：设置页填写目标正文 / 期限 / 达成标准，保存到 `goal.json`；自动注入每张任务卡、worker prompt、自动唤醒
- 🧩 执行组模型下拉：列出 DSH 已配置 provider / model（千问 / DeepSeek 大肥鱼 / GPT 等），选中即保存；外部 API Key 在 DSH 模型设置配置，插件不保存密钥
- 自动续写扩展到全部选定的 worker 模型（只对插件 worker 生效，主脑 / self 子代理不触发）
- 新增工具 `foreman_goal_get` / `foreman_goal_set` / `foreman_worker_set` 与 HTTP `/bigfatfish/api/models`、`/api/goal`

## v0.5.0 · 2026-12-29（`ad10298`）— 公开仓库 + 包名统一 BigFatFish
- GitHub 仓库改名并公开：`lilipublic/bigfatfish-self-iterate`
- npm 包名改为 `@lilipublic/bigfatfish-self-iterate`；目录 / 界面 / 文档统一「大肥鱼 · 自我迭代」
- 新增 MIT License；本机路径配置移出 bundle patch（改由 profile patch 覆盖）

## v0.4.0 · 2026-12-29（`012bd5f`）— 大肥鱼品牌 + 启用/停止 + 内建自动续写
- 设置页一键停止 / 启用插件；停止后自动续写、自动唤醒、派活暂停，看板仍可查看
- 内建千问 worker 自动续写（max-tokens ≤8 次）；停用独立的 `dsh-auto-continue` 插件
- 品牌改为「大肥鱼 · 自我迭代」；设置页新增自动续写开关

## v0.3.0 · 2026-12-29（`b0ddff1`）— 两种执行组模式 + 设置页看板
- 新增 self 模式：主脑用当前会话同一个 provider / model 派生 fresh 子代理，无需本地千问
- 设置页看板：模式卡片、任务统计、任务列表（5 秒自动刷新）
- 新增 `foreman_mode` 工具与 `/foreman/api/state`、`/mode`、`/bigfatfish/api/*` 接口

## v0.2.2 · 2026-12-29（`20e9687`）— foreman_stop_worker
- 中止 runaway / 空转 worker 的当前 turn（`agent.cancel kind=user`），带归属校验

## v0.2.1 · 2026-12-29（`8f0cb36`）— foreman_nudge_worker
- 给已有 worker 补发消息（followup）：max-tokens 截断恢复 / 纠偏 / 提醒回报，带归属校验

## v0.2.0 · 2026-12-28（`73ef478`）— 自动唤醒主控
- `foreman_task_update` 把任务设为 reported / blocked 时，自动 `agent.followup(lead)` 叫主脑来验收

## v0.1.8 · 2026-12-28（`19c7a2f`）— foreman_archive_worker
- 归档用完的 worker 会话（从 DSH 会话列表隐藏，可 undo），不归档用户自己在用的会话

## v0.1.7 · 2026-12-28（`abe8ff2`）— root agents 修复
- 用 `rootCtx.get('agents')` 取 root 绑定的 agents 服务，避开 Cordis inject 守卫

## v0.1.6 · 2026-12-28（`73c7d96`）— worker 归属 root
- spawned worker 改用 root agents 创建（root-owned），避免归属插件 fiber

## v0.1.5 · 2026-12-28（`1d6cf01`）— 防递归 spawn + 回传主路径
- worker 不能再 spawn worker；dispatched 状态防重复派活；回传主路径改为 `foreman_task_update(reported)`

## v0.1.4 · 2026-12-28（`31cc375`）— 工作区匹配修复
- DSH 重启后 workspace 记录无 path 时，按 title / lead session 匹配工作区

## v0.1.3 · 2026-12-28（`604cf92`）— 主控通知
- spawn prompt 写入主控 session id 与回报要求；`meta.parentSession` 记录主控

## v0.1.2 · 2026-12-28（`cace1ab`）— worker 挂到工作区列表
- 新增 `foreman_spawn_worker` / `foreman_attach_workspace`，自动把 worker 挂进 DSH 工作区列表

## v0.1.1 · 2026-12-28（`667fb87`）— 成本表增强
- `foreman_cost` 增加本地 Qwen token 计量（session usage）与粗估节省金额

## v0.1.0 · 2026-12-28（`6e994bc`）— 初始版本
- 任务卡 + 验收门 + 成本表 + 本地 worker 编排
