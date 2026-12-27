// dsh-foreman — 包工头插件（本地化 orchestrator–worker for DSH）
// 任务卡 + 验收门 + 成本表. Local-first; no network calls.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export const name = 'dsh-foreman';
export const inject = ['tools'];

const STATUSES = ['created', 'dispatched', 'reported', 'accepted', 'rejected', 'blocked'];

const OUTPUT = {
  schema: { type: 'object', properties: { ok: { type: 'boolean' }, text: { type: 'string' } }, required: ['ok', 'text'], additionalProperties: false },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
};

const ARR = { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] };

function toArr(v) {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/\r?\n/).map((s) => s.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean);
  return [];
}

function safeId(id) {
  const s = String(id ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,64}$/.test(s)) throw new Error('无效任务 id: ' + s);
  return s;
}

function newId() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return 'T' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '-' + crypto.randomBytes(2).toString('hex');
}

function renderCard(t) {
  const l = [];
  l.push('# 包工头任务卡 ' + t.id);
  l.push('');
  l.push('标题：' + t.title);
  l.push('状态：' + t.status + '　执行组：' + (t.worker || '（未指定）') + '　创建：' + t.createdAt);
  l.push('');
  l.push('## 目标（做什么；方法你定）');
  l.push(t.goal || '（未填）');
  l.push('');
  l.push('## 输入（只读这些路径）');
  if (t.inputs && t.inputs.length) for (const x of t.inputs) l.push('- ' + x); else l.push('- （无）');
  l.push('');
  l.push('## 交付物（写到磁盘 / 回报格式）');
  if (t.deliverables && t.deliverables.length) for (const x of t.deliverables) l.push('- ' + x); else l.push('- 回报摘要 + 证据文件路径');
  l.push('');
  l.push('## 验收线（全中才算过）');
  if (t.accept && t.accept.length) for (const x of t.accept) l.push('- [ ] ' + x); else l.push('- [ ] （未填 — 验收前必须补）');
  l.push('');
  l.push('## 预算 / 停手');
  l.push('- 预算：' + (t.budget || '未填'));
  if (t.stop && t.stop.length) for (const x of t.stop) l.push('- 停手：' + x);
  l.push('');
  l.push('## 执行组硬规则');
  l.push('- 一任务一卡：只做本卡，不跑题。');
  l.push('- 回报先写 ' + t.reportPath + '：结论、关键数字、证据文件路径、未解决项。');
  l.push('- 完成或被卡住，回一句摘要（不超过 10 行）。未过验收不得声称通过。');
  l.push('');
  l.push('## 验收记录');
  if (t.evidence) l.push('- 证据：' + t.evidence); else l.push('- （待验收）');
  if (t.note) l.push('- 备注：' + t.note);
  return l.join('\n');
}

