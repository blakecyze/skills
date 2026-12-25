import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvent, getEvent, join } from '../src/events.js';

test('a guest joins once', () => {
  createEvent({ id: 'a', title: 'Soup night', seats: 2 });
  assert.equal(join('a', ' Mo@Example.com '), 'in');
  assert.equal(join('a', 'mo@example.com'), 'already in');
  assert.deepEqual(getEvent('a').guests, ['mo@example.com']);
});
