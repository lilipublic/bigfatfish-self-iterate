// BigFatFish Self-Iterate（大肥鱼 · 自我迭代）— local orchestrator–worker plugin for DSH
// 任务卡 + 验收门 + 成本表. Local-first; no network calls.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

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
    return { mode, enabled, autoContinue, maxContinuations, continuePrompt: cp, workerProvider: wp, workerModel: wm };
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
    j.updatedAt = new Date().toISOString();
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(j, null, 2) + '\n', 'utf8');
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
  async function deliverToSession(sid, text) {
    const r = await resolveAgent(sid);
    if (r.error) return { ok: false, text: r.error };
    const target = agentTarget(r.ag);
    if (!target) return { ok: false, text: '目标会话没有 followup 接口（keys=' + Object.keys(r.ag || {}).join(',') + '）' };
    target.followup({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' }, id: crypto.randomUUID() });
    return { ok: true, text: '' };
  }
  function sidOfTask(t) { return (String((t && t.worker) || '').match(/session-[0-9a-f-]{36}/) || [''])[0]; }
  function readAllTasks() {
    const dir = path.join(root, 'tasks'); const out = [];
    try { for (const f of fs.readdirSync(dir)) { if (!f.endsWith('.json')) continue; try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch {} } } catch {}
    return out;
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
      description: '大肥鱼建一张任务卡（一任务一卡）：写清目标、输入路径、交付物、验收线、预算/停手。返回任务 id + 整张卡（会自动带上自我迭代总目标）。建完用 foreman_spawn_worker 派给执行组（或内置的 foreman_send_message 发给已有会话）；验收用 foreman_task_update(status=accepted/rejected, evidence=...)。',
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
          const goal = readGoal();
          saveTask(root, t, goal);
          const goalHint = goal.text ? '' : '\n\n提示：还没有设置「自我迭代总目标」，可在 设置 → 大肥鱼 · 自我迭代 里填写（或调 foreman_goal_set）。';
          return { ok: true, text: '已建任务卡 ' + t.id + '（' + path.join(root, 'tasks', t.id + '.md') + '）\n\n' + renderCard(t, goal) + '\n\n→ 用 foreman_spawn_worker 派给执行组，或用内置 foreman_send_message 发给已有执行会话。' + goalHint };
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
          const now = new Date().toISOString();
          if (args.status) { if (!STATUSES.includes(args.status)) throw new Error('未知状态: ' + args.status); t.status = args.status; }
          if (args.evidence !== undefined) t.evidence = String(args.evidence);
          if (args.note !== undefined) t.note = String(args.note);
          if (args.report !== undefined) { if (!t.reportPath) t.reportPath = path.join(root, 'tasks', t.id + '.report.md'); fs.writeFileSync(t.reportPath, String(args.report), 'utf8'); if (!args.status) t.status = 'reported'; }
          if (t.status === 'accepted' && !String(t.evidence || '').trim()) throw new Error('验收门: accepted 必须提供非空 evidence（真实数字/证据路径）');
          if (t.status === 'rejected' && !String(t.evidence || t.note || '').trim()) throw new Error('退回必须给 evidence 或 note：哪条验收线没过');
          (t.history ||= []).push({ at: now, status: t.status, evidence: args.evidence || undefined, note: args.note || undefined });
          saveTask(root, t, readGoal());
          try {
            const callerId = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
            if (readEnabled() && (t.status === 'reported' || t.status === 'blocked') && t.leadSessionId && callerId !== String(t.leadSessionId)) {
              const ag = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
              const lead = ag && typeof ag.get === 'function' ? ag.get(t.leadSessionId) : undefined;
              if (lead && typeof lead.followup === 'function') {
                const wid = (String(t.worker || '').match(/session-[0-9a-f-]{36}/) || [''])[0];
                const gw = readGoal();
                const gNote = gw.text ? ('\n当前自我迭代总目标: ' + String(gw.text).slice(0, 800) + (gw.deadline ? ('（期限 ' + gw.deadline + '）') : '') + '\n请对照总目标验收，并决定下一张卡。') : '';
                lead.followup({ role: 'user', content: [{ type: 'text', text: '【大肥鱼自动唤醒】任务卡 ' + t.id + ' → ' + t.status + '。\n证据: ' + String(t.evidence || '（无）').slice(0, 1500) + '\n请验收：foreman_task_get(id) → foreman_task_update(id, status=accepted|rejected, evidence=...) → foreman_archive_worker(session_id=' + (wid || '?') + ') → 下一张卡。' + gNote }], source: { kind: 'user' }, id: crypto.randomUUID() });
              }
            }
          } catch {}
          return { ok: true, text: '已更新 ' + t.id + ' → [' + t.status + ']\n证据: ' + (t.evidence || '（无）') + '\n备注: ' + (t.note || '（无）') + '\n文件: ' + path.join(root, 'tasks', t.id + '.md') };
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
          if (t.status === 'dispatched' && !args.force) return { ok: false, text: '拒绝：任务卡 ' + t.id + ' 已经是 dispatched（可能已有 worker 在跑）；不许重复 spawn。确实要重派请传 force:true' };
          const agents = (typeof ctx.get === 'function' ? ctx.get('agents') : undefined) || ctx.agents;
          if (!agents || typeof agents.create !== 'function') return { ok: false, text: 'ctx.agents 不可用' };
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
          const opts = { sessionId: sid, meta: { cwd: 'D:\\HarnessWork', agentPreset: 'standard', ...(leadId ? { parentSession: leadId } : {}) }, agentOptions };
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
          const replyRule = leadId ? ('回报写到 ' + t.reportPath + '，并调用 foreman_task_update 把本卡 status 设为 reported、evidence 填关键数字（这会自动唤醒主控 ' + leadId + ' 来验收）。过程中如需给主脑发消息/汇报进度，用本插件内置工具 foreman_send_message（to="' + leadId + '"、content="≤10 行摘要"）；不要依赖外部插件，不要用别的工具乱发，也**不要再 spawn worker**。结束后由主控从任务卡状态取结果。') : ('回报写到 ' + t.reportPath + '，然后回一句 ≤10 行摘要。');
          const text = '【大肥鱼任务卡 ' + t.id + '】请先 read 整张卡再按卡执行：' + cardPath + '\n\n' + renderCard(t, readGoal()) + '\n\n' + replyRule + (args.prompt ? '\n' + args.prompt : '');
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
      description: '内置跨会话发消息（无需另装 dsh-agent-message）：给指定 session id 投递一条消息（followup 新 turn；目标不在内存时自动 resume 后投递）。安全范围：worker 只能发给自己的主脑，主脑只能发给自己任务卡上的 worker。先可用 foreman_list_peers 查看可联系的会话。',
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
          return { ok: true, text: '已把消息投递给 ' + to + '（' + (role === 'worker' ? '主脑' : 'worker') + '，followup 新 turn；任务卡 ' + cardId + '）。' };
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
}
