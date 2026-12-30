// v0.9.4 auto-loop / stall driver test (no DSH runtime needed)
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-loop');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
const followups = [];
const leadId = 'session-00000000-0000-4000-8000-000000000011';
const workerId = 'session-00000000-0000-4000-8000-000000000012';
const lead = {
  id: leadId,
  whenIdle() { return Promise.resolve(); },
  followup(msg) { followups.push(msg.content.map((c) => c.text || '').join('')); },
};
const agents = { get(id) { return id === leadId ? lead : undefined; }, create() { throw new Error('not used'); } };
const disposers = [];
const defs = new Map();
const ctx = {
  tools: { register(d) { defs.set(d.name, d); return () => {}; } },
  effect(fn) { const r = fn(); if (typeof r === 'function') disposers.push(r); return r; },
  get(name) { return name === 'agents' ? agents : undefined; },
  on() {}, logger: { info() {}, warn() {} },
};
const baseSettings = { enabled: true, autoLoop: true, autoLoopIntervalMs: 100, autoLoopGraceMs: 0, autoLoopMaxContinues: 50, autoLoopCooldownMs: 0, wakeupMerge: true, wakeupMergeThreshold: 1, wakeupMergeWindowMs: 50, loopLeadMode: 'session' };
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(baseSettings), 'utf8');
const goal = { text: '把自研引擎做到 G0 验收通过', deadline: '2099-01-01 00:00', accept: 'short_1 对齐', updatedAt: '2026-12-30T14:00:00.000Z' };
fs.writeFileSync(path.join(root, 'goal.json'), JSON.stringify(goal), 'utf8');
function writePlan(id, status, itemStatus, taskId) {
  const plan = { id, title: 'plan ' + id, goal: goal.text, status, enforce: true, autoAdvance: true, items: [{ id: 'P1', title: '做一件事', status: itemStatus, taskId, dependsOn: [], accept: [], evidence: '', note: '' }] };
  fs.writeFileSync(path.join(root, 'plan.json'), JSON.stringify(plan), 'utf8');
}
function writeTask(id, status, ageMs = 0) {
  const t = { id, title: '任务 ' + id, goal: 'g', status, worker: 'Worker fresh ' + workerId, leadSessionId: leadId, evidence: '', note: '', createdAt: '2026-12-30T14:00:00.000Z', updatedAt: new Date(Date.now() - ageMs).toISOString(), history: [], accept: [], inputs: [], deliverables: [], budget: '', stop: [] };
  fs.writeFileSync(path.join(root, 'tasks', id + '.json'), JSON.stringify(t), 'utf8');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = true;
function check(name, cond, extra = '') { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) pass = false; }

apply(ctx, { root });

// A. plan done + goal set -> auto-loop nudge (once)
writeTask('T20261230-0001-aaaa', 'accepted');
writePlan('plan-A', 'done', 'done', 'T20261230-0001-aaaa');
await sleep(700);
check('A1 plan done -> one auto-loop nudge', followups.length === 1 && followups[0].includes('【大肥鱼自动续轮】') && followups[0].includes('已全部完成'), 'n=' + followups.length + ' ' + String(followups[0] || '').slice(0, 80));
check('A2 nudge tells lead to create next plan', followups[0] && followups[0].includes('foreman_plan_create'), '');
await sleep(500);
check('A3 no repeat nudge for same state', followups.length === 1, 'n=' + followups.length);

// B. new plan active, task card created but not dispatched -> spawn nudge
writeTask('T20261230-0001-bbbb', 'created');
writePlan('plan-B', 'active', 'in_progress', 'T20261230-0001-bbbb');
await sleep(700);
check('B1 created task -> spawn nudge', followups.length === 2 && followups[1].includes('还没有派活') && followups[1].includes('foreman_spawn_worker'), 'n=' + followups.length + ' ' + String(followups[1] || '').slice(0, 80));

// C. fresh reported -> no loop nudge (the task_update auto-wakeup already notifies the lead)
writeTask('T20261230-0001-bbbb', 'reported', 0);
await sleep(300);
check('C0 fresh reported -> no duplicate review nudge', followups.length === 2, 'n=' + followups.length);
// C1. stale reported (>= 2 min old, wakeup missed) -> review nudge
writeTask('T20261230-0001-bbbb', 'reported', 180000);
await sleep(700);
check('C1 stale reported task -> review nudge', followups.length === 3 && followups[2].includes('还没有验收'), 'n=' + followups.length + ' ' + String(followups[2] || '').slice(0, 80));

// D. autoLoop off -> silent
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ ...baseSettings, autoLoop: false }), 'utf8');
writeTask('T20261230-0001-bbbb', 'dispatched');
await sleep(600);
check('D1 autoLoop off -> no nudge', followups.length === 3, 'n=' + followups.length);

// E. deadline passed -> silent even with autoLoop on
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ ...baseSettings, autoLoop: true }), 'utf8');
fs.writeFileSync(path.join(root, 'goal.json'), JSON.stringify({ ...goal, deadline: '2020-01-01 00:00', updatedAt: '2026-12-30T14:30:00.000Z' }), 'utf8');
writePlan('plan-E', 'done', 'done', 'T20261230-0001-bbbb');
writeTask('T20261230-0001-bbbb', 'accepted');
await sleep(700);
check('E1 deadline passed -> no nudge', followups.length === 3, 'n=' + followups.length);

// F. goal updated (new goal stamp) + active plan item ready without task -> plan_next nudge
fs.writeFileSync(path.join(root, 'goal.json'), JSON.stringify({ ...goal, deadline: '2099-01-01 00:00', updatedAt: '2026-12-30T15:00:00.000Z' }), 'utf8');
const planF = { id: 'plan-F', title: 'plan F', goal: goal.text, status: 'active', enforce: true, autoAdvance: true, items: [{ id: 'P1', title: '待生成任务卡', status: 'pending', taskId: '', dependsOn: [], accept: [], evidence: '', note: '' }] };
fs.writeFileSync(path.join(root, 'plan.json'), JSON.stringify(planF), 'utf8');
await sleep(700);
check('F1 ready item without task -> plan_next nudge', followups.length === 4 && followups[3].includes('还没有生成任务卡') && followups[3].includes('foreman_plan_next'), 'n=' + followups.length + ' ' + String(followups[3] || '').slice(0, 90));

for (const d of disposers) { try { d(); } catch {} }
fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
