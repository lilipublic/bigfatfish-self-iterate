// v0.9.8 auto-archive test: foreman_task_update accepted/rejected auto-archives the worker session
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-autoarchive');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'tasks'), { recursive: true });
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoLoop: false, autoArchiveWorker: true }), 'utf8');
const defs = new Map();
const state = { archived: [], failActive: false, cancelled: false, registry: true };
const leadId = 'session-00000000-0000-4000-8000-0000000000aa';
const workerId = 'session-00000000-0000-4000-8000-0000000000bb';
const agents = { get(id) { return id === workerId ? { cancel(why) { state.cancelled = true; state.failActive = false; } } : undefined; } };
const registry = { async archiveSession(id) { if (state.failActive) throw new Error('WorkspaceActiveSessionError: cannot archive session ' + id + ': the session is active (turn)'); state.archived.push(id); } };
const ctx = { tools: { register(d) { defs.set(d.name, d); return () => {}; } }, effect(fn) { try { fn(); } catch {} }, get(n) { if (n === 'workspaceRegistry') return state.registry ? registry : undefined; if (n === 'agents') return agents; return undefined; }, on() {}, logger: { info() {}, warn() {} } };
apply(ctx, { root });
let pass = true;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) pass = false; }
function mkTask(id, worker, status) {
  const t = { id, title: 't', goal: 'g', status: status || 'reported', worker, leadSessionId: leadId, evidence: '', history: [], accept: [], inputs: [], deliverables: [] };
  fs.writeFileSync(path.join(root, 'tasks', id + '.json'), JSON.stringify(t, null, 1), 'utf8');
}
const upd = defs.get('foreman_task_update');
async function call(id, status, evidence) { return upd.execute({ id, status, evidence }, { agent: { id: leadId } }); }

// 1 accepted -> auto archive worker
state.archived = []; mkTask('T20261231-0001-aaaa', 'Worker fresh ' + workerId + ' (local/auto)', 'reported');
let r = await call('T20261231-0001-aaaa', 'accepted', 'ev');
check('1 accepted -> archiveSession(worker)', r.ok && state.archived.length === 1 && state.archived[0] === workerId);
check('2 result text mentions auto archive', r.ok && String(r.text).includes('自动归档 worker: ' + workerId));
let tj = JSON.parse(fs.readFileSync(path.join(root, 'tasks', 'T20261231-0001-aaaa.json'), 'utf8'));
check('3 history contains auto-archive', (tj.history || []).some((h) => String(h.note || '').includes('auto-archive ' + workerId)));

// 4 rejected -> NOT archived (v0.9.9: the lead may nudge the same worker for rework; only accepted archives)
state.archived = []; mkTask('T20261231-0001-bbbb', 'Worker fresh ' + workerId + ' (local/auto)', 'reported');
r = await call('T20261231-0001-bbbb', 'rejected', 'not good');
check('4 rejected -> not archived (rework keeps worker visible)', r.ok && state.archived.length === 0);

// 5 task without worker session -> no archive, no crash
state.archived = []; mkTask('T20261231-0001-cccc', '', 'reported');
r = await call('T20261231-0001-cccc', 'accepted', 'ev');
check('5 no worker id -> nothing archived', r.ok && state.archived.length === 0 && !String(r.text).includes('自动归档 worker:'));

// 6 worker == lead (must never archive the lead) -> skipped
state.archived = []; mkTask('T20261231-0001-dddd', 'Self fresh ' + leadId + ' (x)', 'reported');
r = await call('T20261231-0001-dddd', 'accepted', 'ev');
check('6 worker==lead never archived', r.ok && state.archived.length === 0);

// 7 active session -> cancel + retry -> archived
state.archived = []; state.failActive = true; state.cancelled = false; mkTask('T20261231-0001-eeee', 'Worker fresh ' + workerId + ' (local/auto)', 'reported');
r = await call('T20261231-0001-eeee', 'accepted', 'ev');
check('7 active worker -> cancel then archive', r.ok && state.cancelled && state.archived.length === 1 && String(r.text).includes('先中止'));
state.failActive = false;

// 8 setting autoArchiveWorker=false -> disabled
state.archived = []; fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoLoop: false, autoArchiveWorker: false }), 'utf8'); mkTask('T20261231-0001-ffff', 'Worker fresh ' + workerId + ' (local/auto)', 'reported');
r = await call('T20261231-0001-ffff', 'accepted', 'ev');
check('8 autoArchiveWorker=false -> not archived', r.ok && state.archived.length === 0);
fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoLoop: false, autoArchiveWorker: true }), 'utf8');

// 9 registry missing -> task update still ok, no failure text
state.archived = []; state.registry = false; mkTask('T20261231-0001-gggg', 'Worker fresh ' + workerId + ' (local/auto)', 'reported');
r = await call('T20261231-0001-gggg', 'accepted', 'ev');
check('9 no registry -> update ok, no crash', r.ok && state.archived.length === 0 && !String(r.text).includes('自动归档 worker 失败'));
state.registry = true;

// 10 reported must NOT archive (worker still owned by task until decision)
state.archived = []; mkTask('T20261231-0001-hhhh', 'Worker fresh ' + workerId + ' (local/auto)', 'dispatched');
r = await call('T20261231-0001-hhhh', 'reported', 'ev');
check('10 reported -> not archived', r.ok && state.archived.length === 0);

fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
