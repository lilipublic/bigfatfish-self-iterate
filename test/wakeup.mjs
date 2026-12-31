// v0.9.9 wakeup-resume test: a reported task wakes the lead even when agents.get(lead) is undefined
// (deliverToSession -> resolveAgent -> agents.resume).
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-wakeup');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoLoop: false, wakeupMerge: true, wakeupMergeWindowMs: 50, wakeupMergeThreshold: 2 }), 'utf8');
const defs = new Map();
const leadId = 'session-00000000-0000-4000-8000-0000000000c1';
const workerId = 'session-00000000-0000-4000-8000-0000000000c2';
const state = { resumed: [], followups: [] };
const leadHandle = {
  agent: {
    id: leadId, whenIdle() { return Promise.resolve(); },
    followup(msg) { state.followups.push(msg.content.map((c) => c.text || '').join('')); },
  },
};
const agents = {
  get() { return undefined; }, // lead not in memory
  async resume(opts) { state.resumed.push(opts.resumeSessionId); return leadHandle; },
};
const ctx = { tools: { register(d) { defs.set(d.name, d); return () => {}; } }, effect(fn) { try { fn(); } catch {} }, get(n) { return n === 'agents' ? agents : undefined; }, on() {}, logger: { info() {}, warn() {} } };
apply(ctx, { root });
let pass = true;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) pass = false; }
fs.writeFileSync(path.join(root, 'tasks', 'T20261231-0002-aaaa.json'), JSON.stringify({ id: 'T20261231-0002-aaaa', title: 't', goal: 'g', status: 'dispatched', worker: 'Worker fresh ' + workerId + ' (local/auto)', leadSessionId: leadId, evidence: '', history: [] }), 'utf8');
const r = await defs.get('foreman_task_update').execute({ id: 'T20261231-0002-aaaa', status: 'reported', evidence: 'ev' }, { agent: { id: workerId } });
check('1 reported update ok', r.ok);
await new Promise((res) => setTimeout(res, 500));
check('2 lead resumed when not in memory', state.resumed.includes(leadId));
check('3 lead received wakeup text', state.followups.length === 1 && state.followups[0].includes('大肥鱼自动唤醒'));
fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
