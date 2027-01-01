/* BigFatFish self-iterate client half — Settings → 大肥鱼 · 自我迭代 */
window.__ModuleLoader__.load({
  id: '@lilipublic/bigfatfish-self-iterate',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const STATUS = {
      created: { label: '待派发', color: '#8b96a8' },
      dispatched: { label: '执行中', color: '#4f8ef7' },
      reported: { label: '待验收', color: '#f5a623' },
      accepted: { label: '已通过', color: '#2fb98a' },
      rejected: { label: '已退回', color: '#ff6b6b' },
      blocked: { label: '阻塞', color: '#ffb020' },
    };
    const ui = {
      wrap: { padding: '4px 0 28px', maxWidth: 980, color: 'var(--dsw-alias-fg, inherit)', fontSize: 13, lineHeight: 1.55 },
      head: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 4 },
      title: { fontSize: 18, fontWeight: 700 },
      muted: { opacity: 0.65, fontSize: 12 },
      sub: { opacity: 0.72, fontSize: 12.5, marginBottom: 14, lineHeight: 1.65 },
      grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 },
      modeCard: (on) => ({
        border: '1px solid ' + (on ? 'var(--dsw-alias-accent, #4f8ef7)' : 'var(--dsw-alias-border, rgba(128,128,128,.28))'),
        background: on ? 'var(--dsw-alias-bg-accent-subtle, rgba(79,142,247,.10))' : 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.05))',
        borderRadius: 10, padding: '11px 12px', cursor: 'pointer', textAlign: 'left', color: 'inherit', font: 'inherit', width: '100%', opacity: 1,
      }),
      statRow: { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
      statChip: { border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.25))', borderRadius: 8, padding: '4px 9px', fontSize: 12, background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.05))' },
      task: { border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.25))', borderRadius: 10, padding: '10px 12px', marginBottom: 8, background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.04))' },
      taskHead: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      taskTitle: { fontWeight: 600, flex: 1, minWidth: 180 },
      small: { fontSize: 11.5, opacity: 0.65 },
      evidence: { marginTop: 6, fontSize: 12, opacity: 0.82, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
      err: { color: 'var(--dsw-alias-danger, #ff6b6b)', fontSize: 12.5, margin: '6px 0' },
      ok: { color: 'var(--dsw-alias-success, #2fb98a)', fontSize: 12 },
      btn: { border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: 8, padding: '4px 11px', cursor: 'pointer', font: 'inherit', fontSize: 12.5 },
      btnPrimary: { border: '1px solid var(--dsw-alias-accent, #4f8ef7)', background: 'var(--dsw-alias-bg-accent-subtle, rgba(79,142,247,.12))', color: 'inherit', borderRadius: 8, padding: '4px 11px', cursor: 'pointer', font: 'inherit', fontSize: 12.5, fontWeight: 600 },
      panel: { border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.25))', borderRadius: 10, padding: '11px 12px', marginBottom: 12, background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,.04))' },
      panelHead: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 4 },
      panelTitle: { fontWeight: 650, fontSize: 13.5 },
      textarea: { width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 64, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', borderRadius: 8, padding: '7px 9px', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12.5, lineHeight: 1.55 },
      input: { flex: 1, minWidth: 160, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', borderRadius: 8, padding: '5px 9px', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12.5 },
      select: { flex: 1, minWidth: 240, maxWidth: '100%', border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', borderRadius: 8, padding: '5px 9px', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 12.5 },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 },
      goalRow: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 },
    };

    function Badge({ status }) {
      const m = STATUS[status] || { label: status || 'unknown', color: '#8b96a8' };
      return h('span', {
        style: { display: 'inline-block', padding: '1px 8px', borderRadius: 999, fontSize: 11.5, fontWeight: 600,
          border: '1px solid ' + m.color + '66', color: m.color, background: m.color + '18', whiteSpace: 'nowrap' },
      }, m.label);
    }

    function fmtTime(iso) {
      if (!iso) return '';
      try { return new Date(iso).toLocaleString('zh-CN', { hour12: false }); } catch { return String(iso); }
    }

    function ForemanPanel() {
      const [state, setState] = useState(null);
      const [models, setModels] = useState(null);
      const [modelsErr, setModelsErr] = useState('');
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState('');
      const [goalText, setGoalText] = useState('');
      const [goalDeadline, setGoalDeadline] = useState('');
      const [goalAccept, setGoalAccept] = useState('');
      const [goalMsg, setGoalMsg] = useState('');
      const [showAllUpdates, setShowAllUpdates] = useState(false);

      const load = useCallback(async () => {
        try {
          const r = await fetch('/bigfatfish/api/state', { cache: 'no-store' });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || '读取失败');
          setState(j); setErr('');
        } catch (e) { setErr(String(e.message || e)); }
      }, []);

      useEffect(() => {
        load();
        const t = setInterval(load, 5000);
        return () => clearInterval(t);
      }, [load]);

      const loadModels = useCallback(async (force) => {
        setModelsErr('');
        try {
          const r = await fetch('/bigfatfish/api/models' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || '读取模型列表失败');
          setModels(j);
        } catch (e) { setModelsErr(String(e.message || e)); }
      }, []);

      useEffect(() => { loadModels(false); }, [loadModels]);

      const goalStamp = state && state.goal ? (state.goal.updatedAt || '') : '';
      useEffect(() => {
        const g = state && state.goal;
        if (!g) return;
        setGoalText(g.text || '');
        setGoalDeadline(g.deadline || '');
        setGoalAccept(g.accept || '');
      }, [goalStamp]);

      async function patchSettings(patch) {
        if (busy) return;
        setBusy(true); setErr(''); setGoalMsg('');
        try {
          const r = await fetch('/bigfatfish/api/settings', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || '保存失败');
          setState(j);
        } catch (e) { setErr(String(e.message || e)); }
        setBusy(false);
      }
      async function setMode(mode) {
        if (busy || !state || state.mode === mode) return;
        await patchSettings({ mode });
      }
      async function postGoal(body) {
        if (busy) return;
        setBusy(true); setErr(''); setGoalMsg('');
        try {
          const r = await fetch('/bigfatfish/api/goal', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || '保存目标失败');
          setState(j);
          setGoalMsg(body && body.clear ? '目标已清空' : '目标已保存');
        } catch (e) { setErr(String(e.message || e)); }
        setBusy(false);
      }
      async function chooseWorker(value) {
        let wp = '', wm = '';
        try { const p = JSON.parse(value); wp = p[0] || ''; wm = p[1] || ''; } catch { return; }
        if (!wp || !wm) return;
        await patchSettings({ workerProvider: wp, workerModel: wm, mode: 'qwen' });
      }

      if (!state) {
        return h('div', { style: ui.wrap },
          h('div', { style: ui.head }, h('div', { style: ui.title }, '大肥鱼 · 自我迭代')),
          err ? h('div', { style: ui.err }, err) : h('div', { style: ui.muted }, '读取任务看板中…'));
      }

      const counts = state.counts || {};
      const tasks = state.tasks || [];
      const goal = state.goal || { text: '', deadline: '', accept: '', updatedAt: '' };
      const modelOpts = [];
      if (models && Array.isArray(models.models)) {
        for (const m of models.models) if (m.model) modelOpts.push(m);
      }
      const curVal = JSON.stringify([state.workerProvider, state.workerModel]);
      if (!modelOpts.some((m) => m.provider === state.workerProvider && m.model === state.workerModel)) {
        modelOpts.unshift({ provider: state.workerProvider, providerName: '当前', model: state.workerModel, name: '当前选择' });
      }
      const changelog = Array.isArray(state.changelog) ? state.changelog : [];
      const updateList = showAllUpdates ? changelog : changelog.slice(0, 5);
      const plan = state.plan || null;
      const planItems = plan && Array.isArray(plan.items) ? plan.items : [];
      return h('div', { style: ui.wrap },
        h('div', { style: ui.head },
          h('div', { style: ui.title }, '大肥鱼 · 自我迭代'),
          h('span', { style: ui.muted }, state.enabled ? '运行中' : '已停止'),
          h('span', { style: ui.muted }, state.mode === 'self' ? '· 同模型子代理' : '· 指定模型执行组'),
          h('button', {
            onClick: load, disabled: busy,
            style: { marginLeft: 'auto', border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: 7, padding: '3px 10px', cursor: 'pointer' },
          }, '刷新')
        ),
        h('div', { style: ui.sub }, '大肥鱼（主脑 / 当前会话模型）负责定目标、建卡、派活、验收；执行组可以是你在下面选定的模型（千问 / GPT / 大肥鱼 …），也可以是同一个主脑模型的 fresh 子代理。'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
          h('button', {
            style: state.enabled ? ui.btn : ui.btnPrimary,
            onClick: () => patchSettings({ enabled: !state.enabled }), disabled: busy,
          }, state.enabled ? '⏸ 停止插件' : '▶ 启用插件'),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ autoContinue: !state.autoContinue }), disabled: busy,
          }, '自动续写：' + (state.autoContinue ? '开' : '关')),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ autoLoop: !state.autoLoop }), disabled: busy,
          }, '自动续轮：' + (state.autoLoop ? '开' : '关')),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ loopLeadMode: state.loopLeadMode === 'lightweight' ? 'session' : 'lightweight' }), disabled: busy,
          }, '轻量主脑：' + (state.loopLeadMode === 'lightweight' ? '开' : '关')),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ reviewViaWorker: !state.reviewViaWorker }), disabled: busy,
          }, '评审走网关：' + (state.reviewViaWorker ? '开' : '关')),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ wakeupMerge: !state.wakeupMerge }), disabled: busy,
          }, '消息合并：' + (state.wakeupMerge ? '开' : '关')),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ autoArchiveWorker: !state.autoArchiveWorker }), disabled: busy,
          }, '自动归档：' + (state.autoArchiveWorker ? '开' : '关')),
          h('input', {
            type: 'number', min: 1, max: 20, key: 'wmt-' + state.wakeupMergeThreshold, defaultValue: state.wakeupMergeThreshold,
            title: '积压多少条消息就自动合并成一条（1-20，默认 2）', disabled: busy || !state.wakeupMerge,
            style: { width: 52, padding: '3px 6px', borderRadius: 7, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit' },
            onBlur: (e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 20 && n !== state.wakeupMergeThreshold) patchSettings({ wakeupMergeThreshold: n }); },
          }),
          h('span', { style: ui.muted }, state.enabled
            ? ('插件已启用' + (state.mode === 'qwen' && state.autoContinue ? '；worker 输出到上限会自动续写（≤' + state.maxContinuations + ' 次）' : '；当前不会自动续写'))
            : '插件已停止：自动续写与自动唤醒已暂停，派活被拒绝')
        ),
        h('div', { style: { ...ui.muted, marginBottom: 10 } },
          state.wakeupMerge
            ? ('消息合并：开 —— 主脑正忙时积压的自动唤醒 / 跨会话消息，≥' + state.wakeupMergeThreshold + ' 条（或 ' + state.wakeupMergeWindowMs + 'ms 窗口内多条）会自动合并成 1 条，在主脑空闲后一次送达（只占 1 个回合）。')
            : '消息合并：关 —— 每条自动唤醒 / 跨会话消息各自 followup（旧行为，容易堆很多回合）。'
        ),
        h('div', { style: { ...ui.muted, marginBottom: 10 } },
          state.autoLoop
            ? ('自动续轮：开 —— 计划全部完成 / 任务卡未派活 / reported 未验收，且总目标还没完成时，约 ' + Math.round(((state.autoLoopIntervalMs || 15000) + (state.autoLoopGraceMs || 20000)) / 1000) + ' 秒后自动唤醒主脑继续下一轮（同一状态只提醒 1 次；总目标有期限，过期不提醒）。' + (state.loopLeadMode !== 'session' ? '轻量主脑：复用短上下文会话（同一大肥鱼模型），不把旧长对话再灌一遍。' : '轻量主脑关：沿用旧行为，提醒发回当前长会话（更费 token）。') + '评审走网关：' + (state.reviewViaWorker ? '开（默认免费 ' + (state.reviewProvider || state.workerProvider) + '/' + (state.reviewModel || state.workerModel) + '）' : '关（用主脑模型评审，计费）') + '。最近提醒：' + ((state.loop && state.loop.lastNudgeAt) || '无'))
            : '自动续轮：关 —— 只有用户在面板点“自动续轮：开/关”或设置 API 才会真正关掉；主脑/worker 擅自改 settings.json 关掉会被插件自动恢复（v0.9.10）。关着时计划完成后不会自动续轮。'
        ),
        err ? h('div', { style: ui.err }, err) : null,
        h('div', { style: ui.panel },
          h('div', { style: ui.panelHead },
            h('div', { style: ui.panelTitle }, '🎯 自我迭代总目标'),
            h('span', { style: ui.muted }, goal.updatedAt ? ('更新于 ' + fmtTime(goal.updatedAt)) : '尚未设置')
          ),
          h('div', { style: { ...ui.muted, marginBottom: 8 } }, '总目标会写进每张任务卡、worker prompt 与自动唤醒提示：worker 和主脑都围绕它对齐。'),
          h('textarea', {
            style: ui.textarea, rows: 3, value: goalText,
            placeholder: '例如：在 2027-01-04 前，把 engine-2060 的自研引擎做到 …（越可量化越好）',
            onChange: (e) => setGoalText(e.target.value), disabled: busy,
          }),
          h('div', { style: ui.goalRow },
            h('input', { style: ui.input, value: goalDeadline, placeholder: '期限（可选，如 2027-01-04 08:50）', onChange: (e) => setGoalDeadline(e.target.value), disabled: busy }),
            h('input', { style: ui.input, value: goalAccept, placeholder: '达成标准 / 验收口径（可选）', onChange: (e) => setGoalAccept(e.target.value), disabled: busy })
          ),
          h('div', { style: ui.row },
            h('button', { style: ui.btnPrimary, onClick: () => postGoal({ text: goalText, deadline: goalDeadline, accept: goalAccept }), disabled: busy }, '保存目标'),
            h('button', { style: ui.btn, onClick: () => postGoal({ clear: true }), disabled: busy }, '清空目标'),
            goalMsg ? h('span', { style: ui.ok }, goalMsg) : null
          )
        ),
        h('div', { style: ui.panel },
          h('div', { style: ui.panelHead },
            h('div', { style: ui.panelTitle }, '🧭 自我迭代计划（任务拆分）'),
            plan
              ? h('span', { style: ui.muted }, '进度 ' + plan.progress.done + '/' + plan.progress.total + ' · ' + (plan.enforce ? '强制执行' : '仅建议') + ' · ' + (plan.autoAdvance ? '自动推进下一项' : '手动推进'))
              : h('span', { style: ui.muted }, '尚未创建')
          ),
          plan
            ? h('div', { style: { ...ui.muted, marginBottom: 8 } }, '计划 ' + plan.id + (plan.title ? ' · ' + plan.title : '') + ' · enforce：spawn 只允许关联 ready 计划项；autoAdvance：accept 后自动完成当前项并生成下一张任务卡。' + (plan.isolate ? ' · 写入隔离：每任务独立 git worktree/branch' : '') + (plan.requiresReview ? ' · 独立只读评审门禁 + 合并回 base' : ''))
            : h('div', { style: ui.muted }, '主脑还没有把总目标拆成计划。用 foreman_plan_create 建任务拆分 DAG（依赖 / 验收 / 自动推进）。'),
          planItems.length ? h('div', null, planItems.map((it) => h('div', { key: it.id, style: { padding: '6px 0', borderBottom: '1px solid var(--dsw-alias-border, rgba(128,128,128,.14))' } },
              h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
                h('span', { style: { fontWeight: 650 } }, (it.status === 'done' ? '✓ ' : it.status === 'in_progress' ? '▶ ' : it.status === 'blocked' ? '⛔ ' : (it.ready ? '○ ready ' : '○ ')) + it.id),
                h('span', { style: { fontSize: 12.5 } }, it.title),
                it.taskId ? h('span', { style: ui.small }, 'task ' + it.taskId) : null,
                (it.dependsOn && it.dependsOn.length) ? h('span', { style: ui.small }, 'depends ' + it.dependsOn.join(',')) : null
              ),
              it.note ? h('div', { style: { ...ui.small, marginTop: 2, whiteSpace: 'pre-wrap' } }, it.note) : null
            ))) : null
        ),
        h('div', { style: ui.panel },
          h('div', { style: ui.panelHead },
            h('div', { style: ui.panelTitle }, '🧩 执行组模型（worker）'),
            h('span', { style: ui.muted }, state.workerProvider + ' / ' + state.workerModel)
          ),
          h('div', { style: { ...ui.muted, marginBottom: 8 } }, '可选 GPT / DeepSeek 大肥鱼 / 千问 等任意 DSH 已配置模型。外部 API Key、Base URL 请先在 DSH 的模型 / 供应商设置里配置，这里会自动列出；插件本身不保存密钥。'),
          h('div', { style: ui.row },
            h('select', {
              style: ui.select, value: curVal, onChange: (e) => chooseWorker(e.target.value), disabled: busy || !state.enabled,
            }, modelOpts.map((m) => h('option', { key: m.provider + '::' + m.model, value: JSON.stringify([m.provider, m.model]) },
              (m.providerName || m.provider) + ' · ' + (m.name || m.model) + '  [' + m.provider + '/' + m.model + ']'
            ))),
            h('button', { style: ui.btn, onClick: () => loadModels(true), disabled: busy }, '刷新模型列表'),
            models && models.errors && models.errors.length ? h('span', { style: ui.muted }, '枚举失败: ' + models.errors.map((e) => e.provider).join(', ')) : null
          ),
          modelsErr ? h('div', { style: ui.err }, modelsErr) : null
        ),
        h('div', { style: ui.grid },
          h('button', { style: ui.modeCard(state.mode === 'qwen'), onClick: () => setMode('qwen'), disabled: busy },
            h('div', { style: { fontWeight: 650, marginBottom: 3 } }, (state.mode === 'qwen' ? '● ' : '○ ') + '主脑 → 指定模型执行组'),
            h('div', { style: { fontSize: 12, opacity: 0.78 } }, '大肥鱼/主脑指挥你选定的 worker 模型干活（GPT / DeepSeek / 千问 …）。'),
            h('div', { style: ui.muted, marginTop: 5 }, 'worker：' + state.workerProvider + ' / ' + state.workerModel + ' · 到上限自动续写')
          ),
          h('button', { style: ui.modeCard(state.mode === 'self'), onClick: () => setMode('self'), disabled: busy },
            h('div', { style: { fontWeight: 650, marginBottom: 3 } }, (state.mode === 'self' ? '● ' : '○ ') + '主脑 → 自我迭代（同模型子代理）'),
            h('div', { style: { fontSize: 12, opacity: 0.78 } }, '用当前会话同一个模型派生 fresh 子代理来干活，不需要额外 worker 模型。'),
            h('div', { style: ui.muted, marginTop: 5 }, 'worker：继承主控当前 provider / model')
          )
        ),
        h('div', { style: ui.statRow },
          h('span', { style: ui.statChip }, '任务 ' + state.total),
          Object.keys(STATUS).map((k) => h('span', { key: k, style: ui.statChip }, STATUS[k].label + ' ' + (counts[k] || 0)))
        ),
        h('div', { style: { ...ui.sub, marginBottom: 8 } }, '任务看板（按更新时间倒序；数据来自 ' + state.root + '）'),
        tasks.length === 0
          ? h('div', { style: ui.muted }, '还没有任务卡。主控用 foreman_task_create 建卡后会出现。')
          : tasks.map((t) => h('div', { key: t.id, style: ui.task },
              h('div', { style: ui.taskHead },
                h(Badge, { status: t.status }),
                h('span', { style: ui.taskTitle }, t.title || t.id),
                h('span', { style: ui.small }, t.id)
              ),
              h('div', { style: { ...ui.small, marginTop: 3 } },
                'worker: ' + (t.worker || '—') + ' · 更新 ' + fmtTime(t.updatedAt) + (t.reportExists ? ' · 有回报文件' : '')
                + (t.isolation ? (' · 隔离分支 ' + t.isolation.branch + (t.isolation.mergedAt ? '（已合并）' : '')) : '')
                + (t.review ? (' · 评审 ' + t.review.verdict + (t.review.findings ? ('（' + t.review.findings + ' findings）') : '')) : '')
              ),
              (t.evidence || t.note) ? h('div', { style: ui.evidence }, t.evidence || t.note) : null
            )),
        h('div', { style: { ...ui.panel, marginTop: 14 } },
          h('div', { style: ui.panelHead },
            h('div', { style: ui.panelTitle }, '📜 产品迭代列表'),
            h('span', { style: ui.muted }, changelog.length
              ? ('显示 ' + updateList.length + ' / 共 ' + changelog.length + ' 条' + (showAllUpdates ? '（完整名单）' : '（最新 5 条）'))
              : '暂无记录')
          ),
          updateList.length === 0
            ? h('div', { style: ui.muted }, '还没有迭代记录。')
            : updateList.map((e) => h('div', { key: e.version || e.title, style: { padding: '7px 0', borderBottom: '1px solid var(--dsw-alias-border, rgba(128,128,128,.14))' } },
                h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { fontWeight: 650 } }, 'v' + (e.version || '?')),
                  e.date ? h('span', { style: ui.small }, e.date) : null,
                  e.title ? h('span', { style: { fontSize: 12.5 } }, e.title) : null,
                  e.commit ? h('span', { style: ui.small }, e.commit) : null
                ),
                Array.isArray(e.items) && e.items.length
                  ? h('ul', { style: { margin: '4px 0 0 18px', padding: 0, fontSize: 12, opacity: 0.82, lineHeight: 1.6 } },
                      e.items.map((it, i) => h('li', { key: i }, it)))
                  : null
              )),
          changelog.length > 5
            ? h('div', { style: ui.row },
                h('button', { style: ui.btn, onClick: () => setShowAllUpdates((v) => !v) },
                  showAllUpdates ? '收起，只看最新 5 条' : ('查看完整名单（' + changelog.length + ' 条）')))
            : null
        ),
        h('div', { style: { ...ui.muted, marginTop: 18, textAlign: 'center', lineHeight: 1.8 } },
          '制作者：',
          h('a', { href: 'https://space.bilibili.com/498677379', target: '_blank', rel: 'noreferrer', style: { color: 'inherit', fontWeight: 600 } }, '冥河老师145'),
          '（B站）',
          state.version ? (' · v' + state.version) : '',
          h('div', null, '跨会话通信已内置：foreman_send_message / foreman_list_peers，无需另装 dsh-agent-message')
        )
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'foreman', order: 35, label: () => '大肥鱼 · 自我迭代',
        }, ForemanPanel));
      },
    };
  },
});
