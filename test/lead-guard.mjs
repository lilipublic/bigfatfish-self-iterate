// v0.9.7 lightweight-lead guard test: a request-finish error/aborted/blocked of the lightweight lead
// must be recorded in loop-state (failedAt/failReason) so the auto-loop backs off and caps creation.
import fs from 'node:fs';
import path from 'node:path';
import { apply } from '../index.js';

const root = path.join(import.meta.dirname, 'tmp-lead-guard');
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
const handlers = {};
const ctx = {
  tools: { register() { return () => {}; } },
  effect(fn) { try { return fn(); } catch { return undefined; } },
  get() { return undefined; },
  on(ev, fn) { handlers[ev] = fn; return () => {}; },
  logger: { info() {}, warn() {} },
};
apply(ctx, { root });
const rf = handlers['agent/request-finish'];
let pass = true;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) pass = false; }
function writeState(st) { fs.writeFileSync(path.join(root, 'loop-state.json'), JSON.stringify(st, null, 1), 'utf8'); }
function readState() { return JSON.parse(fs.readFileSync(path.join(root, 'loop-state.json'), 'utf8')); }
const sid = 'session-11111111-1111-4111-8111-111111111111';

if (!rf) { console.log('FAIL no agent/request-finish handler'); process.exit(1); }
writeState({ goalStamp: 'g', lastNudgeKey: 'k', totalNudges: 1, lightweightLeadsCreated: 1, lastLightweightLead: { sid, at: '2026-12-31T00:00:00.000Z', key: 'k' } });
await rf({ agent: { id: sid }, reason: { kind: 'error', failure: { message: 'insufficient balance' } } }, async () => undefined);
let s = readState();
check('1 error of lightweight lead -> failedAt recorded', !!(s.lastLightweightLead && s.lastLightweightLead.failedAt));
check('2 failReason captured', String(s.lastLightweightLead.failReason || '').includes('insufficient balance'));
check('3 lead session id unchanged', s.lastLightweightLead.sid === sid);

writeState({ goalStamp: 'g', lastNudgeKey: 'k', totalNudges: 1, lightweightLeadsCreated: 1, lastLightweightLead: { sid, at: '2026-12-31T00:00:00.000Z', key: 'k' } });
await rf({ agent: { id: 'session-22222222-2222-4222-8222-222222222222' }, reason: { kind: 'error', failure: { message: 'x' } } }, async () => undefined);
s = readState();
check('4 error of another session does NOT mark the lead', !s.lastLightweightLead.failedAt);

writeState({ goalStamp: 'g', lastNudgeKey: 'k', totalNudges: 1, lightweightLeadsCreated: 1, lastLightweightLead: { sid, at: '2026-12-31T00:00:00.000Z', key: 'k' } });
await rf({ agent: { id: sid }, reason: { kind: 'completed' } }, async () => undefined);
s = readState();
check('5 completed turn does NOT mark failed', !s.lastLightweightLead.failedAt);

writeState({ goalStamp: 'g', lastNudgeKey: 'k', totalNudges: 1, lightweightLeadsCreated: 1, lastLightweightLead: { sid, at: '2026-12-31T00:00:00.000Z', key: 'k' } });
await rf({ agent: { id: sid }, reason: { kind: 'blocked' } }, async () => undefined);
s = readState();
check('6 blocked turn marks failed', !!s.lastLightweightLead.failedAt);

fs.rmSync(root, { recursive: true, force: true });
console.log(pass ? 'ALL PASS' : 'SOME FAILED');
process.exit(pass ? 0 : 1);
