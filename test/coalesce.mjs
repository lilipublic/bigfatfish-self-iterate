// v0.9.3 wakeup / inter-session message coalescing test (no DSH runtime needed)
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-coalesce');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
const defs = new Map();
const followups = [];
let idleState = 'idle'; // 'idle' | 'busy'; busy resolvers
let busyWaiters = [];
const leadId = 'session-00000000-0000-4000-8000-000000000001';
const workerId = 'session-00000000-0000-4000-8000-000000000002';
const lead = {
  id: leadId,
  whenIdle() { if (idleState === 'idle') return Promise.resolve(); return new Promise((res) => busyWaiters.push(res)); },
  followup(msg) { followups.push({ at: Date.now(), text: msg.content.map((c) => c.text || '').join('') }); },
};
const agents = { get(id) { return id === leadId ? lead : undefined; }, create() { throw new Error('not used'); } };
const ctx = {
  tools: { register(d) { defs.set(d.name, d); return () => {}; } }, effect(fn) { fn(); },
  get(name) { return name === 'agents' ? agents : undefined; },
  on() {}, logger: { info() {}, warn() {} },
};
apply(ctx, { root, wakeupMerge: true, wakeupMergeThreshold: 2, wakeupMergeWindowMs: 250 });

function mkTask(id) {
  const t = { id, title: '合并测试 ' + id, goal: 'test', status: 'dispatched', worker: 'Worker fresh ' + workerId, leadSessionId: leadId,
    evidence: '', note: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), history: [],
    accept: [], inputs: [], deliverables: [], budget: '', stop: [] };
  fs.writeFileSync(path.join(root, 'tasks', id + '.json'), JSON.stringify(t, null, 1), 'utf8');
  return id;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const update = (id) => defs.get('foreman_task_update').execute({ id, status: 'reported', evidence: 'ev ' + id }, { agent: { id: workerId } });
let pass = true;
function check(name, cond, extra = '') { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); if (!cond) pass = false; }

// A. lead busy: 3 task wakeups pile up -> wait -> 1 merged followup
idleState = 'busy';
const a = mkTask('T20261230-0001-aaaa'), b = mkTask('T20261230-0001-bbbb'), c = mkTask('T20261230-0001-cccc');
await update(a); await update(b); await update(c);
await sleep(200);
check('A1 no followup while lead is busy', followups.length === 0, 'followups=' + followups.length);
idleState = 'idle'; busyWaiters.splice(0).forEach((r) => r());
await sleep(300);
check('A2 exactly one merged followup after idle', followups.length === 1, 'followups=' + followups.length);
const tA = followups[0] ? followups[0].text : '';
check('A3 merged text lists all 3 tasks', tA.includes('共积压 3 条消息') && tA.includes(a) && tA.includes(b) && tA.includes(c), tA.slice(0, 90).replace(/\n/g, ' '));

// B. duplicate re-report of the same task+status while busy -> de-duplicated with count
followups.length = 0; idleState = 'busy';
const d = mkTask('T20261230-0001-dddd');
await update(d); await update(d);
await sleep(150);
idleState = 'idle'; busyWaiters.splice(0).forEach((r) => r());
await sleep(300);
check('B1 duplicate wakeups -> one followup', followups.length === 1, 'followups=' + followups.length);
check('B2 duplicate count noted', followups[0] && followups[0].text.includes('重复 2 次'), (followups[0] ? followups[0].text.slice(0, 80) : '').replace(/\n/g, ' '));

// C. single message while idle: sent alone after the settle window (not merged)
followups.length = 0; idleState = 'idle';
const e = mkTask('T20261230-0001-eeee');
await update(e);
await sleep(80);
check('C1 single message waits for the settle window', followups.length === 0, 'followups=' + followups.length);
await sleep(350);
check('C2 single message delivered once, unmerged', followups.length === 1 && followups[0].text.startsWith('【大肥鱼自动唤醒】'), (followups[0] ? followups[0].text.slice(0, 60) : '').replace(/\n/g, ' '));

// D. threshold reached inside the settle window flushes immediately (no full window wait)
followups.length = 0; idleState = 'idle';
const f = mkTask('T20261230-0001-ffff'), g = mkTask('T20261230-0001-gggg');
await update(f); await sleep(60); await update(g);
await sleep(120);
check('D1 2 messages within window merge immediately at threshold', followups.length === 1 && followups[0].text.includes('共积压 2 条消息'), 'followups=' + followups.length + ' ' + (followups[0] ? followups[0].text.slice(0, 50).replace(/\n/g, ' ') : ''));

// E. merge disabled -> legacy immediate delivery per message
followups.length = 0;
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ wakeupMerge: false }, null, 1), 'utf8');
const h1 = mkTask('T20261230-0001-hhhh'), h2 = mkTask('T20261230-0001-iiii');
await update(h1); await update(h2);
await sleep(120);
check('E1 merge off -> 2 immediate followups', followups.length === 2, 'followups=' + followups.length);

// F. foreman_send_message from worker to lead also goes through the outbox
followups.length = 0;
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ wakeupMerge: true, wakeupMergeThreshold: 2, wakeupMergeWindowMs: 250 }, null, 1), 'utf8');
const wTask = mkTask('T20261230-0001-jjjj');
const send = defs.get('foreman_send_message');
const s1 = await send.execute({ to: leadId, content: '进度 1' }, { agent: { id: workerId } });
const s2 = await send.execute({ to: leadId, content: '进度 2' }, { agent: { id: workerId } });
await sleep(200);
check('F1 send_message queued ok', s1.ok && s2.ok && s1.text.includes('发件箱'), (s1.text || '').slice(0, 80));
check('F2 two send_message -> one merged followup', followups.length === 1 && followups[0].text.includes('进度 1') && followups[0].text.includes('进度 2') && followups[0].text.includes('大肥鱼 worker 消息'), 'followups=' + followups.length);

fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
