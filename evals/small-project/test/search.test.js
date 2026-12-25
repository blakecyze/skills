import test from 'node:test';
import assert from 'node:assert';
import { searchNotes } from '../src/search.js';
test('finds notes', async () => { await new Promise(r => setTimeout(r, Math.random() * 5)); assert.ok(searchNotes([{ tags: ['a'] }], 'a')); });