function loadTask(root, id) {
  const f = path.join(root, 'tasks', safeId(id) + '.json');
  if (!fs.existsSync(f)) throw new Error('任务不存在: ' + id);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

function saveTask(root, t) {
  t.updatedAt = new Date().toISOString();
  const dir = path.join(root, 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  t.reportPath = path.join(dir, t.id + '.report.md');
  fs.writeFileSync(path.join(dir, t.id + '.json'), JSON.stringify(t, null, 1), 'utf8');
  fs.writeFileSync(path.join(dir, t.id + '.md'), renderCard(t), 'utf8');
}

function dayStr(now, tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch { return new Date(now).toISOString().slice(0, 10); }
}

function costReport(cfg, days) {
  const f = expandHome(cfg.usageFile || '~/.dsh/.dshw-usage.json');
  if (!fs.existsSync(f)) return { ok: false, text: '找不到 DSH 用量文件: ' + f };
  let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return { ok: false, text: '用量文件不是 JSON: ' + String(e.message || e) }; }
  const tz = cfg.timezone || 'Asia/Shanghai';
  const ev = Array.isArray(j.events) ? j.events : [];
  const now = Date.now();
  const cutoff = dayStr(new Date(now - days * 86400000), tz);
  const today = dayStr(new Date(now), tz);
  const by = new Map(); const byDay = new Map();
  for (const e of ev) {
    if (!e || !e.day || e.day < cutoff || e.day > today) continue;
    const k = e.day + '|' + (e.model || '?');
    const a = by.get(k) || { n: 0, tokens: 0, cost: 0 };
    a.n++; a.tokens += Number(e.tokens) || 0; a.cost += Number(e.cost) || 0; by.set(k, a);
    const d = byDay.get(e.day) || { n: 0, tokens: 0, cost: 0 };
    d.n++; d.tokens += Number(e.tokens) || 0; d.cost += Number(e.cost) || 0; byDay.set(e.day, d);
  }
  const l = [];
  l.push('DSH 云端用量（来源 .dshw-usage.json；本地 Qwen 调用不计费/不在表里）');
  l.push('窗口: ' + cutoff + ' → ' + today + ' (' + days + ' 天)');
  l.push('');
  l.push('日期 | 模型 | 调用 | tokens | 记账成本');
  const keys = [...by.keys()].sort();
  if (!keys.length) l.push('（窗口内无记录）');
  for (const k of keys) { const [d, m] = k.split('|'); const a = by.get(k); l.push(d + ' | ' + m + ' | ' + a.n + ' | ' + a.tokens + ' | ' + a.cost.toFixed(4)); }
  l.push('');
  let tcost = 0, ttok = 0, tn = 0;
  for (const [, a] of byDay) { tcost += a.cost; ttok += a.tokens; tn += a.n; }
  l.push('合计: ' + tn + ' 次调用 · ' + ttok + ' tokens · 记账成本 ' + tcost.toFixed(4));
  l.push('今日: 记账成本 ' + (byDay.get(today)?.cost ?? 0).toFixed(4) + ' · todayUsage=' + (j.todayUsage ?? '?') + ' · 余额=' + (j.lastBalance ?? '?'));
  l.push('注: 成本为 DSH 记账单位（不是本地电费）；本地 Qwen 的 token 量未计量。');
  return { ok: true, text: l.join('\n') };
}

function expandHome(p) {
  const s = String(p || '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}
export function apply(ctx, config = {}) {
  const cfg = config || {};
  const root = path.resolve(expandHome(cfg.root || '~/HarnessWork/foreman'));

  const defs = [
    {
      name: 'foreman_task_create',
      description: '包工头建一张任务卡（一任务一卡）：写清目标、输入路径、交付物、验收线、预算/停手。返回任务 id + 可直接发给执行组的整张卡。建完用 send_agent_message 把文本发给 Qwen4 执行组；验收用 foreman_task_update(status=accepted/rejected, evidence=...)。',
      parameters: { type: 'object', properties: {
        title: { type: 'string', description: '短标题' },
        goal: { type: 'string', description: '目标（做什么、为什么、边界；方法留给执行组）' },
        inputs: { ...ARR, description: '输入路径/事实，数组或换行字符串（只读）' },
        deliverables: { ...ARR, description: '交付物（文件路径、JSON 格式、回报行数）' },
        accept: { ...ARR, description: '验收线（可验证的数字/门禁，例如 gate28 28/28、真 needle ≥ 74.4）' },
        budget: { type: 'string', description: '预算/时间盒（例如 30 分钟/3 次尝试）' },
        stop: { ...ARR, description: '停手条件（撞到哪条线就停并回报）' },
        worker: { type: 'string', description: '执行组（默认 Qwen4-35B）' },
      }, required: ['title', 'goal'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const now = new Date().toISOString();
          const t = { id: newId(), title: String(args.title || '').trim(), goal: String(args.goal || '').trim(),
            inputs: toArr(args.inputs), deliverables: toArr(args.deliverables), accept: toArr(args.accept),
            budget: String(args.budget || ''), stop: toArr(args.stop), worker: String(args.worker || 'Qwen4-35B（本地 8083）'),
            status: 'created', createdAt: now, updatedAt: now, evidence: '', note: '', history: [{ at: now, status: 'created' }] };
          if (!t.title) throw new Error('title 不能为空');
          saveTask(root, t);
          return { ok: true, text: '已建任务卡 ' + t.id + '（' + path.join(root, 'tasks', t.id + '.md') + '）\n\n' + renderCard(t) + '\n\n→ 把以上整张卡通过 send_agent_message 发给执行组。' };
        } catch (e) { return { ok: false, text: 'foreman_task_create 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_task_list',
      description: '列出包工头的任务卡（id / 状态 / 标题 / 更新时间），可按状态过滤。状态: created, dispatched, reported, accepted, rejected, blocked。',
      parameters: { type: 'object', properties: {
        status: { type: 'string', description: '只列这个状态；省略或 all = 全部' },
        limit: { type: 'number', description: '最多列几条（默认 20）' },
      }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const dir = path.join(root, 'tasks');
          if (!fs.existsSync(dir)) return { ok: true, text: '还没有任务卡（' + dir + ' 不存在）。' };
          let ids = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
          const st = String(args.status || 'all').toLowerCase();
          const rows = [];
          for (const f of ids) { try { const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (st === 'all' || t.status === st) rows.push(t); } catch {} }
          rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
          const lim = Math.max(1, Math.min(100, Number(args.limit) || 20));
          const l = ['任务卡（' + (st === 'all' ? '全部' : st) + '）共 ' + rows.length + ' 条' + (rows.length > lim ? '，显示前 ' + lim : '')];
          for (const t of rows.slice(0, lim)) l.push('- ' + t.id + ' [' + t.status + '] ' + t.title + ' — ' + (t.updatedAt || ''));
          return { ok: true, text: l.join('\n') };
        } catch (e) { return { ok: false, text: 'foreman_task_list 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_task_get',
      description: '读一张任务卡的完整内容（含验收记录）。也可看该任务的回报文件 .report.md 是否存在。',
      parameters: { type: 'object', properties: { id: { type: 'string', description: '任务 id，如 T20261228-0100-ab12' } }, required: ['id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const t = loadTask(root, args.id);
          let extra = '';
          if (t.reportPath && fs.existsSync(t.reportPath)) extra = '\n\n---\n回报文件 ' + t.reportPath + ' 存在（' + fs.statSync(t.reportPath).size + ' B）；要看就先 read 它。';
          return { ok: true, text: renderCard(t) + extra };
        } catch (e) { return { ok: false, text: 'foreman_task_get 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_task_update',
      description: '更新任务卡状态/验收记录。派活后设 dispatched；执行组回报后设 reported（可带 report 文本，写入 .report.md）；验收通过设 accepted（必须给 evidence）；不过设 rejected（必须给 evidence/note 说明哪条没过）。',
      parameters: { type: 'object', properties: {
        id: { type: 'string', description: '任务 id' },
        status: { type: 'string', enum: STATUSES, description: '新状态' },
        evidence: { type: 'string', description: '验收证据：数字/结果文件路径/原文引用（accepted 必填）' },
        note: { type: 'string', description: '备注/退回理由' },
        report: { type: 'string', description: '执行组回报正文（可选；会写入 tasks/<id>.report.md）' },
      }, required: ['id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const t = loadTask(root, args.id);
          const now = new Date().toISOString();
          if (args.status) { if (!STATUSES.includes(args.status)) throw new Error('未知状态: ' + args.status); t.status = args.status; }
          if (args.evidence !== undefined) t.evidence = String(args.evidence);
          if (args.note !== undefined) t.note = String(args.note);
          if (args.report !== undefined) { if (!t.reportPath) t.reportPath = path.join(root, 'tasks', t.id + '.report.md'); fs.writeFileSync(t.reportPath, String(args.report), 'utf8'); if (!args.status) t.status = 'reported'; }
          if (t.status === 'accepted' && !String(t.evidence || '').trim()) throw new Error('验收门: accepted 必须提供非空 evidence（真实数字/证据路径）');
          if (t.status === 'rejected' && !String(t.evidence || t.note || '').trim()) throw new Error('退回必须给 evidence 或 note：哪条验收线没过');
          (t.history ||= []).push({ at: now, status: t.status, evidence: args.evidence || undefined, note: args.note || undefined });
          saveTask(root, t);
          return { ok: true, text: '已更新 ' + t.id + ' → [' + t.status + ']\n证据: ' + (t.evidence || '（无）') + '\n备注: ' + (t.note || '（无）') + '\n文件: ' + path.join(root, 'tasks', t.id + '.md') };
        } catch (e) { return { ok: false, text: 'foreman_task_update 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_cost',
      description: '看 DSH 云端用量/记账成本（来自 .dshw-usage.json 的 events）按天×模型的表 + 合计 + 今日 + 余额；用于「省 API 费」的成本表。本地 Qwen 调用不计费、不在表里。',
      parameters: { type: 'object', properties: { days: { type: 'number', description: '回看天数（默认 7）' } }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) { try { return costReport(cfg, Math.max(1, Math.min(90, Number(args.days) || 7))); } catch (e) { return { ok: false, text: 'foreman_cost 失败: ' + String(e.message || e) }; } },
    },
  ];

  for (const def of defs) {
    try {
      ctx.effect(() => ctx.tools.register(def), 'foreman tool: ' + def.name);
    } catch (e) {
      try { ctx.logger?.warn?.('foreman tool skipped: ' + def.name + ': ' + String(e?.message || e)); } catch {}
    }
  }
}
