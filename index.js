// BigFatFish Self-Iterate（大肥鱼 · 自我迭代）— local orchestrator–worker plugin for DSH
// 任务卡 + 验收门 + 成本表. Local-first; no network calls.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const name = 'bigfatfish-self-iterate';
export const inject = ['tools'];

const HERE = path.dirname(fileURLToPath(import.meta.url));
let PKG_META = {};
try { PKG_META = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')) || {}; } catch {}
function readChangelog() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(HERE, 'changelog.json'), 'utf8'));
    return Array.isArray(j) ? j : (Array.isArray(j.entries) ? j.entries : []);
  } catch { return []; }
}

// --- git helpers for per-task write isolation (worktree/branch) + independent review/merge gates ---
function gitRun(cwd, args, timeout = 60000) {
  try {
    const r = spawnSync('git', ['-C', String(cwd), ...args], { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
    return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error ? String(r.error.message || r.error) : '' };
  } catch (e) { return { ok: false, status: -1, stdout: '', stderr: '', error: String(e?.message || e) }; }
}
function gitHead(cwd, ref = 'HEAD') { const r = gitRun(cwd, ['rev-parse', '--verify', ref]); return r.ok ? r.stdout.trim() : ''; }
function gitBranch(cwd) { const r = gitRun(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']); return r.ok ? r.stdout.trim() : ''; }
function gitClean(cwd) { const r = gitRun(cwd, ['status', '--porcelain']); return r.ok && !r.stdout.trim(); }
function rewriteRepoPaths(text, repo, wt) {
  let out = String(text || '');
  const variants = new Set([repo, repo.replace(/\\/g, '/'), repo.replace(/\//g, '\\')]);
  for (const v of variants) { if (v) out = out.split(v).join(wt); }
  return out;
}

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

function renderCard(t, goal) {
  const l = [];
  l.push('# 大肥鱼任务卡 ' + t.id);
  l.push('');
  l.push('标题：' + t.title);
  l.push('状态：' + t.status + '　执行组：' + (t.worker || '（未指定）') + '　创建：' + t.createdAt);
  const g = goal && typeof goal === 'object' ? goal : null;
  if (g && (String(g.text || '').trim() || String(g.deadline || '').trim() || String(g.accept || '').trim())) {
    l.push('');
    l.push('## 自我迭代总目标');
    if (String(g.text || '').trim()) l.push(String(g.text).trim());
    if (String(g.deadline || '').trim()) l.push('- 目标期限：' + String(g.deadline).trim());
    if (String(g.accept || '').trim()) l.push('- 达成标准：' + String(g.accept).trim());
  }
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

function saveTask(root, t, goal) {
  t.updatedAt = new Date().toISOString();
  const dir = path.join(root, 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  t.reportPath = path.join(dir, t.id + '.report.md');
  fs.writeFileSync(path.join(dir, t.id + '.json'), JSON.stringify(t, null, 1), 'utf8');
  fs.writeFileSync(path.join(dir, t.id + '.md'), renderCard(t, goal), 'utf8');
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
  l.push('DSH 云端用量（来源 .dshw-usage.json；本地 Qwen 见下半）');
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
  l.push('注: 成本为 DSH 记账单位（不是本地电费）；本地 Qwen 计量见下半。');
  return { ok: true, text: l.join('\n') };
}

function expandHome(p) {
  const s = String(p || '');
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}
const LOCAL_PROVIDERS = new Set(['local', 'qwen4-local']);

function walkZstd(dir, out, depth) {
  if (depth > 3) return;
  let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of es) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkZstd(p, out, depth + 1);
    else if (e.name.startsWith('session.') && e.name.endsWith('.zstd')) out.push(p);
  }
}

function fmtM(x) { return (Number(x) / 1e6).toFixed(2) + 'M'; }

// 本地 Qwen token 计量：汇总 DSH session 日志里 assistant/message 的 usage（provider = local / qwen4-local）。
// 返回 { text, totalTokens, savings }。缓存按 (mtimeMs,size) 存在 <foreman root>/usage-cache.json。
function scanLocalUsage(cfg, days, cacheDir) {
  const sessionsRoot = expandHome(cfg.sessionsRoot || '~/.dsh/sessions');
  const tz = cfg.timezone || 'Asia/Shanghai';
  const now = Date.now();
  const cutoff = dayStr(new Date(now - days * 86400000), tz);
  const today = dayStr(new Date(now), tz);
  if (!fs.existsSync(sessionsRoot)) return { text: '找不到 session 日志目录: ' + sessionsRoot, totalTokens: 0, savings: 0 };
  const t0 = Date.now();
  const files = []; walkZstd(sessionsRoot, files, 0);
  const cacheFile = path.join(cacheDir, 'usage-cache.json');
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = {}; }
  let changed = false, errors = 0;
  for (const f of files) {
    let st; try { st = fs.statSync(f); } catch { continue; }
    const c = cache[f];
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) continue;
    try {
      const txt = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');
      const daysMap = {};
      for (const line of txt.split('\n')) {
        if (line.indexOf('assistant/message') < 0 || line.indexOf('"usage"') < 0) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        const src = j.data?.message?.source || {};
        if (!LOCAL_PROVIDERS.has(src.provider)) continue;
        const u = j.data?.usage; if (!u || !j.time) continue;
        const day = dayStr(new Date(j.time), tz);
        const rec = daysMap[day] || (daysMap[day] = [0, 0, 0, 0, 0]);
        const inp = Number(u.inputTokens) || 0, out = Number(u.outputTokens) || 0;
        const cacheRead = (u.cacheReadTokens != null) ? Number(u.cacheReadTokens) : Math.max(0, (Number(u.totalTokens) || 0) - inp - out);
        const total = Number(u.totalTokens) || (inp + out + cacheRead);
        rec[0]++; rec[1] += inp; rec[2] += cacheRead; rec[3] += out; rec[4] += total;
      }
      cache[f] = { mtimeMs: st.mtimeMs, size: st.size, days: daysMap }; changed = true;
    } catch { errors++; }
  }
  if (changed) { try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch {} }
  const byDay = new Map();
  for (const f of files) {
    const dm = cache[f]?.days || {};
    for (const day in dm) { if (day < cutoff || day > today) continue; const r = dm[day]; const a = byDay.get(day) || [0, 0, 0, 0, 0]; for (let i = 0; i < 5; i++) a[i] += r[i]; byDay.set(day, a); }
  }
  // 同期云端 deepseek-flash 的实测均价（DSH 记账成本 / tokens）→ 粗估省下多少
  let rate = 0, cloudCost = 0, cloudTok = 0;
  try {
    const uj = JSON.parse(fs.readFileSync(expandHome(cfg.usageFile || '~/.dsh/.dshw-usage.json'), 'utf8'));
    for (const e of (uj.events || [])) { if (e.day >= cutoff && e.day <= today && /flash/i.test(e.model || '')) { cloudCost += Number(e.cost) || 0; cloudTok += Number(e.tokens) || 0; } }
    if (cloudTok > 0) rate = cloudCost / cloudTok;
  } catch {}
  const l = ['本地 Qwen 用量（DSH session usage；provider local/qwen4-local；含缓存读）'];
  l.push('日期 | 调用 | 新输入 | 缓存读 | 输出 | 合计 | 粗估省');
  const keys = [...byDay.keys()].sort();
  if (!keys.length) l.push('（窗口内无本地 usage 记录）');
  let tot = [0, 0, 0, 0, 0];
  for (const d of keys) { const r = byDay.get(d); for (let i = 0; i < 5; i++) tot[i] += r[i]; l.push(d + ' | ' + r[0] + ' | ' + fmtM(r[1]) + ' | ' + fmtM(r[2]) + ' | ' + fmtM(r[3]) + ' | ' + fmtM(r[4]) + ' | ' + (rate ? (r[4] * rate).toFixed(2) : '?')); }
  if (keys.length) {
    l.push('本地合计: ' + tot[0] + ' 次 · 新输入 ' + fmtM(tot[1]) + ' · 缓存读 ' + fmtM(tot[2]) + ' · 输出 ' + fmtM(tot[3]) + ' · 合计 ' + fmtM(tot[4]) + ' tokens');
    if (rate) l.push('粗估省下 ' + (tot[4] * rate).toFixed(2) + ' 记账单位：按同期云端 deepseek-flash 均价 ' + (rate * 1e6).toFixed(4) + '/1M tokens × ' + fmtM(tot[4]) + '。是粗估（不分输入/输出/缓存价差）；本地本身无现金账单。');
    else l.push('没有同期云端 deepseek-flash 记录，无法估省下多少。');
  }
  l.push('（扫 ' + files.length + ' 个 session 文件 / ' + ((Date.now() - t0) / 1000).toFixed(1) + 's；解析失败 ' + errors + '；缓存 ' + cacheFile + '）');
  return { text: l.join('\n'), totalTokens: tot[4], savings: rate ? tot[4] * rate : 0, rate, days: keys.length };
}

function pickWorkspace(list, want, leadId) {
  const norm = (v) => path.resolve(String(v || '').replace(/\//g, '\\')).toLowerCase();
  const w = norm(want);
  let x = list.find((v) => v && v.path && norm(v.path) === w);
  if (!x) x = list.find((v) => v && String(v.title || '').toLowerCase() === path.basename(w));
  if (!x && leadId) x = list.find((v) => v && Array.isArray(v.sessionIds) && v.sessionIds.includes(leadId));
  return x;
}

export function apply(ctx, config = {}) {
  const cfg = config || {};
  const root = path.resolve(expandHome(cfg.root || '~/HarnessWork/foreman'));
  const spawned = new Map();
  const spawnedModes = new Map();

  // --- self-iteration goal: persistent north star injected into cards, worker prompts and auto-wake ---
  const goalFile = path.join(root, 'goal.json');
  function readGoal() {
    try {
      const j = JSON.parse(fs.readFileSync(goalFile, 'utf8')) || {};
      return { text: String(j.text || ''), deadline: String(j.deadline || ''), accept: String(j.accept || ''), updatedAt: String(j.updatedAt || '') };
    } catch { return { text: '', deadline: '', accept: '', updatedAt: '' }; }
  }
  function writeGoal(patch) {
    const cur = readGoal();
    const p = patch && typeof patch === 'object' ? patch : {};
    const g = {
      text: p.text != null ? String(p.text).slice(0, 4000) : cur.text,
      deadline: p.deadline != null ? String(p.deadline).slice(0, 160) : cur.deadline,
      accept: p.accept != null ? String(p.accept).slice(0, 3000) : cur.accept,
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(goalFile, JSON.stringify(g, null, 2) + '\n', 'utf8');
    return g;
  }
  function goalBlock() {
    const g = readGoal();
    if (!String(g.text || '').trim() && !String(g.deadline || '').trim() && !String(g.accept || '').trim()) return '';
    const l = ['【大肥鱼自我迭代总目标】'];
    if (String(g.text || '').trim()) l.push(String(g.text).trim());
    if (String(g.deadline || '').trim()) l.push('目标期限：' + String(g.deadline).trim());
    if (String(g.accept || '').trim()) l.push('达成标准：' + String(g.accept).trim());
    return l.join('\n');
  }

  // --- structured self-iteration plan: task-breakdown DAG + hard gates + auto-advance ---
  const planFile = path.join(root, 'plan.json');
  function readPlan() {
    try { const j = JSON.parse(fs.readFileSync(planFile, 'utf8')); if (j && Array.isArray(j.items)) return j; } catch {}
    return null;
  }
  function savePlan(p) {
    p.updatedAt = new Date().toISOString();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(planFile, JSON.stringify(p, null, 2) + '\n', 'utf8');
    return p;
  }
  function planItemStatus(plan, id) { const it = plan.items.find((x) => x.id === id); return it ? it.status : 'missing'; }
  function planReadyItems(plan) {
    return plan.items.filter((it) => it.status === 'pending' && (it.dependsOn || []).every((d) => planItemStatus(plan, d) === 'done'));
  }
  function planProgress(plan) {
    const total = plan.items.length;
    const done = plan.items.filter((x) => x.status === 'done').length;
    const active = plan.items.find((x) => x.status === 'in_progress' && x.taskId);
    const ready = planReadyItems(plan);
    return { total, done, activeItemId: active ? active.id : '', activeTaskId: active ? active.taskId : '', nextReadyId: ready.length ? ready[0].id : '' };
  }
  function planView(plan) {
    if (!plan) return null;
    const readyIds = new Set(planReadyItems(plan).map((x) => x.id));
    return {
      id: plan.id, title: plan.title || '', goal: plan.goal || '', status: plan.status || 'active',
      enforce: plan.enforce !== false, autoAdvance: plan.autoAdvance !== false,
      repo: plan.repo || '', isolate: !!plan.isolate, requiresReview: !!plan.requiresReview,
      progress: planProgress(plan),
      items: plan.items.map((it) => ({
        id: it.id, title: it.title || '', description: it.description || '', accept: it.accept || [], budget: it.budget || '',
        dependsOn: it.dependsOn || [], status: it.status || 'pending', taskId: it.taskId || '', evidence: it.evidence || '', note: it.note || '',
        ready: readyIds.has(it.id), updatedAt: it.updatedAt || '',
      })),
    };
  }
  function renderPlan(plan) {
    if (!plan) return '（还没有自我迭代计划）';
    const pg = planProgress(plan);
    const l = ['自我迭代计划 ' + plan.id + (plan.title ? ' · ' + plan.title : ''),
      '状态: ' + (plan.status || 'active') + ' · 进度 ' + pg.done + '/' + pg.total + ' · enforce=' + (plan.enforce !== false) + ' · autoAdvance=' + (plan.autoAdvance !== false)];
    if (plan.goal) l.push('目标: ' + String(plan.goal).slice(0, 600));
    const ready = new Set(planReadyItems(plan).map((x) => x.id));
    for (const it of plan.items) {
      const badge = it.status === 'done' ? '✓' : it.status === 'in_progress' ? '▶' : it.status === 'blocked' ? '⛔' : (ready.has(it.id) ? '○ ready' : '○');
      l.push('- ' + badge + ' ' + it.id + ' ' + (it.title || '') + ' | status=' + (it.status || 'pending') + (it.dependsOn && it.dependsOn.length ? (' | depends=' + it.dependsOn.join(',')) : '') + (it.taskId ? (' | task=' + it.taskId) : ''));
      if (it.note) l.push('    note: ' + String(it.note).slice(0, 240));
    }
    if (pg.activeTaskId) l.push('当前进行中任务卡: ' + pg.activeTaskId);
    else if (pg.nextReadyId) l.push('下一可执行项: ' + pg.nextReadyId + '（用 foreman_plan_next 生成任务卡）');
    else if (pg.done === pg.total) l.push('全部计划项已完成。');
    return l.join('\n');
  }
  function createTaskFromPlanItem(plan, item) {
    const now = new Date().toISOString();
    const t = {
      id: newId(), title: String(item.title || '').trim() || ('计划项 ' + item.id),
      goal: String(item.description || item.title || '').trim() || ('完成计划项 ' + item.id),
      inputs: toArr(item.inputs), deliverables: toArr(item.deliverables), accept: toArr(item.accept),
      budget: String(item.budget || ''), stop: toArr(item.stop), worker: 'Worker（计划项 ' + item.id + '）',
      status: 'created', createdAt: now, updatedAt: now, evidence: '', note: '', planId: plan.id, planItemId: item.id,
      repo: plan.repo || '', isolate: !!plan.isolate, requiresReview: !!plan.requiresReview, autoMerge: !!plan.autoMerge,
      history: [{ at: now, status: 'created', note: 'from plan ' + plan.id + ' item ' + item.id }],
    };
    saveTask(root, t, readGoal());
    return t;
  }
  function applyPlanAfterTaskUpdate(t, prevStatus) {
    const plan = readPlan();
    if (!plan || !t.planId || !t.planItemId || plan.id !== t.planId) return null;
    const item = plan.items.find((x) => x.id === t.planItemId);
    if (!item) return null;
    let changed = false; const now = new Date().toISOString();
    if (t.status === 'accepted' && item.status !== 'done') {
      item.status = 'done'; item.evidence = String(t.evidence || '').slice(0, 2000); item.updatedAt = now; changed = true;
    } else if (t.status === 'rejected' && prevStatus !== 'rejected') {
      item.status = 'pending'; item.taskId = ''; item.note = 'rejected: ' + String(t.evidence || t.note || '').slice(0, 500); item.updatedAt = now; changed = true;
    } else if (t.status === 'blocked' && item.status !== 'blocked') {
      item.status = 'blocked'; item.note = String(t.evidence || t.note || '').slice(0, 500); item.updatedAt = now; changed = true;
    } else if ((t.status === 'dispatched' || t.status === 'reported') && item.status === 'pending') {
      item.status = 'in_progress'; item.taskId = t.id; item.updatedAt = now; changed = true;
    }
    if (changed) savePlan(plan);
    let adv = null;
    if (t.status === 'accepted' && prevStatus !== 'accepted') {
      if (plan.items.every((x) => x.status === 'done')) {
        plan.status = 'done'; savePlan(plan); adv = { allDone: true };
      } else if (plan.autoAdvance !== false) {
        const activeItem = plan.items.find((x) => x.status === 'in_progress' && x.taskId && x.id !== item.id);
        if (activeItem) adv = { reason: 'active', activeTaskId: activeItem.taskId };
        else {
          const ready = planReadyItems(plan);
          if (ready.length) {
            const nx = ready[0];
            const nt = createTaskFromPlanItem(plan, nx);
            nx.taskId = nt.id; nx.status = 'in_progress'; nx.updatedAt = now; savePlan(plan);
            adv = { nextTask: nt, item: nx };
          } else adv = { stuck: true, reason: plan.items.some((x) => x.status === 'blocked') ? 'blocked' : 'no-ready' };
        }
      } else adv = { reason: 'autoAdvance-off' };
    }
    return { plan, adv };
  }
  function planNoteOf(res) {
    if (!res || !res.adv) return '';
    const pg = planProgress(res.plan);
    const pr = '（进度 ' + pg.done + '/' + pg.total + '）';
    if (res.adv.nextTask) return '\n【计划自动推进】' + pr + ' 已自动生成下一项任务卡 ' + res.adv.nextTask.id + '（计划项 ' + res.adv.item.id + ' · ' + res.adv.item.title + '），请用 foreman_spawn_worker 派活。';
    if (res.adv.allDone) return '\n【计划完成】' + pr + ' 全部计划项已完成。';
    if (res.adv.stuck) return '\n【计划提示】' + pr + ' 没有可执行的下一项（' + (res.adv.reason === 'blocked' ? '有 blocked 项需处理' : '无 ready 项') + '）。';
    if (res.adv.reason === 'active') return '\n【计划提示】' + pr + ' 有其它进行中任务卡 ' + (res.adv.activeTaskId || '') + '，未自动生成下一张。';
    return '';
  }
  function callerIsWorker(exec) {
    const id = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
    return !!(id && spawned.has(id));
  }

  // --- executor mode: qwen = 主脑指挥本地千问; self = 主脑指挥同模型子代理（自我迭代） ---
  const MODES = ['qwen', 'self'];
  const DEFAULT_CONTINUE_PROMPT = '上一轮回答因达到输出 token 上限被截断。请立即从中断处继续：紧接着已输出内容的最后一个字符继续写，不要重复已经输出的内容，不要重新开头、复述前文或总结。如果刚才正在写文件或代码，直接在断点续写或继续调用工具，直到当前任务真正完成。';
  const settingsFile = path.join(root, 'settings.json');
  function readMode() {
    try {
      const j = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (MODES.includes(j.mode)) return j.mode;
    } catch {}
    return cfg.defaultMode === 'self' ? 'self' : 'qwen';
  }
  function writeMode(mode) {
    if (!MODES.includes(mode)) throw new Error('mode 必须是 qwen 或 self');
    let j = {};
    try { j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch {}
    j.mode = mode; j.updatedAt = new Date().toISOString();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(j, null, 2) + '\n', 'utf8');
    return mode;
  }
  function readSettings() {
    let j = {};
    try { j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch {}
    const mode = MODES.includes(j.mode) ? j.mode : (cfg.defaultMode === 'self' ? 'self' : 'qwen');
    const enabled = j.enabled !== false;
    const autoContinue = j.autoContinue !== false;
    const mc = Number(j.maxContinuations != null ? j.maxContinuations : (cfg.maxContinuations != null ? cfg.maxContinuations : 8));
    const maxContinuations = Number.isInteger(mc) && mc >= 1 && mc <= 50 ? mc : 8;
    const cp = typeof j.continuePrompt === 'string' && j.continuePrompt.trim()
      ? j.continuePrompt : (typeof cfg.continuePrompt === 'string' && cfg.continuePrompt.trim() ? cfg.continuePrompt : DEFAULT_CONTINUE_PROMPT);
    const wp = (j.workerProvider != null && String(j.workerProvider).trim()) ? String(j.workerProvider).trim() : String(cfg.workerProvider || 'qwen4-local');
    const wm = (j.workerModel != null && String(j.workerModel).trim()) ? String(j.workerModel).trim() : String(cfg.workerModel || 'kvmem-polystrata-qwen4');
    // v0.9.3: wakeup / inter-session message coalescing. When the target session is busy, queued
    // messages are merged into ONE followup (one new turn) instead of piling up N turns.
    const wakeupMerge = (j.wakeupMerge != null ? j.wakeupMerge !== false : (cfg.wakeupMerge !== false));
    const wt = Number(j.wakeupMergeThreshold != null ? j.wakeupMergeThreshold : (cfg.wakeupMergeThreshold != null ? cfg.wakeupMergeThreshold : 2));
    const wakeupMergeThreshold = Number.isInteger(wt) && wt >= 1 && wt <= 20 ? wt : 2;
    const ww = Number(j.wakeupMergeWindowMs != null ? j.wakeupMergeWindowMs : (cfg.wakeupMergeWindowMs != null ? cfg.wakeupMergeWindowMs : 800));
    const wakeupMergeWindowMs = Number.isFinite(ww) && ww >= 0 && ww <= 30000 ? Math.floor(ww) : 800;
    // v0.9.4: auto-loop / stall driver (inspired by opencode-persistent-mode monitor + ralph-loop state file):
    // if the pipeline stalls (plan done, task card created but not dispatched, task reported but not reviewed)
    // wake the lead automatically after a grace period. One nudge per state key; capped per goal.
    const autoLoop = (j.autoLoop != null ? j.autoLoop !== false : (cfg.autoLoop !== false));
    const ali = Number(j.autoLoopIntervalMs != null ? j.autoLoopIntervalMs : (cfg.autoLoopIntervalMs != null ? cfg.autoLoopIntervalMs : 15000));
    const autoLoopIntervalMs = Number.isFinite(ali) && ali >= 100 && ali <= 3600000 ? Math.floor(ali) : 15000;
    const alg = Number(j.autoLoopGraceMs != null ? j.autoLoopGraceMs : (cfg.autoLoopGraceMs != null ? cfg.autoLoopGraceMs : 20000));
    const autoLoopGraceMs = Number.isFinite(alg) && alg >= 0 && alg <= 600000 ? Math.floor(alg) : 20000;
    const alm = Number(j.autoLoopMaxContinues != null ? j.autoLoopMaxContinues : (cfg.autoLoopMaxContinues != null ? cfg.autoLoopMaxContinues : 50));
    const autoLoopMaxContinues = Number.isInteger(alm) && alm >= 1 && alm <= 2000 ? alm : 50;
    // v0.9.5: token guard — minimum gap between auto-loop nudges (each nudge is a full-context lead turn)
    const alc = Number(j.autoLoopCooldownMs != null ? j.autoLoopCooldownMs : (cfg.autoLoopCooldownMs != null ? cfg.autoLoopCooldownMs : 60000));
    const autoLoopCooldownMs = Number.isFinite(alc) && alc >= 0 && alc <= 3600000 ? Math.floor(alc) : 60000;
    // v0.9.6 token saver: auto-loop starts a FRESH lightweight 大肥鱼 lead session (same model, tiny context, Ralph-style
    // state-in-files) instead of waking the ever-growing main chat; reviews default to the free gateway worker model.
    const loopLeadMode = (j.loopLeadMode === 'session' || cfg.loopLeadMode === 'session') ? 'session' : 'lightweight';
    const alr = Number(j.autoLoopRepeatMs != null ? j.autoLoopRepeatMs : (cfg.autoLoopRepeatMs != null ? cfg.autoLoopRepeatMs : 600000));
    const autoLoopRepeatMs = Number.isFinite(alr) && alr >= 0 && alr <= 86400000 ? Math.floor(alr) : 600000;
    // v0.9.7: guard against "out of balance -> N lightweight lead sessions".
    // A live lightweight lead is REUSED for later nudges; a failed one backs off, and at most
    // autoLoopMaxLeadSessions lead sessions are created per goal (reset on goal change / autoLoop off->on).
    const aml = Number(j.autoLoopMaxLeadSessions != null ? j.autoLoopMaxLeadSessions : (cfg.autoLoopMaxLeadSessions != null ? cfg.autoLoopMaxLeadSessions : 2));
    const autoLoopMaxLeadSessions = Number.isInteger(aml) && aml >= 1 && aml <= 20 ? aml : 2;
    const alb = Number(j.autoLoopLeadBackoffMs != null ? j.autoLoopLeadBackoffMs : (cfg.autoLoopLeadBackoffMs != null ? cfg.autoLoopLeadBackoffMs : 900000));
    const autoLoopLeadBackoffMs = Number.isFinite(alb) && alb >= 1000 && alb <= 3600000 ? Math.floor(alb) : 900000;
    const reviewViaWorker = (j.reviewViaWorker != null ? j.reviewViaWorker !== false : (cfg.reviewViaWorker !== false));
    const reviewProvider = (j.reviewProvider != null && String(j.reviewProvider).trim()) ? String(j.reviewProvider).trim() : (typeof cfg.reviewProvider === 'string' && cfg.reviewProvider.trim() ? cfg.reviewProvider.trim() : '');
    const reviewModel = (j.reviewModel != null && String(j.reviewModel).trim()) ? String(j.reviewModel).trim() : (typeof cfg.reviewModel === 'string' && cfg.reviewModel.trim() ? cfg.reviewModel.trim() : '');
    const autoArchiveWorker = (j.autoArchiveWorker != null ? j.autoArchiveWorker !== false : (cfg.autoArchiveWorker !== false));
    return { mode, enabled, autoContinue, maxContinuations, continuePrompt: cp, workerProvider: wp, workerModel: wm, wakeupMerge, wakeupMergeThreshold, wakeupMergeWindowMs, autoLoop, autoLoopIntervalMs, autoLoopGraceMs, autoLoopMaxContinues, autoLoopCooldownMs, autoLoopRepeatMs, loopLeadMode, reviewViaWorker, reviewProvider, reviewModel, autoLoopMaxLeadSessions, autoLoopLeadBackoffMs, autoArchiveWorker };
  }
  function readEnabled() { return readSettings().enabled; }
  async function writeSettings(patch) {
    let j = {};
    try { j = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch {}
    const p = patch && typeof patch === 'object' ? patch : {};
    if (p.mode != null) {
      if (!MODES.includes(String(p.mode))) throw new Error('mode 必须是 qwen 或 self');
      j.mode = String(p.mode);
    }
    if (p.enabled != null) j.enabled = !!p.enabled;
    if (p.autoContinue != null) j.autoContinue = !!p.autoContinue;
    if (p.maxContinuations != null) {
      const n = Number(p.maxContinuations);
      if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('maxContinuations 必须是 1-50 的整数');
      j.maxContinuations = n;
    }
    if (typeof p.continuePrompt === 'string' && p.continuePrompt.trim()) j.continuePrompt = p.continuePrompt.slice(0, 2000);
    if (p.workerProvider != null || p.workerModel != null) {
      const wp = String(p.workerProvider ?? '').trim();
      const wm = String(p.workerModel ?? '').trim();
      if (!wp || !wm) throw new Error('workerProvider 与 workerModel 必须同时给出且非空');
      if (wp.length > 200 || wm.length > 200) throw new Error('workerProvider / workerModel 过长');
      j.workerProvider = wp; j.workerModel = wm;
    }
    if (p.wakeupMerge != null) j.wakeupMerge = !!p.wakeupMerge;
    if (p.wakeupMergeThreshold != null) {
      const n = Number(p.wakeupMergeThreshold);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error('wakeupMergeThreshold 必须是 1-20 的整数');
      j.wakeupMergeThreshold = n;
    }
    if (p.wakeupMergeWindowMs != null) {
      const n = Number(p.wakeupMergeWindowMs);
      if (!Number.isFinite(n) || n < 0 || n > 30000) throw new Error('wakeupMergeWindowMs 必须是 0-30000 的整数');
      j.wakeupMergeWindowMs = Math.floor(n);
    }
    if (p.autoLoop != null) { j.autoLoop = !!p.autoLoop; j.autoLoopUserOff = (p.autoLoop === false); }
    if (p.autoLoopIntervalMs != null) {
      const n = Number(p.autoLoopIntervalMs);
      if (!Number.isFinite(n) || n < 100 || n > 3600000) throw new Error('autoLoopIntervalMs 必须是 100-3600000 的整数');
      j.autoLoopIntervalMs = Math.floor(n);
    }
    if (p.autoLoopGraceMs != null) {
      const n = Number(p.autoLoopGraceMs);
      if (!Number.isFinite(n) || n < 0 || n > 600000) throw new Error('autoLoopGraceMs 必须是 0-600000 的整数');
      j.autoLoopGraceMs = Math.floor(n);
    }
    if (p.autoLoopMaxContinues != null) {
      const n = Number(p.autoLoopMaxContinues);
      if (!Number.isInteger(n) || n < 1 || n > 2000) throw new Error('autoLoopMaxContinues 必须是 1-2000 的整数');
      j.autoLoopMaxContinues = n;
    }
    if (p.autoLoopCooldownMs != null) {
      const n = Number(p.autoLoopCooldownMs);
      if (!Number.isFinite(n) || n < 0 || n > 3600000) throw new Error('autoLoopCooldownMs 必须是 0-3600000 的整数');
      j.autoLoopCooldownMs = Math.floor(n);
    }
    if (p.loopLeadMode != null) {
      const m = String(p.loopLeadMode);
      if (m !== 'lightweight' && m !== 'session') throw new Error("loopLeadMode 必须是 lightweight 或 session");
      j.loopLeadMode = m;
    }
    if (p.autoLoopRepeatMs != null) {
      const n = Number(p.autoLoopRepeatMs);
      if (!Number.isFinite(n) || n < 0 || n > 86400000) throw new Error('autoLoopRepeatMs 必须是 0-86400000 的整数');
      j.autoLoopRepeatMs = Math.floor(n);
    }
    if (p.autoLoopMaxLeadSessions != null) {
      const n = Number(p.autoLoopMaxLeadSessions);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error('autoLoopMaxLeadSessions 必须是 1-20 的整数');
      j.autoLoopMaxLeadSessions = n;
    }
    if (p.autoLoopLeadBackoffMs != null) {
      const n = Number(p.autoLoopLeadBackoffMs);
      if (!Number.isFinite(n) || n < 1000 || n > 3600000) throw new Error('autoLoopLeadBackoffMs 必须是 1000-3600000 的整数');
      j.autoLoopLeadBackoffMs = Math.floor(n);
    }
    if (p.reviewViaWorker != null) j.reviewViaWorker = !!p.reviewViaWorker;
    if (p.reviewProvider != null) j.reviewProvider = String(p.reviewProvider).trim().slice(0, 200);
    if (p.reviewModel != null) j.reviewModel = String(p.reviewModel).trim().slice(0, 200);
    if (p.autoArchiveWorker != null) j.autoArchiveWorker = !!p.autoArchiveWorker;
    j.updatedAt = new Date().toISOString();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(j, null, 2) + '\n', 'utf8');
    // v0.9.7: re-enabling autoLoop (user clicked "自动续轮：开" or top-up recovery) resets the lead-creation guard.
    if (p.autoLoop === true) { try { const ls = readLoopState(); if (ls.lastLightweightLead && ls.lastLightweightLead.failedAt) delete ls.lastLightweightLead.failedAt; ls.lightweightLeadsCreated = 0; writeLoopState(ls); } catch {} }
    return readSettings();
  }
  function modeLabel(mode) {
    return mode === 'self' ? '自我迭代（同模型子代理）' : '主脑 → 指定模型执行组';
  }
  function uiState() {
    const dir = path.join(root, 'tasks');
    const tasks = [];
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        try {
          const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          tasks.push({
            id: t.id, title: t.title, status: t.status, worker: t.worker || '',
            createdAt: t.createdAt || '', updatedAt: t.updatedAt || '',
            leadSessionId: t.leadSessionId || '',
            evidence: String(t.evidence || '').slice(0, 500),
            note: String(t.note || '').slice(0, 300),
            reportExists: fs.existsSync(path.join(root, 'tasks', String(t.id) + '.report.md')),
            review: t.review ? { verdict: t.review.verdict, summary: String(t.review.summary || '').slice(0, 200), commit: t.review.commit || '', provider: t.review.provider || '', model: t.review.model || '', findings: Array.isArray(t.review.findings) ? t.review.findings.length : 0 } : null,
            isolation: t.isolation ? { branch: t.isolation.branch || '', baseBranch: t.isolation.baseBranch || '', worktreePath: t.isolation.worktreePath || '', mergedAt: t.isolation.mergedAt || '' } : null,
            historyTail: Array.isArray(t.history) ? t.history.slice(-3) : [],
          });
        } catch {}
      }
    } catch {}
    tasks.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const counts = {};
    for (const s of STATUSES) counts[s] = 0;
    for (const t of tasks) if (counts[t.status] != null) counts[t.status] += 1;
    const settings = readSettings();
    return {
      ok: true, mode: settings.mode, enabled: settings.enabled, autoContinue: settings.autoContinue,
      maxContinuations: settings.maxContinuations,
      wakeupMerge: settings.wakeupMerge, wakeupMergeThreshold: settings.wakeupMergeThreshold, wakeupMergeWindowMs: settings.wakeupMergeWindowMs,
      autoLoop: settings.autoLoop, autoLoopIntervalMs: settings.autoLoopIntervalMs, autoLoopGraceMs: settings.autoLoopGraceMs, autoLoopMaxContinues: settings.autoLoopMaxContinues, autoLoopCooldownMs: settings.autoLoopCooldownMs,
      loopLeadMode: settings.loopLeadMode, reviewViaWorker: settings.reviewViaWorker, reviewProvider: settings.reviewProvider, reviewModel: settings.reviewModel,
      autoLoopRepeatMs: settings.autoLoopRepeatMs, autoLoopMaxLeadSessions: settings.autoLoopMaxLeadSessions, autoLoopLeadBackoffMs: settings.autoLoopLeadBackoffMs, autoArchiveWorker: settings.autoArchiveWorker,
      loop: { lastNudgeKey: readLoopState().lastNudgeKey || '', lastNudgeAt: readLoopState().lastNudgeAt || '', totalNudges: readLoopState().totalNudges || 0, lightweightLeadsCreated: readLoopState().lightweightLeadsCreated || 0, lastLightweightLead: readLoopState().lastLightweightLead || null, candidateKey: loopWatch.candidateKey || '', candidateSince: loopWatch.candidateSince || 0 },
      outbox: [...outbox.entries()].map(([sid, b]) => ({ sid, pending: b.items.length, flushing: !!b.running })),
      lastOutboxStats,
      modes: [
        { id: 'qwen', label: modeLabel('qwen') },
        { id: 'self', label: modeLabel('self') },
      ],
      counts, total: tasks.length, tasks: tasks.slice(0, 200),
      workerProvider: settings.workerProvider,
      workerModel: settings.workerModel,
      goal: readGoal(),
      version: PKG_META.version || '',
      author: PKG_META.author || '',
      changelog: readChangelog(),
      plan: planView(readPlan()),
      root, generatedAt: new Date().toISOString(),
    };
  }
  let modelsCache = { at: 0, data: null };
  async function listWorkerModels(force) {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
    if (!llm || typeof llm.listProviders !== 'function') return { ok: false, error: 'llm 服务不可用（DSH 没有提供模型目录）', providers: [], models: [] };
    if (!force && modelsCache.data && Date.now() - modelsCache.at < 30000) return modelsCache.data;
    let providers = [];
    try { providers = llm.listProviders() || []; } catch (e) { return { ok: false, error: 'listProviders 失败: ' + String(e?.message || e), providers: [], models: [] }; }
    const models = []; const errors = [];
    for (const p of providers) {
      try {
        const ms = (typeof llm.listModels === 'function')
          ? await Promise.race([llm.listModels(p.id), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error('timeout 6s')), 6000); if (t.unref) t.unref(); })])
          : [];
        for (const m of (ms || [])) models.push({ provider: p.id, providerName: p.name || p.id, model: m.id, name: m.name || m.id });
      } catch (e) { errors.push({ provider: p.id, error: String(e?.message || e).slice(0, 160) }); }
    }
    const settings = readSettings();
    const data = { ok: true, providers, models, errors, current: { provider: settings.workerProvider, model: settings.workerModel }, generatedAt: new Date().toISOString() };
    modelsCache = { at: Date.now(), data };
    return data;
  }

  // --- built-in cross-session messaging (lead <-> its workers), no third-party dsh-agent-message needed ---
  const resumedHandles = new Map();
  async function resolveAgent(sid) {
    const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
    if (!agents) return { error: 'ctx.agents 不可用' };
    let ag = null;
    try { if (typeof agents.get === 'function') ag = agents.get(sid); } catch {}
    if (ag) return { ag };
    let rootCtx = ctx;
    try { if (typeof ctx.get === 'function') { const rr = ctx.get('root'); if (rr) rootCtx = rr; } } catch {}
    let rootAgents = agents;
    try { if (rootCtx && typeof rootCtx.get === 'function') { const a2 = rootCtx.get('agents'); if (a2 && typeof a2.resume === 'function') rootAgents = a2; } } catch {}
    if (rootAgents && typeof rootAgents.resume === 'function') {
      try { const h = await rootAgents.resume({ resumeSessionId: sid }); resumedHandles.set(sid, h); ag = h; }
      catch (e) { return { error: '会话不在内存里，resume 失败: ' + String(e?.message || e) }; }
    }
    return ag ? { ag } : { error: '会话 ' + sid + ' 不在内存里（可能被 reload dispose），且无法 resume' };
  }
  function agentTarget(ag) {
    if (!ag) return null;
    if (typeof ag.followup === 'function') return ag;
    if (ag.agent && typeof ag.agent.followup === 'function') return ag.agent;
    return null;
  }
  async function deliverDirect(sid, text) {
    const r = await resolveAgent(sid);
    if (r.error) return { ok: false, text: r.error };
    const target = agentTarget(r.ag);
    if (!target) return { ok: false, text: '目标会话没有 followup 接口（keys=' + Object.keys(r.ag || {}).join(',') + '）' };
    target.followup({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: crypto.randomUUID() });
    return { ok: true, text: '' };
  }

  // --- v0.9.3 outbound coalescing: merge piled-up inter-session messages into ONE turn ---
  // Auto-wakeups (task reported/blocked) and foreman_send_message both go through this outbox.
  // While the target session is busy (agent.whenIdle pending), new messages keep accumulating in
  // the queue instead of each becoming its own queued turn. At the target's next idle point the
  // whole batch is delivered as a single merged message. A single message is sent after a short
  // settle window (default 800 ms); as soon as >= threshold (default 2) messages are waiting, the
  // batch is merged and sent immediately at the idle point. Messages with the same key (e.g. the
  // same task + status re-reported) are de-duplicated and counted.
  const outbox = new Map(); // sid -> { items: [{ key, text, at, count }], running }
  let lastOutboxStats = null;
  const OUTBOX_MAX_CHARS = 7000;
  const OUTBOX_MAX_IDLE_WAIT_MS = 10 * 60 * 1000;
  const outboxWait = (ms) => new Promise((res) => { const t = setTimeout(res, Math.max(0, ms)); if (t.unref) t.unref(); });
  function coalesceOpts() {
    const s = readSettings();
    return { enabled: s.wakeupMerge, threshold: s.wakeupMergeThreshold, windowMs: s.wakeupMergeWindowMs };
  }
  function mergeOutbox(items) {
    if (items.length === 1 && items[0].count === 1) return { text: items[0].text, merged: false };
    let out = '【大肥鱼消息合并】目标会话忙期间共积压 ' + items.length + ' 条消息，已自动合并成这一条（原本会各自占用一次会话回合）。\n';
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let body = String(it.text || '');
      const tag = '\n--- [' + (i + 1) + '/' + items.length + ']' + (it.count > 1 ? '（相同消息重复 ' + it.count + ' 次，已去重）' : '') + ' ---\n';
      if (out.length + tag.length + body.length > OUTBOX_MAX_CHARS) {
        const room = OUTBOX_MAX_CHARS - out.length - tag.length;
        if (room < 160) { out += '\n…（还有 ' + (items.length - i) + ' 条因长度上限未列出）'; break; }
        body = body.slice(0, room) + '\n…（截断）';
      }
      out += tag + body;
      if (out.length >= OUTBOX_MAX_CHARS) {
        if (i + 1 < items.length) out += '\n…（还有 ' + (items.length - i - 1) + ' 条因长度上限未列出）';
        break;
      }
    }
    return { text: out, merged: true };
  }
  function enqueueOutbox(sid, text, key, fresh) {
    const s = readSettings();
    if (!s.enabled) return { ok: false, text: '插件当前为「已停止」状态' };
    if (!sid) return { ok: false, text: '缺少目标 session id' };
    let box = outbox.get(sid);
    if (!box) { box = { items: [], running: false }; outbox.set(sid, box); }
    const k = key || ('msg:' + crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 12));
    const hit = box.items.find((x) => x.key === k);
    if (hit) { hit.count += 1; hit.text = String(text); hit.at = Date.now(); hit.fresh = fresh || null; }
    else box.items.push({ key: k, text: String(text), at: Date.now(), count: 1, fresh: fresh || null });
    if (!box.running) startOutboxFlush(sid, box);
    return { ok: true, text: '', queued: true, pending: box.items.length };
  }
  function startOutboxFlush(sid, box) {
    box.running = true;
    const opts = coalesceOpts();
    (async () => {
      try {
        // 1) wait until the target is idle (busy => keep accumulating; hard cap 10 min as a safety net)
        let target = null;
        try { const r = await resolveAgent(sid); target = r.error ? null : agentTarget(r.ag); } catch {}
        if (target && typeof target.whenIdle === 'function') {
          try { await Promise.race([Promise.resolve().then(() => target.whenIdle()), outboxWait(OUTBOX_MAX_IDLE_WAIT_MS)]); } catch {}
        }
        // 2) a single waiting message gets a short settle window so a burst can join it; at >= threshold flush now
        while (box.items.length > 0 && box.items.length < opts.threshold) {
          const remain = opts.windowMs - (Date.now() - box.items[0].at);
          if (remain <= 0) break;
          await outboxWait(Math.min(remain, 100));
        }
        const raw = box.items.splice(0, box.items.length);
        // v0.9.5: token guard — drop nudges whose condition is no longer true at delivery time
        // (the state may have advanced while this turn was busy; a stale nudge costs a whole extra turn).
        const items = raw.filter((it) => { if (typeof it.fresh !== 'function') return true; try { return it.fresh() !== false; } catch { return false; } });
        const dropped = raw.length - items.length;
        if (dropped) { try { ctx.logger?.info?.('bigfatfish outbox: dropped ' + dropped + ' stale message(s) for ' + sid); } catch {} }
        if (items.length) {
          const m = mergeOutbox(items);
          const dr = await deliverDirect(sid, m.text);
          lastOutboxStats = { sid, at: new Date().toISOString(), items: items.length, dropped, merged: m.merged, delivered: !!dr.ok, error: dr.ok ? '' : String(dr.text || '') };
          try { ctx.logger?.info?.('bigfatfish outbox: ' + items.length + ' message(s) -> ' + (m.merged ? '1 merged followup' : '1 followup') + ' to ' + sid + (dr.ok ? '' : ' FAILED: ' + dr.text)); } catch {}
        } else if (dropped) { lastOutboxStats = { sid, at: new Date().toISOString(), items: 0, dropped, merged: false, delivered: false, error: '' }; }
      } catch (e) {
        try { ctx.logger?.warn?.('bigfatfish outbox flush failed: ' + String(e?.message || e)); } catch {}
      } finally {
        box.running = false;
        if (box.items.length) startOutboxFlush(sid, box);
        else if (outbox.get(sid) === box) outbox.delete(sid);
      }
    })();
  }
  async function deliverToSession(sid, text, key, fresh) {
    const s = readSettings();
    if (!s.enabled) return { ok: false, text: '插件当前为「已停止」状态' };
    if (!s.wakeupMerge) { if (typeof fresh === 'function') { try { if (fresh() === false) return { ok: false, text: 'stale' }; } catch {} } return deliverDirect(sid, text); }
    return enqueueOutbox(sid, text, key, fresh);
  }

  // --- v0.9.4 auto-loop / stall driver ---
  // Pattern borrowed from opencode-persistent-mode (state machine + periodic monitor + caps) and
  // kimi-ralph-loop-plugin (state file as the single source of truth). The plugin does NOT decide
  // the work itself; it only detects a stalled pipeline and nudges the lead (once per state key):
  //   - plan done (or no plan) while the self-iteration goal is still set and not past its deadline
  //   - a plan item's task card is still 'created' (not dispatched to a worker)
  //   - a task is 'reported' but the lead has not accepted/rejected it
  //   - a ready plan item has no task card yet
  // Safety: one nudge per key, grace period before nudging, cap per goal, deadline guard,
  // interval configurable (default 15s tick / 20s grace / 200 nudges per goal).
  const loopStateFile = path.join(root, 'loop-state.json');
  const loopWatch = { candidateKey: '', candidateSince: 0, lastRun: 0 };
  function readLoopState() {
    try { const j = JSON.parse(fs.readFileSync(loopStateFile, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
  }
  function writeLoopState(s) {
    try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(loopStateFile, JSON.stringify(s, null, 1) + '\n', 'utf8'); } catch {}
  }
  // v0.9.10: anti-stop guard. The lightweight lead used to read the "或停止插件" escape hatch and disable
  // autoLoop by editing settings.json, which silently froze the whole pipeline until the user spoke again.
  const LOOP_RULE = '\n【硬规则·不许停工】不得修改 settings.json、不得调用 /bigfatfish/api/settings、不得关闭 autoLoop/自动续轮或 enabled/停止插件来停工。如果某一步需要用户批准（例如暂停 8083、动生产配置），就把待批事项写进给用户的 ≤10 行摘要，同时继续做不需要批准的下一件事（只读审计/写方案/建卡给千问）；不得以“等用户决定”为由停工。';
  function loopNudgeDecision() {
    const s = readSettings();
    if (!s.enabled || !s.autoLoop) return null;
    const goal = readGoal();
    if (!String(goal.text || '').trim()) return null;
    const dl = String(goal.deadline || '').trim();
    if (dl) { const t = Date.parse(dl.replace(' ', 'T')); if (Number.isFinite(t) && Date.now() > t) return null; }
    const plan = readPlan();
    const tasks = readAllTasks().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const leadTask = tasks.find((t) => t.leadSessionId);
    const leadId = leadTask ? String(leadTask.leadSessionId) : String(readLoopState().lastLeadSessionId || '');
    if (!leadId) return null;
    const reported = tasks.find((t) => t.status === 'reported');
    if (reported) {
      // v0.9.5: a fresh 'reported' already auto-wakes the lead (foreman_task_update wakeup), so the loop
      // only nudges when the report is stale (>= 2 min) — avoids a duplicate turn for the same event.
      const age = Date.now() - Date.parse(reported.updatedAt || '');
      if (!(age >= 120000)) return null;
      return { leadId, key: 'review:' + reported.id + ':' + String(reported.updatedAt || ''),
        text: '【大肥鱼自动续轮】任务卡 ' + reported.id + ' 已 reported 超过 2 分钟，但主脑还没有验收。请立即：foreman_task_get(id) → foreman_task_update(id, status=accepted|rejected, evidence=...) → foreman_archive_worker → 再按 planNote 决定下一张卡。' + LOOP_RULE };
    }
    const prog = plan ? planProgress(plan) : null;
    const planDone = !plan || plan.status === 'done' || (prog && prog.total > 0 && prog.done >= prog.total);
    if (planDone) {
      return { leadId, key: 'continue:' + (plan ? plan.id : 'none') + ':' + String(goal.updatedAt || ''),
        text: '【大肥鱼自动续轮】计划 ' + (plan ? plan.id : '（无进行中计划）') + (plan ? ' 已全部完成（' + prog.done + '/' + prog.total + '）' : '') + '，但自我迭代总目标尚未标记完成。请立即续下一轮，并尽量在同一个回合内做完以减少回合开销：foreman_plan_create（沿用当前总目标，拆下一批小任务）→ foreman_plan_next 生成任务卡 → foreman_spawn_worker 派活（或按卡需要主控自己跑）。不要停在验收完成。若总目标确已达成：foreman_goal_set(clear=true)。' + LOOP_RULE };
    }
    const items = Array.isArray(plan.items) ? plan.items : [];
    const ip = items.find((it) => it.status === 'in_progress' && it.taskId);
    if (ip) {
      let t = null; try { t = loadTask(root, ip.taskId); } catch {}
      if (!t || t.status === 'created') {
        return { leadId, key: 'spawn:' + (t ? t.id : ip.id + ':' + ip.taskId),
          text: '【大肥鱼自动续轮】计划项 ' + ip.id + ' 的任务卡 ' + ip.taskId + ' 还没有派活（status=created）。请立即 foreman_spawn_worker(task_id="' + ip.taskId + '") 派给执行组；若这张卡按计划由主控自己跑，请直接开始并在完成后 foreman_task_update reported。' + LOOP_RULE };
      }
      // v0.9.16: dispatched-but-dead worker detection (卡死检测). Previously a task stuck in dispatched
      // (worker session died / went idle without ever reporting) made loopNudgeDecision return null forever,
      // so autoLoop silently stalled and Qwen was idle. Detect: newest worker session file mtime older than
      // staleMs (default 10 min) or no session file at all, using task.updatedAt as fallback.
      try {
        if (t && t.status === 'dispatched') {
          const wid = sidOfTask(t);
          let lastMove = 0;
          if (wid) {
            const root0 = process.env.USERPROFILE || 'C:\\Users\\huoys';
            const cands = [
              path.join(root0, '.dsh', 'sessions', '--D-HarnessWork--', wid, 'session.v4.jsonl.zstd'),
              path.join(root0, '.dsh', 'sessions', '--D-HarnessWork--', wid, 'session.v4.jsonl'),
            ];
            for (const cp of cands) { try { lastMove = Math.max(lastMove, fs.statSync(cp).mtimeMs); } catch {} }
          }
          if (!lastMove) lastMove = Date.parse(t.updatedAt || t.createdAt || 0) || 0;
          const staleMs = 10 * 60 * 1000;
          if (lastMove && now - lastMove > staleMs) {
            return { leadId, key: 'stale:' + t.id + ':' + Math.round(lastMove / 1000),
              text: '【大肥鱼自动续轮 · 卡死检测】任务卡 ' + t.id + '（计划项 ' + ip.id + '）仍是 dispatched，但 worker ' + (wid || '(无)') + ' 已约 ' + Math.round((now - lastMove) / 60000) + ' 分钟无活动（>10min），可能已死/没回报。请立即：① foreman_task_get 看是否已 report（report 文件在就补 foreman_task_update reported）；② 若 worker 已死/无响应：把卡重置 foreman_task_update(id, status="created", note="worker stuck...") 或直接重新 foreman_spawn_worker(task_id, force) 并 nudge 原 worker；③ 处理后继续按计划推进，不要干等。' + LOOP_RULE };
          }
        }
      } catch {}
      return null; // dispatched: worker is running; reported handled above; accepted advances via autoAdvance
    }
    const ready = planReadyItems(plan);
    if (ready.length) {
      return { leadId, key: 'next:' + plan.id + ':' + ready[0].id,
        text: '【大肥鱼自动续轮】计划 ' + plan.id + ' 的 ready 计划项 ' + ready[0].id + '（' + String(ready[0].title || '') + '）还没有生成任务卡。请立即 foreman_plan_next 生成任务卡，再 foreman_spawn_worker 派活。' + LOOP_RULE };
    }
    return null;
  }
  async function loopTick(force) {
    let s; try { s = readSettings(); } catch { return; }
    if (!s.enabled) { loopWatch.candidateKey = ''; loopWatch.candidateSince = 0; return; }
    try { await cleanupPendingLeadArchive(); } catch {}
    if (!s.autoLoop) {
      // v0.9.10: only an explicit settings-API change (autoLoop:false -> autoLoopUserOff=true) may stop autoLoop.
      // If a lead/worker edited settings.json directly and turned autoLoop off without that flag, heal it back
      // while a goal is active, so the pipeline cannot silently freeze.
      const goalNow = readGoal();
      if (!s.autoLoopUserOff && String(goalNow.text || '').trim()) {
        try {
          const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {};
          if (raw.autoLoopUserOff !== true && raw.autoLoop === false) {
            raw.autoLoop = true; raw.autoLoopUserOff = false; raw.autoLoopRestoredAt = new Date().toISOString();
            fs.writeFileSync(settingsFile, JSON.stringify(raw, null, 2) + '\n', 'utf8');
            try { ctx.logger?.info?.('bigfatfish auto-loop: autoLoop was cleared without user consent -> restored'); } catch {}
          }
        } catch {}
      }
      loopWatch.candidateKey = ''; loopWatch.candidateSince = 0; return;
    }
    const now = Date.now();
    if (!force && now - loopWatch.lastRun < s.autoLoopIntervalMs) return;
    loopWatch.lastRun = now;
    let d = null; try { d = loopNudgeDecision(); } catch { d = null; }
    if (!d) { loopWatch.candidateKey = ''; loopWatch.candidateSince = 0; return; }
    if (loopWatch.candidateKey !== d.key) { loopWatch.candidateKey = d.key; loopWatch.candidateSince = now; return; }
    if (now - loopWatch.candidateSince < s.autoLoopGraceMs) return;
    let st = readLoopState();
    const goalStamp = String(readGoal().updatedAt || '');
    if (st.goalStamp !== goalStamp) st = { goalStamp, totalNudges: 0, lastLeadSessionId: d.leadId };
    // v0.9.6: a stalled state may be re-nudged after autoLoopRepeatMs (default 10 min, never below cooldown),
    // so a restart / missed nudge cannot freeze the loop forever; still bounded by autoLoopMaxContinues.
    if (st.lastNudgeKey === d.key) {
      const lastAt = Date.parse(st.lastNudgeAt || '');
      const repeatMs = Math.max(s.autoLoopRepeatMs != null ? s.autoLoopRepeatMs : 600000, s.autoLoopCooldownMs || 0);
      if (!Number.isFinite(lastAt) || now - lastAt < repeatMs) return;
    }
    if ((st.totalNudges || 0) >= s.autoLoopMaxContinues) return;
    if (st.lastNudgeAt) { const lastAt = Date.parse(st.lastNudgeAt); if (Number.isFinite(lastAt) && now - lastAt < (s.autoLoopCooldownMs || 0)) return; }
    // v0.9.5: the nudge is checked again at delivery time; if the state advanced meanwhile it is dropped
    const fresh = () => { try { const dd = loopNudgeDecision(); return !!(dd && dd.key === d.key); } catch { return false; } };
    // v0.9.6: start a fresh lightweight 大肥鱼 lead session (same model, tiny context) instead of waking the heavy chat.
    // v0.9.7: never create a new lead session for every nudge:
    //   - reuse the live lightweight lead (st.lastLightweightLead) for later nudges to the same goal;
    //   - if that lead failed (e.g. out of balance -> request-finish error/aborted/blocked), back off
    //     (autoLoopLeadBackoffMs, default 15 min) before any new lead;
    //   - cap lead sessions per goal (autoLoopMaxLeadSessions, default 2) so "no money" cannot spawn N leads.
    let r = null; let skip = '';
    if (s.loopLeadMode !== 'session') {
      let lw = st.lastLightweightLead;
      // v0.9.14: rotate the lightweight lead before its context gets long ("AI 长上下文注意分散").
      // A fresh lead gets the state from files (STATUS/plan/tasks) only; the old lead is archived.
      try {
        const rotateAfter = Math.max(1, Number(s.autoLoopLeadRotateNudges) || 8);
        if (lw && lw.sid && !lw.failedAt && (Number(lw.nudges) || 0) >= rotateAfter) {
          try { await archiveLeadSession(lw.sid); } catch {}
          st.lightweightLeadSids = (st.lightweightLeadSids || []).filter(function (x) { return x !== lw.sid; });
          st.lastLightweightLead = null; lw = null;
        }
      } catch {}
      if (lw && lw.sid) {
        const failedAt = lw.failedAt ? Date.parse(lw.failedAt) : NaN;
        if (lw.failedAt && Number.isFinite(failedAt) && now - failedAt < (s.autoLoopLeadBackoffMs || 0)) {
          skip = 'backoff';
        } else if (!lw.failedAt) {
          // v0.9.11: always reuse the existing lightweight lead — deliverToSession resolves/resumes the session even
          // when it is not in memory (after a DSH restart / idle eviction). Never create a fresh lead just because
          // agents.get() returns null; that is what used to pile up dozens of "轻量主脑" sessions in the sidebar.
          try { r = await deliverToSession(lw.sid, d.text, 'loop:' + d.key, fresh); } catch { r = null; }
          if (r && r.ok) r = { ...r, lightweight: true, sid: lw.sid, reused: true };
        }
        // else: failedAt exists and backoff has elapsed -> replace the failed lead below (archiving the old one first)
      }
      if (!skip && (!r || !r.ok)) {
        if (lw && lw.sid) { try { await archiveLeadSession(lw.sid); } catch {} }
        try { r = await startLightweightLead(d, fresh); } catch (e) { r = { ok: false, text: String(e?.message || e) }; }
        if (r && r.ok) {
          st.lightweightLeadsCreated = Number(st.lightweightLeadsCreated || 0) + 1;
          st.lightweightLeadSids = [...(st.lightweightLeadSids || []), r.sid].slice(-50);
        }
      }
    }
    if (skip) {
      try { ctx.logger?.info?.('bigfatfish auto-loop skip lightweight lead (' + skip + ') for ' + d.key); } catch {}
      return;
    }
    if (!r || !r.ok) {
      // fallback to the old behaviour (nudge the existing lead session), or when loopLeadMode === 'session'
      try { r = await deliverToSession(d.leadId, d.text, 'loop:' + d.key, fresh); } catch { r = null; }
    }
    if (r && r.ok) {
      st.lastNudgeKey = d.key; st.lastNudgeAt = new Date().toISOString(); st.totalNudges = (st.totalNudges || 0) + 1; st.lastLeadSessionId = d.leadId;
      if (r.lightweight && r.sid) st.lastLightweightLead = { sid: r.sid, at: new Date().toISOString(), key: d.key, nudges: (r.reused && st.lastLightweightLead && st.lastLightweightLead.sid === r.sid ? (Number(st.lastLightweightLead.nudges) || 0) + 1 : 1) };
      writeLoopState(st);
      try { ctx.logger?.info?.('bigfatfish auto-loop nudge: ' + d.key + (r.lightweight ? ' (lightweight lead ' + r.sid + ')' : (r.queued ? ' (queued)' : ''))); } catch {}
    }
  }
  // v0.9.6: fresh-context orchestrator (Ralph-loop style: state lives in files; each iteration starts with a clean
  // small context). Same lead model (大肥鱼), so 大肥鱼 still commands the free gateway workers; only the context is new.
  function buildLoopLeadBrief(d, sid) {
    const g = readGoal();
    const plan = readPlan();
    const tasks = readAllTasks().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 8);
    const st = readSettings();
    const lines = [];
    lines.push('【大肥鱼自动续轮 · 轻量主脑】你是大肥鱼主脑（与旧主脑同一模型），这是一个全新短上下文会话；不要读旧聊天——状态都在磁盘文件里。');
    lines.push('总目标：' + String(g.text || '').slice(0, 1200) + (g.deadline ? '（期限 ' + g.deadline + '）' : '') + (g.accept ? '\n达成标准：' + String(g.accept).slice(0, 600) : ''));
    lines.push('当前计划：' + (plan ? (plan.id + ' / ' + (plan.title || '') + ' / 状态 ' + (plan.status || 'active') + ' / ' + JSON.stringify(planProgress(plan)) + ' / 项: ' + (plan.items || []).map((it) => it.id + ':' + it.status + (it.taskId ? '(' + it.taskId + ')' : '')).join(', ')) : '（无）'));
    lines.push('最近任务卡（≤8）：' + (tasks.map((t) => t.id + ' ' + t.status + ' ' + String(t.title || '').slice(0, 40)).join(' | ') || '（无）'));
    lines.push('本轮要做的事：' + d.text);
    lines.push('规则（省 token，必须遵守）：');
    lines.push('- 先用最少的读取确认状态：只 read D:\\HarnessWork\\engine-2060\\STATUS.md 末尾 60 行 + 必要的 task json；不要整文件读大文件，不要贴长日志/长输出。');
    lines.push('- 尽量在**同一个回合**内做完：foreman_plan_create（沿用当前总目标，拆 1–3 个可验证小任务）→ foreman_plan_next 生成任务卡 → foreman_spawn_worker(task_id) 派活（卡由主控自己跑的才自己做）。');
    lines.push('- worker 走免费网关（当前 ' + st.workerProvider + '/' + st.workerModel + '）；评审默认也走它（reviewViaWorker=' + st.reviewViaWorker + '）。');
  lines.push('- 不要暂停/重启 8083 或改生产配置（除非卡明确要求且用户已同意）；不要 spawn 多个 worker。');
  lines.push('- 实验设计（用户 2027-01-01 定，v0.9.15 更新）：**不要只做 A/B 轮测试——把所有能测试的方案都试了**。A/B 只是方法，不是范围；不设轮次上限（不是 2 轮、不是 8 轮）。要穷举列出并逐个测：KVMem 全部可调组合（budget/reserve/host-mib/sessions/BlockTokens/QueryMaxTokens/query-scorer/LRFU/KvType q5_0/q8_0/rk4v4/disk/hydrate/prefix anchor）、poly18/poly19 × 原生/BasinKV/KVMem 引擎、MoE-Turbo 实测、#1493/#1494 sm75 内核移植构建、UD3.5 适配、engram/UD 量化档等；每个方案只动一个变量、先 m400 3×400（warm 不计）取中位筛、>现基线 3% 复测确认，再 128K/256K needle + 28 题质量门；负结果也写 ledger；每轮停 8083 ≤5 分钟并立即恢复；只有恢复失败/同类 3 次失败/构建不可修复才停；只记候选不改生产。');
  lines.push('- 长上下文注意分散：只认磁盘状态（STATUS/plan/tasks/loop-state），不要凭本会话记忆；本会话若已长，直接读文件确认，别大段复述日志。');
  lines.push('- 完成后只回 ≤10 行摘要；不要调用 foreman_goal_set(clear) 除非总目标确已完成。');
    lines.push('- 严禁停工：不得修改 D:\\HarnessWork\\foreman\\settings.json 或调用 /bigfatfish/api/settings 关闭 autoLoop / enabled，不得停止插件或自动续轮。若某一步需要用户批准（暂停 8083/动生产配置），把待批事项写进给你的摘要，并继续推进不需要批准的下一件事（只读审计/方案/建卡）；不得以“等用户决定”为由停工。');
    lines.push('- 本会话 id: ' + sid + '。');
    return lines.join('\n');
  }
  async function startLightweightLead(d, fresh) {
    const s = readSettings();
    try { if (typeof fresh === 'function' && fresh() === false) return { ok: false, text: 'stale' }; } catch {}
    const agents0 = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
    if (!agents0 || typeof agents0.create !== 'function') return { ok: false, text: 'ctx.agents.create 不可用' };
    let sel = null;
    try { const ag = typeof agents0.get === 'function' ? agents0.get(d.leadId) : undefined; sel = ag && ag.model && typeof ag.model.current === 'function' ? ag.model.current() : null; } catch {}
    if (!sel) { try { const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined; sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null; } catch {} }
    // v0.9.12: the default/lead model may be switched to a local/Auto model in DSH; the lightweight lead must
    // still be 大肥鱼 (DeepSeek cloud). Fall back to the DeepSeek account model instead of giving up.
    if (!sel || !sel.provider || !sel.model || String(sel.provider) === 'local') {
      sel = { provider: String(cfg.loopLeadProvider || 'deepseek-account'), model: String(cfg.loopLeadModel || 'deepseek-flash') };
    }
    let rootCtx = ctx; try { if (typeof ctx.get === 'function') { const rr = ctx.get('root'); if (rr) rootCtx = rr; } } catch {}
    let rootAgents = agents0; try { if (rootCtx && typeof rootCtx.get === 'function') { const a2 = rootCtx.get('agents'); if (a2 && typeof a2.create === 'function') rootAgents = a2; } } catch {}
    const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined;
    const sid = 'session-' + crypto.randomUUID();
    const agentOptions = { provider: sel.provider, model: sel.model, maxTokens: Number(cfg.loopLeadMaxTokens) || 8192 };
    if (sel.reasoningEffort) agentOptions.reasoningEffort = sel.reasoningEffort;
    const opts = { sessionId: sid, meta: { cwd: 'D:\\HarnessWork', agentPreset: 'standard', ...(d.leadId ? { parentSession: d.leadId } : {}) }, agentOptions };
    if (presets && typeof presets.mount === 'function') opts.setup = async (agentCtx) => { await presets.mount(agentCtx, 'standard'); };
    let handle = null;
    try { handle = await rootAgents.create(opts); } catch (e) { return { ok: false, text: '创建轻量主脑会话失败: ' + String(e?.message || e) }; }
    const ag = handle && handle.agent ? handle.agent : handle;
    if (!ag || typeof ag.followup !== 'function') return { ok: false, text: '轻量主脑会话没有 followup' };
    try {
      const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
      const ws = reg && typeof reg.list === 'function' ? pickWorkspace(reg.list(), 'D:\\HarnessWork', d.leadId) : undefined;
      if (ws && typeof ws.attachSession === 'function') await ws.attachSession(sid);
    } catch {}
    ag.followup({ role: 'user', content: [{ type: 'text', text: buildLoopLeadBrief(d, sid) }], source: { kind: 'user' }, id: crypto.randomUUID() });
    try { ctx.logger?.info?.('bigfatfish lightweight lead session ' + sid + ' (' + sel.provider + '/' + sel.model + ') for ' + d.key); } catch {}
    return { ok: true, lightweight: true, sid };
  }
  function sidOfTask(t) { return (String((t && t.worker) || '').match(/session-[0-9a-f-]{36}/) || [''])[0]; }
  // v0.9.8: auto-archive the worker session when its task reaches a terminal status (accepted / rejected).
  // Only the session recorded in task.worker (spawned by this plugin) is archived — never the lead or a user chat.
  async function autoArchiveWorkerForTask(t) {
    let s = {};
    try { s = readSettings(); } catch {}
    if (s.autoArchiveWorker === false) return { archived: false, skipped: 'disabled' };
    const wid = sidOfTask(t);
    if (!wid) return { archived: false, skipped: 'no-worker-id' };
    if (wid === String(t.leadSessionId || '')) return { archived: false, skipped: 'same-as-lead' };
    const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
    if (!reg || typeof reg.archiveSession !== 'function') return { archived: false, skipped: 'no-workspaceRegistry', sid: wid };
    try {
      await reg.archiveSession(wid);
      return { archived: true, sid: wid };
    } catch (e) {
      const msg0 = String((e && e.message) || e);
      if (/active/i.test(msg0)) {
        // the worker turn may still be finishing: cancel it (own worker only), wait briefly, retry once
        try {
          const ag = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          const h = ag && typeof ag.get === 'function' ? ag.get(wid) : null;
          const target = h && (typeof h.cancel === 'function' ? h : (h.agent && typeof h.agent.cancel === 'function' ? h.agent : null));
          if (target) target.cancel({ kind: 'user' });
        } catch {}
        await new Promise((r) => { setTimeout(r, 600); });
        try { await reg.archiveSession(wid); return { archived: true, sid: wid, afterCancel: true }; }
        catch (e2) { return { archived: false, sid: wid, error: String((e2 && e2.message) || e2).slice(0, 300) }; }
      }
      return { archived: false, sid: wid, error: msg0.slice(0, 300) };
    }
  }
  // v0.9.11: archive a previous lightweight lead session (cancel it first if its turn is still finishing) so
  // replacing a failed lead never piles sessions up in the DSH sidebar.
  async function archiveLeadSession(sid) {
    try {
      const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
      if (!reg || typeof reg.archiveSession !== 'function' || !sid) return { archived: false };
      try { await reg.archiveSession(sid); return { archived: true, sid }; }
      catch (e) {
        const m = String((e && e.message) || e);
        if (/active/i.test(m)) {
          try {
            const ag = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
            const h = ag && typeof ag.get === 'function' ? ag.get(sid) : null;
            const target = h && (typeof h.cancel === 'function' ? h : (h.agent && typeof h.agent.cancel === 'function' ? h.agent : null));
            if (target) target.cancel({ kind: 'user' });
          } catch {}
          await new Promise((r) => { setTimeout(r, 600); });
          try { await reg.archiveSession(sid); return { archived: true, sid, afterCancel: true }; }
          catch (e2) { return { archived: false, sid, error: String((e2 && e2.message) || e2).slice(0, 200) }; }
        }
        return { archived: false, sid, error: m.slice(0, 200) };
      }
    } catch (e) { return { archived: false, sid, error: String((e && e.message) || e).slice(0, 200) }; }
  }
  // v0.9.11: one-time cleanup driver — archive sessions listed in foreman/leads-archive-pending.json (old
  // lightweight leads that spilled into the DSH sidebar), then move the result to leads-archive-done.json.
  async function cleanupPendingLeadArchive() {
    try {
      const pend = path.join(root, 'leads-archive-pending.json');
      if (!fs.existsSync(pend)) return;
      let ids = []; try { ids = JSON.parse(fs.readFileSync(pend, 'utf8')) || []; } catch { ids = []; }
      if (!Array.isArray(ids)) ids = [];
      const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
      if (!reg || typeof reg.archiveSession !== 'function') return;
      const out = [];
      for (const sid of ids) { out.push(await archiveLeadSession(String(sid))); }
      try { fs.writeFileSync(path.join(root, 'leads-archive-done.json'), JSON.stringify({ at: new Date().toISOString(), results: out }, null, 1) + '\n', 'utf8'); } catch {}
      try { fs.unlinkSync(pend); } catch {}
    } catch {}
  }
  function readAllTasks() {
    const dir = path.join(root, 'tasks'); const out = [];
    try { for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.json')) continue; try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch {} } } catch {}
    return out;
  }

  // --- per-task write isolation (git branch + worktree) and independent read-only review ---
  function setupIsolation(t) {
    let repo = String(t.repo || '').trim();
    if (!repo) return { error: 'isolate 需要 task.repo' };
    if (!fs.existsSync(repo)) return { error: 'repo 不存在: ' + repo };
    const top = gitRun(repo, ['rev-parse', '--show-toplevel']);
    if (!top.ok) return { error: '不是 git 仓库: ' + repo + ' — ' + (top.stderr || top.error).slice(0, 200) };
    repo = top.stdout.trim();
    if (!gitClean(repo)) return { error: '主仓工作区不干净，不能创建隔离 worktree；请先提交或清理: ' + repo };
    const baseBranch = gitBranch(repo);
    if (!baseBranch || baseBranch === 'HEAD') return { error: '主仓处于 detached HEAD，请先切到 base 分支' };
    const baseCommit = gitHead(repo);
    if (!baseCommit) return { error: '无法读取 base HEAD（仓库可能还没有 commit）' };
    const branch = 'foreman/' + t.id;
    const wt = path.join(root, 'worktrees', t.id);
    if (fs.existsSync(wt)) {
      // v0.9.17: a worker died and the card was reset to created -> respawn must REUSE the task's existing
      // worktree/branch instead of failing with "worktree 目录已存在" (which left the lead stuck doing nothing).
      const brOk = gitRun(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch]);
      if (brOk.ok) {
        t.isolation = t.isolation || { repo, baseBranch, baseCommit, branch, worktreePath: wt, createdAt: new Date().toISOString() };
        t.isolation.repo = repo; t.isolation.branch = branch; t.isolation.worktreePath = wt;
        return { ok: true, isolation: t.isolation, reused: true };
      }
      return { error: 'worktree 目录已存在: ' + wt };
    }
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    const r = gitRun(repo, ['worktree', 'add', '-b', branch, wt, baseCommit], 120000);
    if (!r.ok) return { error: 'git worktree add 失败: ' + (r.stderr || r.error || r.stdout).slice(0, 400) };
    t.isolation = { repo, baseBranch, baseCommit, branch, worktreePath: wt, createdAt: new Date().toISOString() };
    return { ok: true, isolation: t.isolation };
  }
  function captureReviewer(t, exec) {
    if (t.reviewer && t.reviewer.provider && t.reviewer.model) return;
    // v0.9.6: reviews default to the free gateway worker model (local/auto) to save the paid lead model's tokens.
    const st = readSettings();
    if (st.reviewViaWorker !== false) {
      const rp = st.reviewProvider || st.workerProvider, rm = st.reviewModel || st.workerModel;
      if (rp && rm) { t.reviewer = { provider: rp, model: rm }; return; }
    }
    let sel = null;
    try { sel = exec && exec.agent && exec.agent.model && typeof exec.agent.model.current === 'function' ? exec.agent.model.current() : null; } catch {}
    if (!sel) { try { const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined; sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null; } catch {} }
    if (sel && sel.provider && sel.model) t.reviewer = { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) };
    else { const s = readSettings(); t.reviewer = { provider: s.workerProvider, model: s.workerModel }; }
  }
  function selectReviewerModel(t, args, exec) {
    if (args && args.provider && args.model) return { provider: String(args.provider), model: String(args.model) };
    if (t.reviewer && t.reviewer.provider && t.reviewer.model) return t.reviewer;
    captureReviewer(t, exec); return t.reviewer;
  }
  async function runReview(t, opts = {}) {
    if (!t.isolation || !t.isolation.repo || !t.isolation.branch) return { ok: false, text: '该任务没有写入隔离 worktree（不是 isolate 任务），无法做 diff 评审。' };
    const iso = t.isolation; const repo = iso.repo; const base = iso.baseCommit;
    const head = gitHead(repo, iso.branch);
    if (!head) return { ok: false, text: '无法读取分支 HEAD: ' + iso.branch };
    if (head === base) return { ok: false, text: '分支 ' + iso.branch + ' 还没有已提交改动（HEAD=base ' + base.slice(0, 12) + '）；请 worker 先 git commit。' };
    const st = gitRun(repo, ['diff', '--stat', base, head]);
    const df = gitRun(repo, ['diff', '--no-color', '-U3', base, head], 60000);
    if (!df.ok) return { ok: false, text: 'git diff 失败: ' + (df.stderr || df.error).slice(0, 400) };
    const fullDiff = df.stdout || '';
    const MAX = 120000; const truncated = fullDiff.length > MAX; const diff = truncated ? fullDiff.slice(0, MAX) : fullDiff;
    const goal = readGoal();
    const taskCtx = '任务卡 ' + t.id + '\n标题: ' + t.title + '\n目标: ' + t.goal + '\n验收线: ' + (t.accept || []).map((x, i) => (i + 1) + ') ' + x).join('; ') + '\n交付物: ' + (t.deliverables || []).join('; ') + '\n自我迭代总目标: ' + (goal.text || '') + '\n分支: ' + iso.branch + ' base: ' + base + ' head: ' + head + '\n';
    const prompt = '你是独立只读代码评审员（reviewer）。你没有任何文件写入或执行工具，不能修改仓库，只依据下面的任务卡/验收线与 git diff 做评审。\n\n' + taskCtx + '\n=== git diff --stat ===\n' + (st.ok ? st.stdout.trim() : '') + '\n\n=== git diff' + (truncated ? '（超过 120KB，仅前 120KB）' : '') + ' ===\n' + diff + '\n\n只输出严格 JSON（不要 markdown 代码块）：{"verdict":"clean"|"issues","summary":"...","findings":[{"severity":"high|medium|low","file":"...","line":0,"issue":"..."}]}。发现明确 bug、缺交付、违反验收线、风险或作弊时 verdict 必须是 "issues"；只有未发现阻塞问题时才可 "clean"。';
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
    if (!llm || typeof llm.stream !== 'function') return { ok: false, text: 'ctx.llm.stream 不可用，无法调用评审模型' };
    const sel = selectReviewerModel(t, opts, opts.exec);
    if (!sel || !sel.provider || !sel.model) return { ok: false, text: '无法确定评审模型（provider/model）' };
    const sys = '你是独立只读代码评审员（reviewer），没有文件写入能力。只依据任务卡/验收线和 git diff 评审。必须输出严格 JSON：{"verdict":"clean"|"issues","summary":"...","findings":[{"severity":"high|medium|low","file":"...","line":0,"issue":"..."}]}。发现明确 bug、缺交付、违反验收线、明显风险或作弊时 verdict 必须是 "issues"；只有未发现阻塞问题时才可 "clean"。不要输出 JSON 之外的内容。';
    let raw = ''; let finishKind = ''; let reasoningLen = 0; let usedSel = sel;
    async function tryStream(attemptSel, opts) {
      let r = ''; let fk = ''; let rl = 0;
      try {
        const options = { provider: attemptSel.provider, model: attemptSel.model, system: sys, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], maxTokens: opts.maxTokens || 8192 };
        if (attemptSel.reasoningEffort && opts.useReasoning !== false) options.reasoningEffort = attemptSel.reasoningEffort;
        const stream = llm.stream(options);
        for await (const ch of stream) {
          if (!ch) continue;
          if (ch.type === 'text-delta') r += String(ch.text || '');
          else if (ch.type === 'reasoning-delta') rl += String(ch.text || '').length;
          else if (ch.type === 'finish') {
            fk = ch.reason && ch.reason.kind ? ch.reason.kind : '';
            if (fk === 'error') throw new Error('llm finish error: ' + JSON.stringify(ch.reason.failure || {}).slice(0, 300));
            if (fk === 'aborted') throw new Error('llm aborted');
          }
        }
        return { ok: true, raw: r, finishKind: fk, reasoningLen: rl };
      } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 400) }; }
    }
    let attempt = await tryStream(sel, { maxTokens: 8192, useReasoning: true });
    if (attempt.ok && !attempt.raw.trim() && attempt.finishKind !== 'stop') {
      const retry = await tryStream(sel, { maxTokens: 8192, useReasoning: false });
      if (retry.ok) attempt = retry;
    }
    if (attempt.ok && !attempt.raw.trim() && sel.model !== 'deepseek-v4-pro') {
      try {
        const models = typeof llm.listModels === 'function' ? await llm.listModels(sel.provider) : [];
        const alt = (models || []).find((m) => m && m.id && m.id !== sel.model && /pro/i.test(m.id));
        if (alt) {
          const retry2 = await tryStream({ provider: sel.provider, model: alt.id }, { maxTokens: 8192, useReasoning: false });
          if (retry2.ok && retry2.raw.trim()) { attempt = retry2; usedSel = { provider: sel.provider, model: alt.id }; }
        }
      } catch {}
    }
    if (!attempt.ok) return { ok: false, text: '评审模型调用失败（' + sel.provider + '/' + sel.model + '）: ' + attempt.error };
    raw = attempt.raw; finishKind = attempt.finishKind; reasoningLen = attempt.reasoningLen;
    const body = raw.trim(); const m = body.match(/\{[\s\S]*\}/); let j = null;
    if (m) { try { j = JSON.parse(m[0]); } catch {} }
    if (!j || !j.verdict) {
      t.review = { verdict: 'error', commit: head, reviewedAt: new Date().toISOString(), provider: usedSel.provider, model: usedSel.model, summary: 'reviewer output not parseable as JSON', raw: raw.slice(0, 2000), finishKind, reasoningLen };
      try { saveTask(root, t, readGoal()); } catch {}
      return { ok: false, text: '评审输出无法解析为 JSON（provider ' + usedSel.provider + '/' + usedSel.model + '，finish=' + finishKind + '，reasoningChars=' + reasoningLen + '）。raw: ' + body.slice(0, 300) };
    }
    const verdict = j.verdict === 'clean' ? 'clean' : 'issues';
    t.review = { verdict, commit: head, base, provider: usedSel.provider, model: usedSel.model, summary: String(j.summary || '').slice(0, 1000), findings: Array.isArray(j.findings) ? j.findings.slice(0, 20) : [], reviewedAt: new Date().toISOString(), diffBytes: fullDiff.length, truncated };
    t.headCommit = head;
    saveTask(root, t, readGoal());
    return { ok: true, verdict, review: t.review, head };
  }

  function readJsonBody(req, limit = 32768) {
    return new Promise((resolve, reject) => {
      let n = 0; const chunks = [];
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }
  function sendJson(res, code, obj) {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(obj));
  }

  const defs = [
    {
      name: 'foreman_task_create',
      description: '大肥鱼（主脑）建一张任务卡（一任务一卡）：写清目标、输入路径、交付物、验收线、预算/停手。返回任务 id + 整张卡（自动带自我迭代总目标）。若当前有强制执行中的自我迭代计划，任务卡应来自 foreman_plan_next（或传 plan_item_id 关联计划项），否则 foreman_spawn_worker 会被硬门禁拒绝。worker 不能调用本工具。',
      parameters: { type: 'object', properties: {
        title: { type: 'string', description: '短标题' },
        goal: { type: 'string', description: '目标（做什么、为什么、边界；方法留给执行组）' },
        inputs: { ...ARR, description: '输入路径/事实，数组或换行字符串（只读）' },
        deliverables: { ...ARR, description: '交付物（文件路径、JSON 格式、回报行数）' },
        accept: { ...ARR, description: '验收线（可验证的数字/门禁，例如 gate28 28/28、真 needle ≥ 74.4）' },
        budget: { type: 'string', description: '预算/时间盒（例如 30 分钟/3 次尝试）' },
        stop: { ...ARR, description: '停手条件（撞到哪条线就停并回报）' },
        worker: { type: 'string', description: '执行组（默认 Qwen4-35B）' },
        plan_item_id: { type: 'string', description: '可选：关联自我迭代计划项 id（如 P1）；有 enforce 计划时也可用 foreman_plan_next 自动生成' },
      }, required: ['title', 'goal'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const callerId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (callerId && spawned.has(callerId)) return { ok: false, text: '拒绝：worker 不能建任务卡（只有主脑能建卡/拆计划）' };
          const now = new Date().toISOString();
          const t = { id: newId(), title: String(args.title || '').trim(), goal: String(args.goal || '').trim(),
            inputs: toArr(args.inputs), deliverables: toArr(args.deliverables), accept: toArr(args.accept),
            budget: String(args.budget || ''), stop: toArr(args.stop), worker: String(args.worker || 'Qwen4-35B（本地 8083）'),
            status: 'created', createdAt: now, updatedAt: now, evidence: '', note: '', history: [{ at: now, status: 'created' }] };
          if (!t.title) throw new Error('title 不能为空');
          let plan = null, pitem = null;
          if (args.plan_item_id) {
            plan = readPlan();
            if (!plan) return { ok: false, text: 'plan_item_id 给了但还没有自我迭代计划；先 foreman_plan_create 建计划。' };
            if (plan.status === 'done') return { ok: false, text: '拒绝：自我迭代计划已完成，不能再关联计划项。' };
            pitem = plan.items.find((x) => x.id === String(args.plan_item_id));
            if (!pitem) return { ok: false, text: '计划项不存在: ' + args.plan_item_id + '；用 foreman_plan_get 查看。' };
            if (pitem.status === 'done') return { ok: false, text: '拒绝：计划项 ' + pitem.id + ' 已完成。' };
            if (pitem.status === 'blocked') return { ok: false, text: '拒绝：计划项 ' + pitem.id + ' 当前为 blocked；请先 foreman_plan_update 重置为 pending。' };
            if (pitem.taskId && pitem.taskId !== t.id) return { ok: false, text: '拒绝：计划项 ' + pitem.id + ' 已绑定任务卡 ' + pitem.taskId + '（如需重做请先 foreman_plan_update 把该项重置为 pending）。' };
            const un = (pitem.dependsOn || []).filter((d) => planItemStatus(plan, d) !== 'done');
            if (un.length) return { ok: false, text: '拒绝：计划项 ' + pitem.id + ' 的前置依赖未完成: ' + un.join(', ') };
            t.planId = plan.id; t.planItemId = pitem.id;
            t.repo = plan.repo || ''; t.isolate = !!plan.isolate; t.requiresReview = !!plan.requiresReview; t.autoMerge = !!plan.autoMerge;
          }
          const goal = readGoal();
          saveTask(root, t, goal);
          if (plan && pitem) {
            pitem.taskId = t.id; pitem.status = 'in_progress'; pitem.updatedAt = new Date().toISOString();
            savePlan(plan);
          }
          const goalHint = goal.text ? '' : '\n\n提示：还没有设置「自我迭代总目标」，可在 设置 → 大肥鱼 · 自我迭代 里填写（或调 foreman_goal_set）。';
          return { ok: true, text: '已建任务卡 ' + t.id + '（' + path.join(root, 'tasks', t.id + '.md') + '）' + (pitem ? ' [计划项 ' + pitem.id + ']' : '') + '\n\n' + renderCard(t, goal) + '\n\n→ 用 foreman_spawn_worker 派给执行组，或用内置 foreman_send_message 发给已有执行会话。' + goalHint };
        } catch (e) { return { ok: false, text: 'foreman_task_create 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_task_list',
      description: '列出大肥鱼的任务卡（id / 状态 / 标题 / 更新时间），可按状态过滤。状态: created, dispatched, reported, accepted, rejected, blocked。',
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
          return { ok: true, text: renderCard(t, readGoal()) + extra };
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
      async execute(args = {}, exec) {
        try {
          const t = loadTask(root, args.id);
          const callerId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (args.status && (args.status === 'accepted' || args.status === 'rejected')) {
            if (spawned.has(callerId)) return { ok: false, text: '拒绝：worker 不能验收/退回任务（只能 reported/blocked）；只有主脑能验收。' };
            if (t.leadSessionId && callerId && callerId !== String(t.leadSessionId)) return { ok: false, text: '拒绝：只有这张卡的主脑 ' + t.leadSessionId + ' 能验收/退回（caller=' + callerId + '）。' };
          }
          if (args.status === 'dispatched' && spawned.has(callerId)) return { ok: false, text: '拒绝：worker 不能把任务状态改为 dispatched。' };
          const prevStatus = t.status;
          if (args.status === 'accepted') {
            const ev = args.evidence !== undefined ? String(args.evidence) : String(t.evidence || '');
            if (!ev.trim()) throw new Error('验收门: accepted 必须提供非空 evidence（真实数字/证据路径）');
            if (t.requiresReview) {
              if (!t.isolation) throw new Error('验收门: requiresReview 任务缺少隔离 worktree');
              const headNow = gitHead(t.isolation.repo, t.isolation.branch);
              if (!t.review || t.review.verdict !== 'clean') throw new Error('验收门: 该任务 requiresReview=true，需要独立只读评审 clean（worker reported 会自动评审，或主脑调 foreman_task_review）。当前: ' + (t.review ? t.review.verdict : '无'));
              if (t.review.commit !== headNow) throw new Error('验收门: 评审绑定 commit ' + String(t.review.commit || '').slice(0, 12) + ' 已过期，当前 HEAD=' + String(headNow).slice(0, 12) + '；需要重新评审。');
            }
          }
          let mergeNote = '';
          if (args.status === 'accepted' && t.autoMerge && t.isolation) {
            const iso = t.isolation; const repo = iso.repo;
            const br = gitBranch(repo);
            if (br !== iso.baseBranch) throw new Error('合并门: 主仓当前分支是 ' + br + '，不是 base ' + iso.baseBranch + '；请切回 base 再验收/合并');
            if (!gitClean(repo)) throw new Error('合并门: 主仓工作区不干净（有未提交/未跟踪改动）；请先提交或清理再合并');
            const mg = gitRun(repo, ['merge', '--no-ff', '--no-edit', iso.branch], 120000);
            if (!mg.ok) { gitRun(repo, ['merge', '--abort']); throw new Error('合并门: 合并 ' + iso.branch + ' 到 ' + iso.baseBranch + ' 失败（可能冲突）: ' + (mg.stderr || mg.stdout || mg.error).slice(0, 500)); }
            iso.mergeCommit = gitHead(repo); iso.mergedAt = new Date().toISOString(); iso.mergeOutput = (mg.stdout || '').slice(0, 1000);
            mergeNote = '\n合并: ' + iso.branch + ' → ' + iso.baseBranch + ' 成功（merge commit ' + String(iso.mergeCommit).slice(0, 12) + '）';
          }
          const now = new Date().toISOString();
          if (args.status) { if (!STATUSES.includes(args.status)) throw new Error('未知状态: ' + args.status); t.status = args.status; }
          if (args.evidence !== undefined) t.evidence = String(args.evidence);
          if (args.note !== undefined) t.note = String(args.note);
          if (args.report !== undefined) { if (!t.reportPath) t.reportPath = path.join(root, 'tasks', t.id + '.report.md'); fs.writeFileSync(t.reportPath, String(args.report), 'utf8'); if (!args.status) t.status = 'reported'; }
          if (t.status === 'accepted' && !String(t.evidence || '').trim()) throw new Error('验收门: accepted 必须提供非空 evidence（真实数字/证据路径）');
          if (t.status === 'rejected' && !String(t.evidence || t.note || '').trim()) throw new Error('退回必须给 evidence 或 note：哪条验收线没过');
          (t.history ||= []).push({ at: now, status: t.status, evidence: args.evidence || undefined, note: args.note || undefined });
          saveTask(root, t, readGoal());
          // v0.9.8: auto-archive the worker session once the task is accepted/rejected (no manual step needed)
          let archiveNote = '';
          if (t.status === 'accepted' && t.status !== prevStatus) {
            try {
              const ar = await autoArchiveWorkerForTask(t);
              if (ar.archived) {
                archiveNote = '\n自动归档 worker: ' + ar.sid + (ar.afterCancel ? '（先中止了仍在收尾的 turn 再归档）' : '');
                (t.history ||= []).push({ at: new Date().toISOString(), status: t.status, note: 'auto-archive ' + ar.sid });
                saveTask(root, t, readGoal());
              } else if (ar.error) {
                archiveNote = '\n自动归档 worker 失败（' + (ar.sid || '') + '）: ' + ar.error + '（可手动 foreman_archive_worker 重试）';
              }
            } catch (e) { archiveNote = '\n自动归档 worker 异常: ' + String((e && e.message) || e).slice(0, 200); }
          }
          let reviewNote = '';
          if (t.status === 'reported' && t.requiresReview && t.isolation) {
            try {
              const rv = await runReview(t, { exec });
              if (rv.ok) reviewNote = '\n独立评审（' + rv.review.provider + '/' + rv.review.model + '）: ' + rv.verdict + ' · commit ' + String(rv.head).slice(0, 12) + ' · ' + String(rv.review.summary || '').slice(0, 300) + (rv.verdict === 'clean' ? '' : '\n评审发现: ' + JSON.stringify((rv.review.findings || []).slice(0, 5)).slice(0, 700));
              else reviewNote = '\n独立评审未完成: ' + String(rv.text || '').slice(0, 300);
            } catch (e) { reviewNote = '\n独立评审异常: ' + String(e.message || e).slice(0, 200); }
          }
          let planAdv = null; try { planAdv = applyPlanAfterTaskUpdate(t, prevStatus); } catch {}
          const planNote = planNoteOf(planAdv);
          try {
            if (readEnabled() && (t.status === 'reported' || t.status === 'blocked') && t.leadSessionId && callerId !== String(t.leadSessionId)) {
              const wid = (String(t.worker || '').match(/session-[0-9a-f-]{36}/) || [''])[0];
              const gw = readGoal();
              const gNote = gw.text ? ('\n当前自我迭代总目标: ' + String(gw.text).slice(0, 800) + (gw.deadline ? ('（期限 ' + gw.deadline + '）') : '') + '\n请对照总目标验收，并决定下一张卡。') : '';
              const wakeText = '【大肥鱼自动唤醒】任务卡 ' + t.id + ' → ' + t.status + '。\n证据: ' + String(t.evidence || '（无）').slice(0, 1500) + '\n请验收：foreman_task_get(id) → foreman_task_update(id, status=accepted|rejected, evidence=...) → 下一张卡（验收 accepted 后插件会自动归档 worker，无需手动 foreman_archive_worker）。' + gNote + reviewNote + planNote;
              // v0.9.9: don't require the lead agent to be in memory — deliverToSession -> resolveAgent resumes it if needed
              // (before this, a reported wake was skipped when the lead was unloaded and the lead only woke via the 2-min loop fallback)
              void deliverToSession(t.leadSessionId, wakeText, 'wake:' + t.id + ':' + t.status).catch(() => {});
            }
          } catch {}
          try { void loopTick(); } catch {}
          return { ok: true, text: '已更新 ' + t.id + ' → [' + t.status + ']\n证据: ' + (t.evidence || '（无）') + '\n备注: ' + (t.note || '（无）') + '\n文件: ' + path.join(root, 'tasks', t.id + '.md') + archiveNote + reviewNote + planNote + mergeNote };
        } catch (e) { return { ok: false, text: 'foreman_task_update 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_spawn_worker',
      description: '按当前执行组模式给任务卡开一个全新 worker 会话（fresh context，不带旧对话），把整张卡 + 自我迭代总目标作为唯一任务发过去。worker 模式使用设置里选定的模型（默认 qwen4-local / kvmem-polystrata-qwen4；可在设置页选 GPT / DeepSeek / 千问等 DSH 已配置的模型）；self 模式使用主控当前 provider/model。',
      parameters: { type: 'object', properties: {
        task_id: { type: 'string', description: '任务卡 id（必填）' },
        prompt: { type: 'string', description: '可选：附在卡后面的一句补充（不替代卡）' },
        force: { type: 'boolean', description: 'true = 已 dispatched 的卡也强制再派（默认 false，防重复 spawn）' },
      }, required: ['task_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const t = loadTask(root, args.task_id);
          const leadId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (leadId && spawned.has(leadId)) return { ok: false, text: '拒绝：spawn 出来的 worker 不能再 spawn worker（只有主控能派活）: ' + leadId };
          if (t.leadSessionId && leadId && t.leadSessionId !== leadId) return { ok: false, text: '拒绝：这张任务卡的主控是 ' + t.leadSessionId + '，你不是主控（' + leadId + '）' };
          if (!readEnabled()) return { ok: false, text: '大肥鱼插件当前为「已停止」状态（settings.json enabled=false）；请在 设置 → 大肥鱼 · 自我迭代 里点「启用插件」后再派活' };
          try {
            const plan = readPlan();
            if (plan && plan.status !== 'done' && plan.enforce !== false) {
              if (t.planId !== plan.id || !t.planItemId) return { ok: false, text: '拒绝：当前有强制执行中的自我迭代计划 ' + plan.id + '（' + (plan.title || '') + '）。任务卡必须关联计划项；请用 foreman_plan_next 生成下一张卡（或 foreman_task_create 传 plan_item_id）。' };
              const it = plan.items.find((x) => x.id === t.planItemId);
              if (!it) return { ok: false, text: '拒绝：计划项 ' + t.planItemId + ' 不存在。' };
              if (it.status === 'done') return { ok: false, text: '拒绝：计划项 ' + it.id + ' 已完成。' };
              if (it.status === 'blocked') return { ok: false, text: '拒绝：计划项 ' + it.id + ' 当前为 blocked，不能派活。' };
              if (it.taskId && it.taskId !== t.id) return { ok: false, text: '拒绝：计划项 ' + it.id + ' 已绑定任务卡 ' + it.taskId + '。' };
              const un = (it.dependsOn || []).filter((d) => planItemStatus(plan, d) !== 'done');
              if (un.length) return { ok: false, text: '拒绝：计划项 ' + it.id + ' 的前置依赖未完成: ' + un.join(', ') };
            }
          } catch {}
          if (t.status === 'dispatched' && !args.force) return { ok: false, text: '拒绝：任务卡 ' + t.id + ' 已经是 dispatched（可能已有 worker 在跑）；不许重复 spawn。确实要重派请传 force:true' };
          const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          if (!agents || typeof agents.create !== 'function') return { ok: false, text: 'ctx.agents 不可用' };
          if (cfg.singleWorker !== false && !args.force) {
            try {
              const active = readAllTasks().find((x) => x.id !== t.id && x.status === 'dispatched' && sidOfTask(x) && (() => { try { return !!(typeof agents.get === 'function' && agents.get(sidOfTask(x))); } catch { return false; } })());
              if (active) return { ok: false, text: '拒绝：已有活跃 worker ' + sidOfTask(active) + '（任务 ' + active.id + '，status=dispatched）。同一时间只允许一个 worker；等它回报/验收后再派下一张（确需并行可传 force:true）。' };
            } catch {}
          }
          const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined;
          const sid = 'session-' + crypto.randomUUID();
          const mode = readMode();
          let agentOptions;
          let workerLabel;
          if (mode === 'self') {
            // 自我迭代：用主控当前会话的 provider/model 派生一个 fresh 子代理（不需要本地千问）。
            let sel = null;
            try { sel = exec && exec.agent && exec.agent.model && typeof exec.agent.model.current === 'function' ? exec.agent.model.current() : null; } catch {}
            if (!sel) {
              try { const adm = typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined; sel = adm && typeof adm.currentSelection === 'function' ? adm.currentSelection() : null; } catch {}
            }
            if (!sel && exec && exec.agent && exec.agent.options) {
              sel = { provider: exec.agent.options.provider, model: exec.agent.options.model, reasoningEffort: exec.agent.options.reasoningEffort };
            }
            if (!sel || !sel.provider || !sel.model) return { ok: false, text: '自我迭代模式：无法确定主控的 provider/model（当前会话没有模型选择，agentDefaultModel 也没有）' };
            agentOptions = { provider: sel.provider, model: sel.model, maxTokens: Number(cfg.selfMaxTokens) || 8192 };
            if (sel.reasoningEffort) agentOptions.reasoningEffort = sel.reasoningEffort;
            workerLabel = 'Self fresh ' + sid + ' (' + sel.provider + '/' + sel.model + ')';
          } else {
            const ws = readSettings();
            agentOptions = { provider: ws.workerProvider, model: ws.workerModel, maxTokens: Number(cfg.workerMaxTokens) || 8192 };
            workerLabel = 'Worker fresh ' + sid + ' (' + ws.workerProvider + '/' + ws.workerModel + ')';
          }
          let workerCwd = 'D:\\HarnessWork';
          let isoNote = '';
          if (t.isolate) {
            const iso = setupIsolation(t);
            if (!iso.ok) return { ok: false, text: '拒绝：无法创建写入隔离 worktree — ' + iso.error };
            captureReviewer(t, exec);
            isoNote = ' 【写入隔离】你的会话 cwd 仍是 D:\\HarnessWork（不要改主仓）。所有文件改动必须在独立 git worktree：' + t.isolation.worktreePath + '（分支 ' + t.isolation.branch + '，base ' + t.isolation.baseBranch + '@' + t.isolation.baseCommit.slice(0, 12) + '）里用绝对路径完成；在 pwsh 里先 Set-Location 到该 worktree，或用 git -C <worktree> 执行 git。完成前必须在该 worktree git add && git commit 到该分支（主控只评审/合并已提交的 diff）。若 git 未配置身份，用 git -c user.name=dsh-helper-2060 -c user.email=2060@lan.local commit -m "..."（或先 git config）。';
          }
          const opts = { sessionId: sid, meta: { cwd: workerCwd, agentPreset: 'standard', ...(leadId ? { parentSession: leadId } : {}) }, agentOptions };
          if (presets && typeof presets.mount === 'function') opts.setup = async (agentCtx) => { await presets.mount(agentCtx, 'standard'); };
          // 注意：实测 worker 活跃期间重载插件仍可能让 worker 被 aborted/disposed；等 worker 结束再重载/升级。
          // rootCtx.agents 会被 Cordis 的 inject 守卫拦住；用 rootCtx.get('agents') 取 root 绑定的那条 traces。
          let rootCtx = ctx;
          try { if (typeof ctx.get === 'function') { const rr = ctx.get('root'); if (rr) rootCtx = rr; } } catch {}
          let rootAgents = agents;
          try { if (rootCtx && typeof rootCtx.get === 'function') { const a2 = rootCtx.get('agents'); if (a2 && typeof a2.create === 'function') rootAgents = a2; } } catch {}
          const handle = await rootAgents.create(opts);
          spawned.set(sid, handle);
          spawnedModes.set(sid, mode);
          let attached = false, attachErr = '';
          try {
            const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
            const ws = reg && typeof reg.list === 'function' ? pickWorkspace(reg.list(), 'D:\\HarnessWork', leadId) : undefined;
            if (ws && typeof ws.attachSession === 'function') { await ws.attachSession(sid); attached = true; }
          } catch (e) { attachErr = String(e.message || e); }
          spawned.set(sid, handle);
          const cardPath = path.join(root, 'tasks', t.id + '.md');
          let replyRule = leadId ? ('回报写到 ' + t.reportPath + '，并调用 foreman_task_update 把本卡 status 设为 reported、evidence 填关键数字（这会自动唤醒主控 ' + leadId + ' 来验收）。过程中如需给主脑发消息/汇报进度，用本插件内置工具 foreman_send_message（to="' + leadId + '"、content="≤10 行摘要"）；不要依赖外部插件，不要用别的工具乱发，也**不要再 spawn worker**。结束后由主控从任务卡状态取结果。') : ('回报写到 ' + t.reportPath + '，然后回一句 ≤10 行摘要。');
          if (isoNote) replyRule += isoNote;
          let cardForWorker = cardPath;
          if (t.isolation) {
            cardForWorker = path.join(root, 'tasks', t.id + '.worker.md');
            let c = renderCard(t, readGoal());
            c = rewriteRepoPaths(c, t.isolation.repo, t.isolation.worktreePath);
            if (t.repo && t.repo !== t.isolation.repo) c = rewriteRepoPaths(c, t.repo, t.isolation.worktreePath);
            fs.writeFileSync(cardForWorker, c + '\n\n' + isoNote + '\n', 'utf8');
          }
          let text = '【大肥鱼任务卡 ' + t.id + '】请先 read 整张卡再按卡执行：' + cardForWorker + '\n\n' + renderCard(t, readGoal()) + '\n\n' + replyRule + (args.prompt ? '\n' + args.prompt : '');
          if (t.isolation) {
            text = rewriteRepoPaths(text, t.isolation.repo, t.isolation.worktreePath);
            if (t.repo && t.repo !== t.isolation.repo) text = rewriteRepoPaths(text, t.repo, t.isolation.worktreePath);
          }
          const msg = { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: crypto.randomUUID() };
          handle.agent.followup(msg);
          t.status = 'dispatched'; t.worker = workerLabel; if (leadId) t.leadSessionId = leadId;
          (t.history ||= []).push({ at: new Date().toISOString(), status: 'dispatched', note: 'spawn fresh worker ' + sid });
          saveTask(root, t, readGoal());
          return { ok: true, text: '已开新 worker 会话 ' + sid + '（' + modeLabel(mode) + '；' + agentOptions.provider + '/' + agentOptions.model + '，fresh context），任务卡 ' + t.id + ' 已 followup。' + (attached ? ' 已挂到 DSH 的 HarnessWork 工作区列表。' : ' ⚠ 挂工作区失败: ' + attachErr) };
        } catch (e) { return { ok: false, text: 'foreman_spawn_worker 失败: ' + String(e.stack || e.message || e).slice(0, 1200) }; }
      },
    },
    {
      name: 'foreman_attach_workspace',
      description: '把一个已存在的 session 挂到 DSH 的 HarnessWork 工作区列表（workspace.attachSession）——这样它才会显示在 DSH 的会话列表里。',
      parameters: { type: 'object', properties: { session_id: { type: 'string', description: '要挂的 session id' }, path: { type: 'string', description: '工作区路径（默认 D:\\HarnessWork）' } }, required: ['session_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
          if (!reg || typeof reg.list !== 'function') return { ok: false, text: 'workspaceRegistry 不可用' };
          const want = path.resolve(String(args.path || 'D:\\HarnessWork'));
          const ws = pickWorkspace(reg.list(), want, exec && exec.agent ? exec.agent.id : undefined);
          if (!ws) return { ok: false, text: '找不到工作区: ' + want };
          if (typeof ws.attachSession !== 'function') return { ok: false, text: 'Workspace 没有 attachSession 方法' };
          await ws.attachSession(String(args.session_id));
          return { ok: true, text: '已挂到 DSH 工作区 ' + ws.title + ' (' + want + '): ' + args.session_id + '；现在它应在 DSH 会话列表里。' };
        } catch (e) { return { ok: false, text: 'foreman_attach_workspace 失败: ' + String(e.stack || e.message || e).slice(0, 800) }; }
      },
    },
    {
      name: 'foreman_nudge_worker',
      description: '给一个已存在的 worker 会话补发一条消息（继续跑/纠偏/提醒回报）。用于 worker 因 max-tokens 停下或忘了调 foreman_task_update 时的恢复。只有主控能 nudge 自己派出的 worker。',
      parameters: { type: 'object', properties: { session_id: { type: 'string', description: 'worker session id（=任务卡里的 worker 字段）' }, message: { type: 'string', description: '补发内容' } }, required: ['session_id', 'message'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const sid = String(args.session_id || ''); const text = String(args.message || '');
          if (!sid || !text) return { ok: false, text: 'session_id 与 message 必填' };
          const leadId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (leadId && spawned.has(leadId)) return { ok: false, text: '拒绝：worker 不能再给 worker 发消息' };
          const tasksDir = path.join(root, 'tasks'); let found = null;
          for (const f of fs.readdirSync(tasksDir)) { if (!f.endsWith('.json')) continue; try { const t = JSON.parse(fs.readFileSync(path.join(tasksDir, f), 'utf8')); if (String(t.worker || '').includes(sid)) { found = t; break; } } catch {} }
          if (!found) return { ok: false, text: '拒绝：没有任务卡的 worker 是 ' + sid };
          if (found.leadSessionId && leadId && found.leadSessionId !== leadId) return { ok: false, text: '拒绝：这张卡的主控不是 ' + leadId };
          const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          let ag = null;
          try { if (agents && typeof agents.get === 'function') ag = agents.get(sid); } catch {}
          if (!ag) {
            let rootCtx = ctx; try { if (typeof ctx.get === 'function') { const rr = ctx.get('root'); if (rr) rootCtx = rr; } } catch {}
            let rootAgents = agents; try { if (rootCtx && typeof rootCtx.get === 'function') { const a2 = rootCtx.get('agents'); if (a2 && typeof a2.resume === 'function') rootAgents = a2; } } catch {}
            if (rootAgents && typeof rootAgents.resume === 'function') { try { ag = await rootAgents.resume({ resumeSessionId: sid }); } catch (e) { return { ok: false, text: 'worker 不在内存里，resume 失败: ' + String(e.message || e) }; } }
          }
          if (!ag) return { ok: false, text: 'worker ' + sid + ' 不在内存里（可能被 reload dispose），且无法 resume' };
          const target = (typeof ag.followup === 'function') ? ag : (ag.agent && typeof ag.agent.followup === 'function' ? ag.agent : null);
          if (!target) return { ok: false, text: 'worker handle 没有 followup（keys=' + Object.keys(ag).join(',') + '）' };
          target.followup({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: crypto.randomUUID() });
          (found.history ||= []).push({ at: new Date().toISOString(), status: found.status, note: 'nudge ' + sid + ' (' + text.length + ' chars)' }); saveTask(root, found, readGoal());
          return { ok: true, text: '已向 worker ' + sid + ' 补发消息（' + text.length + ' 字）' };
        } catch (e) { return { ok: false, text: 'foreman_nudge_worker 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_stop_worker',
      description: '中止一个正在跑的 worker 会话的当前 turn（agent.cancel({kind:"user"})）——用于 runaway/空转/卡死的 worker。只允许主控停自己派出的 worker。',
      parameters: { type: 'object', properties: { session_id: { type: 'string', description: 'worker session id' }, reason: { type: 'string', description: '可选：为什么停' } }, required: ['session_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const sid = String(args.session_id || ''); if (!sid) return { ok: false, text: 'session_id 必填' };
          const leadId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          if (leadId && spawned.has(leadId)) return { ok: false, text: '拒绝：worker 不能停别的 worker' };
          const tasksDir = path.join(root, 'tasks'); let found = null;
          for (const f of fs.readdirSync(tasksDir)) { if (!f.endsWith('.json')) continue; try { const t = JSON.parse(fs.readFileSync(path.join(tasksDir, f), 'utf8')); if (String(t.worker || '').includes(sid)) { found = t; break; } } catch {} }
          if (!found) return { ok: false, text: '拒绝：没有任务卡的 worker 是 ' + sid };
          if (found.leadSessionId && leadId && found.leadSessionId !== leadId) return { ok: false, text: '拒绝：这张卡的主控不是 ' + leadId };
          const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          let ag = null; try { if (agents && typeof agents.get === 'function') ag = agents.get(sid); } catch {}
          if (!ag) return { ok: false, text: 'worker ' + sid + ' 不在内存里' };
          const target = (typeof ag.cancel === 'function') ? ag : (ag.agent && typeof ag.agent.cancel === 'function' ? ag.agent : null);
          if (!target) return { ok: false, text: 'worker handle 没有 cancel（keys=' + Object.keys(ag).join(',') + '）' };
          target.cancel({ kind: 'user' });
          (found.history ||= []).push({ at: new Date().toISOString(), status: found.status, note: 'stop ' + sid + (args.reason ? ' : ' + String(args.reason).slice(0, 120) : '') }); saveTask(root, found, readGoal());
          return { ok: true, text: '已请求中止 worker ' + sid + ' 的当前 turn（cancel kind=user）' };
        } catch (e) { return { ok: false, text: 'foreman_stop_worker 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_archive_worker',
      description: '归档一个用完的 worker 会话（workspaceRegistry.archiveSession）→ 它从 DSH 会话列表隐藏（不删文件）。undo=true 可取消归档。只归档自己 spawn 的 worker，不要归档用户自己在用的会话。',
      parameters: { type: 'object', properties: { session_id: { type: 'string', description: 'worker session id' }, undo: { type: 'boolean', description: 'true = 取消归档' } }, required: ['session_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const reg = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
          if (!reg) return { ok: false, text: 'workspaceRegistry 不可用' };
          const id = String(args.session_id || '');
          if (!id) return { ok: false, text: 'session_id 必填' };
          if (args.undo) { if (typeof reg.unarchiveSession === 'function') await reg.unarchiveSession(id); return { ok: true, text: '已取消归档 ' + id }; }
          if (typeof reg.archiveSession !== 'function') return { ok: false, text: 'workspaceRegistry 没有 archiveSession' };
          await reg.archiveSession(id);
          return { ok: true, text: '已归档 ' + id + '（从 DSH 会话列表隐藏；文件还在，可 undo）' };
        } catch (e) { return { ok: false, text: 'foreman_archive_worker 失败: ' + String(e.stack || e.message || e).slice(0, 800) }; }
      },
    },
    {
      name: 'foreman_cost',
      description: '成本表：① DSH 云端用量/记账成本（.dshw-usage.json 的 events）按天×模型 + 合计 + 今日 + 余额；② 本地 Qwen token 用量（扫 ~/.dsh/sessions 的 assistant usage，provider local/qwen4-local）按天 + 合计；③ 粗估省下多少（本地 tokens × 同期云端 deepseek-flash 均价）。',
      parameters: { type: 'object', properties: { days: { type: 'number', description: '回看天数（默认 7）' } }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) { try { const days = Math.max(1, Math.min(90, Number(args.days) || 7)); const c = costReport(cfg, days); const lu = scanLocalUsage(cfg, days, root); return { ok: c.ok, text: c.text + '\n\n' + lu.text }; } catch (e) { return { ok: false, text: 'foreman_cost 失败: ' + String(e.message || e) }; } },
    },
    {
      name: 'foreman_plan_create',
      description: '把「自我迭代总目标」拆成结构化的任务计划（任务拆分 DAG）：items 是有依赖的任务项（id 可省略自动 P1..Pn；title/description/accept/dependsOn/inputs/deliverables/budget/stop）。写入 <root>/plan.json。计划存在且 enforce=true 时，foreman_spawn_worker 会硬性拒绝任何未关联计划项（或依赖未完成）的任务卡；worker 不能改计划。已有计划需传 replace:true 才覆盖。',
      parameters: { type: 'object', properties: {
        title: { type: 'string', description: '计划标题（可选）' },
        goal: { type: 'string', description: '总目标文本；省略则用已设置的自我迭代总目标' },
        enforce: { type: 'boolean', description: 'true（默认）= 强制执行：spawn 只允许关联本计划的 ready 任务项' },
        autoAdvance: { type: 'boolean', description: 'true（默认）= 任务卡 accepted 后自动把计划项标 done，并自动生成下一张 ready 任务卡' },
        repo: { type: 'string', description: '可选：git 仓库绝对路径（如 D:/HarnessWork/engine-2060）。isolate=true 时每个任务会从 base 分支创建独立 branch + worktree' },
        isolate: { type: 'boolean', description: 'true = 写入隔离：每个 worker 在独立 git worktree/branch 中开发并提交；requiresReview 默认随之为 true；accepted 时自动合并回 base' },
        requiresReview: { type: 'boolean', description: 'true = accepted 前必须有独立只读评审（clean + 绑定当前 HEAD）；默认 = isolate' },
        replace: { type: 'boolean', description: 'true = 覆盖已有计划（旧任务卡不再关联新计划）' },
        items: { type: 'array', description: '任务拆分列表（按执行顺序，最多 50 项）', items: { type: 'object', properties: {
          id: { type: 'string', description: '可选；缺省 P1..Pn' },
          title: { type: 'string' },
          description: { type: 'string', description: '给 worker 的详细目标/输入/边界（会作为任务卡 goal）' },
          accept: { ...ARR, description: '验收线（会作为任务卡 accept）' },
          dependsOn: { ...ARR, description: '前置计划项 id 列表（全部 done 后才 ready）' },
          inputs: { ...ARR }, deliverables: { ...ARR }, budget: { type: 'string' }, stop: { ...ARR },
        }, required: ['title'], additionalProperties: false } },
      }, required: ['items'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          if (callerIsWorker(exec)) return { ok: false, text: '拒绝：worker 不能创建/修改自我迭代计划（只有主脑能拆任务）' };
          const old = readPlan();
          if (old && !args.replace) return { ok: false, text: '已存在自我迭代计划 ' + old.id + '（' + renderPlan(old) + '）。\n如确认覆盖请传 replace:true。' };
          if (!Array.isArray(args.items) || !args.items.length) return { ok: false, text: 'items 不能为空（至少一个任务项）' };
          if (args.items.length > 50) return { ok: false, text: 'items 最多 50 项' };
          const goalText = String(args.goal || '').trim() || readGoal().text;
          if (!goalText) return { ok: false, text: '没有总目标：请先 foreman_goal_set 设置自我迭代总目标，或在 args.goal 里给出计划目标。' };
          const isolate = args.isolate === true;
          const repo = String(args.repo || '').trim().replace(/\\/g, '/');
          if (isolate && !repo) return { ok: false, text: 'isolate=true 需要 repo（git 仓库绝对路径）' };
          const requiresReview = args.requiresReview != null ? args.requiresReview !== false : isolate;
          const now = new Date().toISOString();
          const items = [];
          const seen = new Set();
          args.items.forEach((raw, i) => {
            const r = raw && typeof raw === 'object' ? raw : {};
            const id = r.id != null && String(r.id).trim() ? String(r.id).trim() : ('P' + (i + 1));
            if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) throw new Error('计划项 id 非法: ' + id + '（只允许字母数字_-，1-16 字符）');
            if (seen.has(id)) throw new Error('计划项 id 重复: ' + id);
            seen.add(id);
            const title = String(r.title || '').trim();
            if (!title) throw new Error('计划项 ' + id + ' 的 title 不能为空');
            items.push({
              id, title: title.slice(0, 200), description: String(r.description || title).slice(0, 4000),
              inputs: toArr(r.inputs), deliverables: toArr(r.deliverables), accept: toArr(r.accept),
              budget: String(r.budget || ''), stop: toArr(r.stop), dependsOn: toArr(r.dependsOn).map(String),
              status: 'pending', taskId: '', evidence: '', note: '', createdAt: now, updatedAt: now,
            });
          });
          const byId = new Map(items.map((x) => [x.id, x]));
          for (const it of items) {
            for (const d of it.dependsOn) {
              if (d === it.id) throw new Error('计划项 ' + it.id + ' 不能依赖自己');
              if (!byId.has(d)) throw new Error('计划项 ' + it.id + ' 依赖不存在的项: ' + d);
            }
          }
          const mark = new Map();
          const visit = (id) => {
            const st = mark.get(id);
            if (st === 1) throw new Error('计划依赖存在环: ' + id);
            if (st === 2) return;
            mark.set(id, 1);
            for (const d of byId.get(id).dependsOn) visit(d);
            mark.set(id, 2);
          };
          for (const it of items) visit(it.id);
          const plan = {
            id: 'plan-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex'),
            title: String(args.title || '自我迭代计划').slice(0, 200), goal: goalText,
            status: 'active', enforce: args.enforce !== false, autoAdvance: args.autoAdvance !== false,
            repo, isolate, requiresReview, autoMerge: isolate && requiresReview,
            createdAt: now, updatedAt: now, items,
          };
          savePlan(plan);
          return { ok: true, text: '已创建自我迭代计划（任务拆分 ' + items.length + ' 项）\n\n' + renderPlan(plan) + '\n\n→ 用 foreman_plan_next 为第一个 ready 项生成任务卡，再 foreman_spawn_worker 派活；之后每张卡 accepted 会自动推进下一项。' };
        } catch (e) { return { ok: false, text: 'foreman_plan_create 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_plan_get',
      description: '查看当前自我迭代计划（任务拆分 DAG）：总目标、enforce/autoAdvance、进度 done/total、每个计划项状态（pending/in_progress/done/blocked）、依赖、绑定任务卡、ready 标记、evidence/note、下一可执行项。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute() {
        try { const plan = readPlan(); if (!plan) return { ok: true, text: '还没有自我迭代计划。主脑可用 foreman_plan_create 把总目标拆成带依赖的任务项。' }; return { ok: true, text: renderPlan(plan) }; }
        catch (e) { return { ok: false, text: 'foreman_plan_get 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_plan_next',
      description: '按计划推进：为第一个 ready（pending 且所有 dependsOn 已 done）的计划项生成任务卡并绑定（项状态→in_progress）。若已有进行中/待派发的计划任务卡则直接返回它，不重复建卡。worker 不能调用。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          if (callerIsWorker(exec)) return { ok: false, text: '拒绝：worker 不能调用 foreman_plan_next（只有主脑能拆/派任务）' };
          const plan = readPlan();
          if (!plan) return { ok: false, text: '还没有自我迭代计划；先 foreman_plan_create。' };
          if (plan.status === 'done') return { ok: false, text: '自我迭代计划已完成（' + plan.id + '）。' };
          const pg = planProgress(plan);
          if (pg.activeTaskId) {
            const ex = readAllTasks().find((x) => x.id === pg.activeTaskId);
            if (ex && ['created', 'dispatched', 'reported'].includes(ex.status)) {
              let txt = '当前已有进行中任务卡 ' + ex.id + ' [' + ex.status + '] ' + ex.title + '\n\n' + renderCard(ex, readGoal());
              if (ex.status === 'created') txt += '\n\n→ 用 foreman_spawn_worker(task_id="' + ex.id + '") 派活。';
              return { ok: true, text: txt };
            }
          }
          const ready = planReadyItems(plan);
          if (!ready.length) return { ok: false, text: '没有可执行的下一项（可能全部 blocked 或依赖未完成）。\n' + renderPlan(plan) };
          const it = ready[0];
          const t = createTaskFromPlanItem(plan, it);
          it.taskId = t.id; it.status = 'in_progress'; it.updatedAt = new Date().toISOString();
          savePlan(plan);
          return { ok: true, text: '已为计划项 ' + it.id + ' 生成任务卡 ' + t.id + '\n\n' + renderCard(t, readGoal()) + '\n\n→ 用 foreman_spawn_worker(task_id="' + t.id + '") 派活。' };
        } catch (e) { return { ok: false, text: 'foreman_plan_next 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_plan_update',
      description: '主脑手动修正计划项：item_id 必填；可改 status（pending/in_progress/blocked/done；done 需要 evidence）、note、evidence、title。把项重置为 pending 会清空 taskId 以便重新生成任务卡。worker 不能调用。',
      parameters: { type: 'object', properties: {
        item_id: { type: 'string', description: '计划项 id，如 P1' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'blocked', 'done'], description: '可选' },
        evidence: { type: 'string' }, note: { type: 'string' }, title: { type: 'string' },
      }, required: ['item_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          if (callerIsWorker(exec)) return { ok: false, text: '拒绝：worker 不能修改自我迭代计划' };
          const plan = readPlan(); if (!plan) return { ok: false, text: '还没有自我迭代计划。' };
          const it = plan.items.find((x) => x.id === String(args.item_id || ''));
          if (!it) return { ok: false, text: '计划项不存在: ' + args.item_id };
          if (args.status != null) {
            const st = String(args.status);
            if (!['pending', 'in_progress', 'blocked', 'done'].includes(st)) return { ok: false, text: '未知状态: ' + st };
            if (st === 'done') {
              const ev = String(args.evidence != null ? args.evidence : (it.evidence || '')).trim();
              if (!ev) return { ok: false, text: '把计划项设为 done 需要 evidence（真实数字/证据）' };
              it.evidence = ev.slice(0, 2000);
            }
            if (st === 'pending') { it.taskId = ''; }
            it.status = st; it.updatedAt = new Date().toISOString();
            if (st === 'done' && plan.items.every((x) => x.status === 'done')) plan.status = 'done';
            else if (st !== 'done') plan.status = 'active';
          }
          if (args.note !== undefined) it.note = String(args.note);
          if (args.evidence !== undefined) it.evidence = String(args.evidence).slice(0, 2000);
          if (args.title !== undefined && String(args.title).trim()) it.title = String(args.title).trim().slice(0, 200);
          savePlan(plan);
          return { ok: true, text: '已更新计划项 ' + it.id + '\n' + renderPlan(plan) };
        } catch (e) { return { ok: false, text: 'foreman_plan_update 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_task_review',
      description: '主脑对带写入隔离（isolate worktree/branch）的任务做独立只读评审：插件读取该任务分支相对 base 的已提交 diff，调用评审模型（全新独立上下文、没有任何工具、不能改文件），输出 verdict clean/issues 并把 review 绑定到当前 HEAD commit。accept 硬门禁要求 review.verdict=clean 且 commit 等于当前 HEAD；worker 新 commit 后旧评审自动过期需重评。默认用 spawn 时捕获的主脑模型；可用 provider/model 覆盖。worker 不能调用。',
      parameters: { type: 'object', properties: {
        task_id: { type: 'string', description: '任务卡 id' },
        provider: { type: 'string', description: '可选：评审模型 provider（默认用 spawn 时捕获的主脑模型）' },
        model: { type: 'string', description: '可选：评审模型 model' },
      }, required: ['task_id'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          if (callerIsWorker(exec)) return { ok: false, text: '拒绝：worker 不能调用评审（只有主脑能发起独立评审）' };
          const callerId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          const t = loadTask(root, args.task_id);
          if (t.leadSessionId && callerId && callerId !== String(t.leadSessionId)) return { ok: false, text: '拒绝：只有这张卡的主脑 ' + t.leadSessionId + ' 能发起评审' };
          if (!t.isolation) return { ok: false, text: '该任务没有隔离 worktree（不是 isolate 任务），无法评审 diff。' };
          const rv = await runReview(t, { provider: args.provider, model: args.model, exec });
          if (!rv.ok) return { ok: false, text: 'foreman_task_review: ' + String(rv.text || '评审失败') };
          const findings = (rv.review.findings || []).slice(0, 10).map((f) => '- [' + (f.severity || '?') + '] ' + (f.file || '') + (f.line ? ':' + f.line : '') + ' — ' + (f.issue || '')).join('\n');
          return { ok: true, text: '独立评审完成（' + rv.review.provider + '/' + rv.review.model + '）: ' + rv.verdict + ' · commit ' + String(rv.head).slice(0, 12) + ' · ' + String(rv.review.summary || '') + (findings ? ('\n' + findings) : '') + (rv.verdict === 'clean' ? '\nverdict=clean 且绑定当前 HEAD，可 foreman_task_update(status="accepted") 验收（会自动合并回 base）。' : '\nverdict=issues：请退回/让 worker 修复并重新 commit，再重新评审。') };
        } catch (e) { return { ok: false, text: 'foreman_task_review 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_list_peers',
      description: '内置跨会话通信（无需另装 dsh-agent-message）：列出大肥鱼产线里的主脑与 worker 会话（任务卡 / 状态 / 主脑 session id / worker session id / 是否在线）。之后可用 foreman_send_message 在这些会话间发消息。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute() {
        try {
          const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          const alive = (sid) => { try { return !!(sid && agents && typeof agents.get === 'function' && agents.get(sid)); } catch { return false; } };
          const tasks = readAllTasks().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
          const l = ['大肥鱼产线会话（主脑 ↔ worker）']; let n = 0;
          for (const t of tasks.slice(0, 20)) {
            const wid = sidOfTask(t); if (!wid && !t.leadSessionId) continue;
            n++;
            l.push('- ' + t.id + ' [' + t.status + '] ' + String(t.title || '').slice(0, 60));
            l.push('    主脑: ' + (t.leadSessionId || '—') + (t.leadSessionId ? (alive(t.leadSessionId) ? ' (在线)' : ' (离线/未知)') : ''));
            l.push('    worker: ' + (wid || '—') + (wid ? (alive(wid) ? ' (在线)' : ' (离线/未知)') : ''));
          }
          if (!n) l.push('（还没有带会话的任务记录）');
          l.push('发消息：foreman_send_message(to="<完整 session id>", content="...")；只允许在自己的主脑 ↔ worker 之间发。');
          return { ok: true, text: l.join('\n') };
        } catch (e) { return { ok: false, text: 'foreman_list_peers 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_send_message',
      description: '内置跨会话发消息（无需另装 dsh-agent-message）：给指定 session id 投递一条消息（followup 新 turn；目标不在内存时自动 resume 后投递）。目标正忙或短时间多条消息会经发件箱合并成一条（默认 ≥2 条 / 800ms 窗口），在目标空闲后一次送达，避免堆出 N 个回合浪费 token。安全范围：worker 只能发给自己的主脑，主脑只能发给自己任务卡上的 worker。先可用 foreman_list_peers 查看可联系的会话。',
      parameters: { type: 'object', properties: {
        to: { type: 'string', description: '目标会话完整 session id（session-...）' },
        content: { type: 'string', description: '消息正文（≤8000 字）' },
      }, required: ['to', 'content'], additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}, exec) {
        try {
          const callerId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
          const to = String(args.to || '').trim();
          const content = String(args.content || '').trim();
          if (!callerId) return { ok: false, text: '无法识别调用者会话（exec.agent.id 缺失）' };
          if (!/^session-[0-9a-z-]{8,}$/.test(to)) return { ok: false, text: 'to 必须是完整 session id（session-...）' };
          if (to === callerId) return { ok: false, text: '不能发给自己' };
          if (!content) return { ok: false, text: 'content 不能为空' };
          if (content.length > 8000) return { ok: false, text: 'content 过长（≤8000 字）' };
          const tasks = readAllTasks();
          let role = '', prefix = '', cardId = '';
          const myTask = tasks.find((t) => sidOfTask(t) === callerId && String(t.leadSessionId || '') === to);
          if (myTask) { role = 'worker'; cardId = myTask.id; prefix = '【大肥鱼 worker 消息】来自 worker ' + callerId + '（任务卡 ' + myTask.id + '）\n'; }
          if (!role) {
            const targetTask = tasks.find((t) => sidOfTask(t) === to && String(t.leadSessionId || '') === callerId);
            if (targetTask) { role = 'lead'; cardId = targetTask.id; prefix = '【大肥鱼主脑消息】来自主脑 ' + callerId + '（任务卡 ' + targetTask.id + '）\n'; }
          }
          if (!role) return { ok: false, text: '拒绝：只能在自己的主脑 ↔ worker 之间发消息（caller=' + callerId + ', to=' + to + '）。用 foreman_list_peers 查看可联系的会话。' };
          const d = await deliverToSession(to, prefix + content);
          if (!d.ok) return { ok: false, text: 'foreman_send_message 投递失败: ' + d.text };
          return { ok: true, text: '已把消息交给 ' + to + '（' + (role === 'worker' ? '主脑' : 'worker') + '；任务卡 ' + cardId + '）。' + (d.queued ? '目标正忙或合并窗口内：已进入发件箱（当前 ' + d.pending + ' 条等待），空闲后会合并成一条 followup 送达。' : '已 followup 新 turn。') };
        } catch (e) { return { ok: false, text: 'foreman_send_message 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_goal_get',
      description: '读取当前「自我迭代总目标」（text / deadline / accept / updatedAt）。总目标会自动写进每张任务卡、worker prompt 与自动唤醒提示。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute() {
        try {
          const g = readGoal();
          if (!g.text && !g.deadline && !g.accept) return { ok: true, text: '尚未设置自我迭代总目标（' + goalFile + ' 不存在或为空）。用 foreman_goal_set 或 设置页 填写。' };
          const l = ['自我迭代总目标（' + (g.updatedAt || '?') + '）'];
          if (g.text) l.push(g.text);
          if (g.deadline) l.push('期限: ' + g.deadline);
          if (g.accept) l.push('达成标准: ' + g.accept);
          return { ok: true, text: l.join('\n') };
        } catch (e) { return { ok: false, text: 'foreman_goal_get 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_goal_set',
      description: '设置/更新「自我迭代总目标」：text 必填（≤4000 字）、deadline 可选（期限）、accept 可选（达成标准）。clear=true 清空。总目标写入 <root>/goal.json，会自动出现在之后的任务卡、worker prompt 与自动唤醒提示里。',
      parameters: { type: 'object', properties: {
        text: { type: 'string', description: '总目标正文（clear=true 时可不填）' },
        deadline: { type: 'string', description: '期限（可选，如 2027-01-04 或 2027-01-04 08:50）' },
        accept: { type: 'string', description: '达成标准/验收口径（可选）' },
        clear: { type: 'boolean', description: 'true = 清空总目标' },
      }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          if (args.clear === true) { writeGoal({ text: '', deadline: '', accept: '' }); return { ok: true, text: '已清空自我迭代总目标。' }; }
          const text = String(args.text ?? '').trim();
          if (!text) return { ok: false, text: '总目标 text 不能为空（要清空请传 clear:true）' };
          const g = writeGoal({ text, deadline: args.deadline != null ? String(args.deadline) : '', accept: args.accept != null ? String(args.accept) : '' });
          const l = ['已设置自我迭代总目标（' + g.updatedAt + '）', g.text];
          if (g.deadline) l.push('期限: ' + g.deadline);
          if (g.accept) l.push('达成标准: ' + g.accept);
          l.push('之后的任务卡 / worker prompt / 自动唤醒都会带上这个总目标。');
          return { ok: true, text: l.join('\n') };
        } catch (e) { return { ok: false, text: 'foreman_goal_set 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_worker_set',
      description: '选择执行组模型（worker）：传 provider + model（如 openai/gpt-4o、deepseek-account/deepseek-flash、qwen4-local/kvmem-polystrata-qwen4 等，必须是 DSH 已配置/已注册的模型）；同时把模式切到 qwen（主脑 → 指定模型执行组）。list=true 只列出当前可用 provider/model。外部 API Key 在 DSH 自身的模型/供应商设置里配置，本插件不保存密钥。',
      parameters: { type: 'object', properties: {
        provider: { type: 'string', description: 'provider id（DSH 已注册）' },
        model: { type: 'string', description: 'model id' },
        list: { type: 'boolean', description: 'true = 只列出可用 provider/model，不修改设置' },
      }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          const data = await listWorkerModels(true);
          if (!data.ok) return { ok: false, text: 'foreman_worker_set 失败: ' + (data.error || '模型目录不可用') };
          if (args.list === true || (!args.provider && !args.model)) {
            const l = ['DSH 已注册的 provider / 模型：'];
            if (!data.models.length) l.push('（没有枚举到任何模型；请先在 DSH 设置→模型 配置 provider / API Key）');
            for (const m of data.models) l.push('- ' + m.provider + ' / ' + m.model + (m.name && m.name !== m.model ? ('  (' + m.name + ')') : ''));
            for (const er of (data.errors || [])) l.push('- ' + er.provider + ' 模型枚举失败: ' + er.error);
            l.push('当前 worker：' + data.current.provider + ' / ' + data.current.model);
            return { ok: true, text: l.join('\n') };
          }
          const provider = String(args.provider || '').trim();
          const model = String(args.model || '').trim();
          if (!provider || !model) return { ok: false, text: 'provider 与 model 必须同时提供（或传 list:true 只看列表）' };
          if (data.providers && data.providers.length && !data.providers.some((p) => p.id === provider)) return { ok: false, text: 'provider 未注册: ' + provider + '。已注册: ' + data.providers.map((p) => p.id).join(', ') };
          const err = (data.errors || []).find((e) => e.provider === provider);
          if (err) return { ok: false, text: '该 provider 的模型目录枚举失败，无法确认模型: ' + provider + ' — ' + err.error };
          if (data.models && data.models.length && !data.models.some((m) => m.provider === provider && m.model === model)) {
            const avail = data.models.filter((m) => m.provider === provider).map((m) => m.model).slice(0, 30).join(', ');
            return { ok: false, text: '模型不在 ' + provider + ' 的目录里: ' + model + (avail ? '。可用: ' + avail : '') };
          }
          await writeSettings({ workerProvider: provider, workerModel: model, mode: 'qwen' });
          return { ok: true, text: '已选定 worker 模型：' + provider + ' / ' + model + '，并把执行组模式切到 qwen（主脑 → 指定模型执行组）。之后 foreman_spawn_worker 会使用它；自动续写也仅对这类 worker 生效。' };
        } catch (e) { return { ok: false, text: 'foreman_worker_set 失败: ' + String(e.message || e) }; }
      },
    },
    {
      name: 'foreman_mode',
      description: '查看或切换执行组模式：qwen = 主脑指挥设置里选定的 worker 模型（默认 qwen4-local / kvmem-polystrata-qwen4；可用设置页或 foreman_worker_set 选 GPT / DeepSeek / 千问等 DSH 已配置模型）；self = 主脑用当前会话同一 provider/model 派生 fresh 子代理。只影响之后 foreman_spawn_worker 派出的 worker，不改变已有 worker。',
      parameters: { type: 'object', properties: { mode: { type: 'string', enum: ['qwen', 'self'], description: '省略 = 只查看；传 qwen/self = 切换执行组模式' } }, additionalProperties: false },
      output: OUTPUT,
      async execute(args = {}) {
        try {
          if (args.mode != null) writeMode(String(args.mode));
          const mode = readMode();
          const ws = readSettings();
          return { ok: true, text: '当前执行组模式：' + mode + '（' + modeLabel(mode) + '）；worker 模型：' + ws.workerProvider + ' / ' + ws.workerModel + (args.mode != null ? '，已保存到 ' + settingsFile : '') + '。只影响之后 spawn 的 worker。' };
        } catch (e) { return { ok: false, text: 'foreman_mode 失败: ' + String(e.message || e) }; }
      },
    },
  ];

  for (const def of defs) {
    try {
      ctx.effect(() => ctx.tools.register(def), 'foreman tool: ' + def.name);
    } catch (e) {
      try { ctx.logger?.warn?.('foreman tool skipped: ' + def.name + ': ' + String(e?.message || e)); } catch {}
    }
  }

  // --- UI backend: same-origin JSON routes consumed by our client.js Settings page ---
  try {
    ctx.on('webserver/request', async (request, response, next) => {
      let u;
      try { u = new URL(request.url || '/', 'http://127.0.0.1'); } catch { return next(); }
      if (!u.pathname.startsWith('/foreman/api/') && !u.pathname.startsWith('/bigfatfish/api/')) return next();
      const apiPath = u.pathname.replace(/^\/bigfatfish\/api/, '/foreman/api');
      try {
        if (apiPath === '/foreman/api/state' && request.method === 'GET') {
          return sendJson(response, 200, uiState());
        }
        if (apiPath === '/foreman/api/models' && request.method === 'GET') {
          const force = u.searchParams.get('refresh') === '1';
          const data = await listWorkerModels(force);
          return sendJson(response, data.ok ? 200 : 503, data);
        }
        if (apiPath === '/foreman/api/goal' && request.method === 'GET') {
          return sendJson(response, 200, { ok: true, goal: readGoal() });
        }
        if (apiPath === '/foreman/api/goal' && request.method === 'POST') {
          const body = await readJsonBody(request);
          if (body && body.clear === true) writeGoal({ text: '', deadline: '', accept: '' });
          else {
            const text = String(body && body.text != null ? body.text : '').trim();
            if (!text && !(body && (String(body.deadline || '').trim() || String(body.accept || '').trim()))) throw new Error('总目标 text 不能为空（要清空请传 clear:true）');
            writeGoal({ text, deadline: body && body.deadline != null ? String(body.deadline) : '', accept: body && body.accept != null ? String(body.accept) : '' });
          }
          return sendJson(response, 200, uiState());
        }
        if (apiPath === '/foreman/api/mode' && request.method === 'POST') {
          const body = await readJsonBody(request);
          writeMode(String(body.mode || ''));
          return sendJson(response, 200, uiState());
        }
        if (apiPath === '/foreman/api/settings' && request.method === 'POST') {
          const body = await readJsonBody(request);
          await writeSettings(body);
          return sendJson(response, 200, uiState());
        }
        return sendJson(response, 404, { ok: false, error: 'unknown foreman api' });
      } catch (e) {
        return sendJson(response, 400, { ok: false, error: String(e?.message || e) });
      }
    });
  } catch (e) {
    try { ctx.logger?.warn?.('foreman ui route failed: ' + String(e?.message || e)); } catch {}
  }

  // --- integrated auto-continue: only for Qwen workers, only while enabled+mode=qwen+autoContinue ---
  const autoStates = new WeakMap();
  function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const k of Object.keys(value)) deepFreeze(value[k]);
    }
    return value;
  }
  function makeContinueMessage(text) {
    return deepFreeze({ id: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'bigfatfish-continue' } });
  }
  try {
    ctx.on('agent/request-finish', async (payload, next) => {
      let action;
      try { action = await next(); } catch (e) { throw e; }
      try {
        const agent = payload && payload.agent;
        if (!agent) return action;
        let st = autoStates.get(agent);
        if (!st) { st = { streak: 0, pending: false, pendingId: 0 }; autoStates.set(agent, st); }
        const reason = payload.reason;
        // v0.9.7: remember a failed lightweight lead (e.g. out of balance -> LLM error) so the loop backs off
        // and caps lead creation instead of spawning N lead sessions while there is no quota.
        try {
          const rk = reason && reason.kind ? String(reason.kind) : '';
          if (rk === 'error' || rk === 'aborted' || rk === 'blocked') {
            const ls = readLoopState(); const lw = ls.lastLightweightLead;
            if (lw && String(lw.sid) === String(agent.id || '')) {
              const msg = String((reason && reason.failure && reason.failure.message) || (reason && reason.error && reason.error.message) || rk).slice(0, 240);
              lw.failedAt = new Date().toISOString(); lw.failReason = msg;
              ls.lastLightweightLead = lw; writeLoopState(ls);
              try { ctx.logger?.warn?.('bigfatfish lightweight lead failed (' + rk + '): ' + msg + ' -> backoff ' + readSettings().autoLoopLeadBackoffMs + 'ms'); } catch {}
            }
          }
        } catch {}
        if (!reason || reason.kind !== 'max-tokens') { if (!st.pending) st.streak = 0; return action; }
        if (action !== undefined) return action;
        const s = readSettings();
        if (!s.enabled || s.mode !== 'qwen' || !s.autoContinue) return action;
        // Only workers spawned by this plugin in worker mode (never the lead session, never self-mode subagents).
        // So GPT / DeepSeek / Qwen workers chosen as the worker model all get auto-continue, lead/self do not.
        if (spawnedModes.get(String(agent.id)) !== 'qwen') return action;
        if (typeof agent.whenIdle !== 'function' || typeof agent.followup !== 'function') return action;
        st.streak += 1;
        if (st.streak > s.maxContinuations) {
          try { ctx.logger?.warn?.('bigfatfish: auto-continue max reached (' + s.maxContinuations + ') for ' + agent.id); } catch {}
          return action;
        }
        st.pending = true; st.pendingId += 1;
        const myId = st.pendingId, signal = payload.signal, streak = st.streak;
        Promise.resolve(agent.whenIdle()).then(() => {
          if (st.pendingId !== myId || !st.pending) return;
          st.pending = false;
          if (signal && signal.aborted) return;
          const s2 = readSettings();
          if (!s2.enabled || s2.mode !== 'qwen' || !s2.autoContinue) { st.streak = 0; return; }
          agent.followup(makeContinueMessage(s2.continuePrompt));
          try { ctx.logger?.info?.('bigfatfish: auto-continue ' + streak + '/' + s2.maxContinuations + ' -> ' + agent.id); } catch {}
        }).catch((e) => {
          if (st.pendingId === myId) st.pending = false;
          try { ctx.logger?.warn?.('bigfatfish auto-continue failed: ' + String(e?.message || e)); } catch {}
        });
      } catch (e) {
        try { ctx.logger?.warn?.('bigfatfish auto-continue handler: ' + String(e?.message || e)); } catch {}
      }
      return action;
    });
    ctx.on('agent/inbox/inserted', (payload) => {
      const agent = payload && payload.agent, msg = payload && payload.message;
      if (!agent || !msg) return;
      if (msg.source && msg.source.kind === 'bigfatfish-continue') return;
      const st = autoStates.get(agent);
      if (st && st.pending) { st.pendingId += 1; st.pending = false; st.streak = 0; }
    });
  } catch (e) {
    try { ctx.logger?.warn?.('bigfatfish auto-continue setup failed: ' + String(e?.message || e)); } catch {}
  }

  // --- v0.9.4 auto-loop monitor: dynamic timer (<=5s), loopTick() applies interval + grace + caps ---
  try {
    let loopTimer = null, loopDisposed = false;
    const scheduleLoop = () => {
      if (loopDisposed) return;
      let iv = 15000; try { iv = readSettings().autoLoopIntervalMs; } catch {}
      const delay = Math.max(100, Math.min(5000, iv));
      loopTimer = setTimeout(() => { try { void loopTick(); } catch {} scheduleLoop(); }, delay);
      if (loopTimer && typeof loopTimer.unref === 'function') loopTimer.unref();
    };
    scheduleLoop();
    try { ctx.effect(() => () => { loopDisposed = true; if (loopTimer) clearTimeout(loopTimer); }, 'foreman auto-loop monitor'); } catch {}
  } catch (e) {
    try { ctx.logger?.warn?.('bigfatfish auto-loop monitor setup failed: ' + String(e?.message || e)); } catch {}
  }
}
