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
      btn: { border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: 8, padding: '4px 11px', cursor: 'pointer', font: 'inherit', fontSize: 12.5 },
      btnPrimary: { border: '1px solid var(--dsw-alias-accent, #4f8ef7)', background: 'var(--dsw-alias-bg-accent-subtle, rgba(79,142,247,.12))', color: 'inherit', borderRadius: 8, padding: '4px 11px', cursor: 'pointer', font: 'inherit', fontSize: 12.5, fontWeight: 600 },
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
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState('');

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

      async function patchSettings(patch) {
        if (busy) return;
        setBusy(true); setErr('');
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

      if (!state) {
        return h('div', { style: ui.wrap },
          h('div', { style: ui.head }, h('div', { style: ui.title }, '大肥鱼 · 自我迭代')),
          err ? h('div', { style: ui.err }, err) : h('div', { style: ui.muted }, '读取任务看板中…'));
      }

      const counts = state.counts || {};
      const tasks = state.tasks || [];
      return h('div', { style: ui.wrap },
        h('div', { style: ui.head },
          h('div', { style: ui.title }, '大肥鱼 · 自我迭代'),
          h('span', { style: ui.muted }, state.enabled ? '运行中' : '已停止'),
          h('span', { style: ui.muted }, state.mode === 'self' ? '· 同模型子代理' : '· 千问执行组'),
          h('button', {
            onClick: load, disabled: busy,
            style: { marginLeft: 'auto', border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: 7, padding: '3px 10px', cursor: 'pointer' },
          }, '刷新')
        ),
        h('div', { style: ui.sub }, '大肥鱼（主脑 / 当前会话模型）负责建卡、派活、验收；执行组有两种形态：指挥千问，或指挥同一个大肥鱼模型的子代理。'),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 } },
          h('button', {
            style: state.enabled ? ui.btn : ui.btnPrimary,
            onClick: () => patchSettings({ enabled: !state.enabled }), disabled: busy,
          }, state.enabled ? '⏸ 停止插件' : '▶ 启用插件'),
          h('button', {
            style: ui.btn,
            onClick: () => patchSettings({ autoContinue: !state.autoContinue }), disabled: busy,
          }, '自动续写：' + (state.autoContinue ? '开' : '关')),
          h('span', { style: ui.muted }, state.enabled
            ? ('插件已启用' + (state.mode === 'qwen' && state.autoContinue ? '；千问 worker 输出到上限会自动续写（≤' + state.maxContinuations + ' 次）' : '；当前不会自动续写'))
            : '插件已停止：自动续写与自动唤醒已暂停，派活被拒绝')
        ),
        err ? h('div', { style: ui.err }, err) : null,
        h('div', { style: ui.grid },
          h('button', { style: ui.modeCard(state.mode === 'qwen'), onClick: () => setMode('qwen'), disabled: busy },
            h('div', { style: { fontWeight: 650, marginBottom: 3 } }, (state.mode === 'qwen' ? '● ' : '○ ') + '主脑 → 千问执行组'),
            h('div', { style: { fontSize: 12, opacity: 0.78 } }, '大肥鱼/主脑指挥本地千问干活。'),
            h('div', { style: ui.muted, marginTop: 5 }, 'worker：' + state.workerProvider + ' / ' + state.workerModel + ' · 到上限自动续写')
          ),
          h('button', { style: ui.modeCard(state.mode === 'self'), onClick: () => setMode('self'), disabled: busy },
            h('div', { style: { fontWeight: 650, marginBottom: 3 } }, (state.mode === 'self' ? '● ' : '○ ') + '主脑 → 自我迭代'),
            h('div', { style: { fontSize: 12, opacity: 0.78 } }, '同一个主脑模型派生 fresh 子代理来干活，不需要本地千问。'),
            h('div', { style: ui.muted, marginTop: 5 }, 'worker：继承主控当前 provider / model · 无需千问')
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
              ),
              (t.evidence || t.note) ? h('div', { style: ui.evidence }, t.evidence || t.note) : null
            ))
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
