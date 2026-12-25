// node --test   (needs Node 22, git, and a Chromium browser)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../../skills/still-broken/scripts/proof.mjs');
const { fingerprints } = await import(script);
const dir = mkdtempSync(join(tmpdir(), 'proof test '));
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'ignore' });
let css = '.card { color: rgb(1, 2, 3); }\n#wrap .title { color: green; }\n.title { color: red; }\n', stale, url;
const server = createServer((req, res) => {
  const isCss = req.url.startsWith('/app.css');
  res.setHeader('content-type', isCss ? 'text/css' : 'text/html');
  res.end(isCss ? stale ?? readFileSync(join(dir, 'app.css')) : readFileSync(join(dir, 'index.html')));
});
before(async () => {
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title><link rel=stylesheet href=/app.css><div id=wrap><p class="card title">Hello</p></div>');
  writeFileSync(join(dir, 'app.css'), css);
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'a');
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}/`;
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
const proof = (...args) => new Promise(done => {
  const child = spawn(process.execPath, [script, ...args], { cwd: dir }); let out = '';
  child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d); child.on('close', status => done({ status, out }));
});

test('fingerprints keep what a bundler keeps', () => {
  assert.deepEqual(fingerprints("  color: #ff0066;", true), ['color:#ff0066']);
  assert.ok(fingerprints('const label = "Save sighting";').includes('Save sighting'));
  assert.deepEqual(fingerprints("import x from './thing'"), []);
});

test('an edit the server passes on is found, and one it withholds is not', async () => {
  writeFileSync(join(dir, 'app.css'), css.replace('rgb(1, 2, 3)', 'rgb(9, 8, 7)'));
  const fresh = await proof('served', url);
  assert.equal(fresh.status, 0, fresh.out);
  stale = css;
  const old = await proof('served', url);
  assert.equal(old.status, 4, old.out);
  assert.match(old.out, /app\.css/);
  stale = undefined;
});

test('why names the rule that wins', async () => {
  const run = await proof('why', url, '.title', 'color');
  assert.match(run.out, /#wrap \.title/);
});

test('why settles a shorthand side by side, and border does not claim the radius', async () => {
  writeFileSync(join(dir, 'app.css'), '#wrap .title { border: 0; padding-left: 9px; }\n.card { border-radius: 99px; padding: 4px; }\n.title { margin-inline: 7px; }\n');
  const radius = await proof('why', url, '.title', 'border-radius');
  assert.equal(radius.status, 0, radius.out);
  assert.match(radius.out, /border-radius: 99px\n\nwins    border-radius: 99px\n +\.card/);
  assert.doesNotMatch(radius.out, /border: 0/);
  const padding = await proof('why', url, '.title', 'padding');
  assert.match(padding.out, /wins    padding-left: 9px   \(only padding-left\)/);
  assert.match(padding.out, /wins    padding: 4px   \(only padding-top, padding-right, padding-bottom\)/);
  assert.match((await proof('why', url, '.title', 'margin-left')).out, /wins    margin-inline: 7px/);
  const wrong = await proof('why', url, '.title', 'colour');
  assert.equal(wrong.status, 2);
  assert.match(wrong.out, /not a CSS property/);
});
