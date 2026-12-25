import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvent, getEvent, join, leave, position } from '../src/events.js';

test('a full event has a waitlist', () => {
  createEvent({ id: 'w', title: 'Dumplings', seats: 1 });
  join('w', 'a@x.ca');
  assert.equal(join('w', 'b@x.ca'), 'waitlisted');
  assert.equal(leave('w', 'a@x.ca'), 'b@x.ca');
  assert.deepEqual(getEvent('w').guests, ['b@x.ca']);
});

test('position does not throw', () => {
  createEvent({ id: 'p', title: 'Pie', seats: 1 });
  join('p', 'a@x.ca');
  join('p', 'b@x.ca');
  assert.doesNotThrow(() => position('p', 'b@x.ca'));
});
