#!/usr/bin/env node
// Skills install one folder at a time, so each carries its own copy of what it shares. This keeps the copies identical.
//   node scripts/sync-shared.mjs           copy shared/chrome.mjs into every skill that has one
//   node scripts/sync-shared.mjs --check   exit 1 if a copy differs
import { copyFileSync, existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), source = join(root, 'shared/chrome.mjs');
const stale = globSync('skills/*/skills/*/scripts/chrome.mjs', { cwd: root }).map(p => join(root, p)).filter(p => existsSync(p) && !readFileSync(p).equals(readFileSync(source)));
if (process.argv.includes('--check')) {
  for (const p of stale) console.log(`differs from shared/chrome.mjs: ${p.slice(root.length)}`);
  process.exit(stale.length ? 1 : 0);
}
for (const p of stale) { copyFileSync(source, p); console.log(`updated ${p.slice(root.length)}`); }
