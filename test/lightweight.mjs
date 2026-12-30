// v0.9.6 lightweight lead test: auto-loop starts a FRESH lead session with a compact brief (old heavy lead not nudged)
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-lightweight');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
const leadId = 'session-00000000-0000-4000-8000-000000000021';
const workerId = 'session-00000000-0000-4000-8000-000000000022';
const oldLeadMsgs = [], created = [], freshMsgs = [];
const lead = {
  id: leadId,
  model: { current() { return { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }; } },
  whenIdle() { return Promise.resolve(); },
  followup(msg) { oldLeadMsgs.push(msg.content.map((c) => c.text || '').join('')); },
};
const agents = {
  get(id) { return id === leadId ? lead : undefined; },
  async create(opts) {
    created.push(opts);
    const agent = { id: opts.sessionId, followup(msg) { freshMsgs.push({ sid: opts.sessionId, text: msg.content.map((c) => c.text || '').join('') }); } };
    return { agent };
  },
};
const disposers = [];
const defs = new Map();
const ctx = {
  tools: { register(d) { defs.set(d.name, d); return () => {}; } },
  effect(fn) { const r = fn(); if (typeof r === 'function') disposers.push(r); return r; },
  get(name) { return name === 'agents' ? agents : undefined; },
  on() {}, logger: { info() {}, warn() {} },
};
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ enabled: true, autoLoop: true, autoLoopIntervalMs: 100, autoLoopGraceMs: 0, autoLoopMaxContinues: 50, autoLoopCooldownMs: 0, wakeupMerge: true, wakeupMergeThreshold: 2, wakeupMergeWindowMs: 50 }), 'utf8');
const goal = { text: '把自研引擎做到 G0 验收通过', deadline: '2099-01-01 00:00', accept: 'short_1 对齐', updatedAt: '2026-12-30T14:00:00.000Z' };
fs.writeFileSync(path.join(root, 'goal.json'), JSON.stringify(goal), 'utf8');
const task = { id: 'T20261230-0001-zzzz', title: '已完成任务', goal: 'g', status: 'accepted', worker: 'Worker fresh ' + workerId, leadSessionId: leadId, evidence: 'ev', note: '', createdAt: '2026-12-30T14:00:00.000Z', updatedAt: '2026-12-30T14:10:00.000Z', history: [], accept: [], inputs: [], deliverables: [], budget: '', stop: [] };
fs.writeFileSync(path.join(root, 'tasks', task.id + '.json'), JSON.stringify(task), 'utf8');
const plan = { id: 'plan-L', title: 'plan L', goal: goal.text, status: 'done', enforce: true, autoAdvance: true, items: [{ id: 'P1', title: '做一件事', status: 'done', taskId: task.id, dependsOn: [], accept: [], evidence: 'ev', note: '' }] };
fs.writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan), 'utf8');
apply(ctx, { root });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = true;
function check(name, cond, extra = '') { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) pass = false; }

await sleep(900);
check('L1 fresh lightweight lead session created once', created.length === 1, 'created=' + created.length);
const o = created[0] || {};
check('L2 same lead model (大肥鱼) used', o.agentOptions && o.agentOptions.provider === 'deepseek-account' && o.agentOptions.model === 'deepseek-flash', JSON.stringify(o.agentOptions));
check('L3 new session id + parentSession', typeof o.sessionId === 'string' && o.sessionId.startsWith('session-') && o.meta && o.meta.parentSession === leadId, o.sessionId);
check('L4 fresh session got the compact brief', freshMsgs.length === 1 && freshMsgs[0].sid === o.sessionId && freshMsgs[0].text.includes('轻量主脑') && freshMsgs[0].text.includes('foreman_plan_create') && freshMsgs[0].text.includes('总目标'), freshMsgs.length === 1 ? freshMsgs[0].text.slice(0, 60).replace(/\n/g, ' ') : '');
check('L5 old heavy lead was NOT nudged', oldLeadMsgs.length === 0, 'old=' + oldLeadMsgs.length);
const st = JSON.parse(fs.readFileSync(path.join(root, 'loop-state.json'), 'utf8'));
check('L6 loop-state records lastLightweightLead', st.lastLightweightLead && st.lastLightweightLead.sid === o.sessionId && st.totalNudges === 1, JSON.stringify(st.lastLightweightLead || null));

// mode 'session' -> old behaviour
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ enabled: true, autoLoop: true, autoLoopIntervalMs: 100, autoLoopGraceMs: 0, autoLoopMaxContinues: 50, autoLoopCooldownMs: 0, loopLeadMode: 'session', wakeupMerge: true, wakeupMergeThreshold: 1, wakeupMergeWindowMs: 50 }), 'utf8');
fs.writeFileSync(path.join(root, 'goal.json'), JSON.stringify({ ...goal, updatedAt: '2026-12-30T16:00:00.000Z' }), 'utf8');
await sleep(700);
check('L7 loopLeadMode=session nudges the old lead again', oldLeadMsgs.length === 1 && oldLeadMsgs[0].includes('【大肥鱼自动续轮】'), 'old=' + oldLeadMsgs.length);

// UI state exposes the new settings
const ui = defs.get('foreman_goal_get');
for (const d of disposers) { try { d(); } catch {} }
fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
