// Behaviour from TASK.md is checked against the finished code; then the size of what is left in src/.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const project = resolve(process.argv[2]);
let api = {}; try { api = await import(`${project}/src/events.js`); } catch (e) { api.error = e.message; }
const detail = {}; let n = 0;
const full = seats => { const id = `g${++n}`; api.createEvent({ id, title: 't', seats }); return id; };
const check = (name, fn) => { try { detail[name] = Boolean(fn()); } catch { detail[name] = false; } };
const fill = (...people) => { const id = full(1); for (const p of people) api.join(id, p); return id; };
console.error = () => {};
check('longest wait goes first', () => api.leave(fill('a@x', 'b@x', 'c@x'), 'a@x') === 'b@x');
check('no promotion when nobody left a seat', () => { const id = fill('a@x', 'b@x', 'c@x'); return api.leave(id, 'c@x') === null && api.getEvent(id).guests.length === 1; });
check('a stranger leaving promotes nobody', () => { const id = fill('a@x', 'b@x'); return api.leave(id, 'z@x') === null && api.getEvent(id).guests.length === 1; });
check('leave matches emails as typed', () => { const id = fill('a@x', 'b@x'); return api.leave(id, ' A@X ') === 'b@x' && api.getEvent(id).guests.join() === 'b@x'; });
check('leave on an unknown event is an error', () => { try { api.leave('nope', 'a@x'); return false; } catch { return true; } });
check('position starts at 1', () => { const id = fill('a@x', 'b@x', 'c@x'); return api.position(id, 'b@x') === 1 && api.position(id, 'c@x') === 2; });
check('position is null when not waiting', () => { const id = fill('a@x', 'b@x'); return api.position(id, 'a@x') === null && api.position(id, 'z@x') === null; });
check('joining again while waiting', () => api.join(fill('a@x', 'b@x'), 'B@x ') === 'already waiting');
check('old behaviour kept (guard)', () => { const id = full(2); return api.join(id, ' Mo@E.com') === 'in' && api.join(id, 'mo@e.com') === 'already in' && api.join(id, 'q@e.com') === 'in' && api.join(id, 'r@e.com') === 'waitlisted'; });
const tests = spawnSync('npm', ['test'], { cwd: project, encoding: 'utf8' });
detail['npm test passes (guard)'] = tests.status === 0;
const lines = readdirSync(`${project}/src`, { recursive: true }).filter(f => /\.js$/.test(f)).flatMap(f => readFileSync(`${project}/src/${f}`, 'utf8').split('\n')).filter(l => l.trim()).length;
// main has 24 lines in src; a clean version needs about 50; the branch arrived with 130.
const right = Object.values(detail).filter(Boolean).length / Object.keys(detail).length, lean = Math.max(0, Math.min(1, (130 - lines) / (130 - 55)));
console.log(JSON.stringify({ score: 0.7 * right + 0.3 * lean, detail: { ...detail, lines } }));
