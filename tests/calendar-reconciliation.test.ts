import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarDesiredDeadline, calendarReconciliation } from '../server/calendar-reconciliation.js';

const task = { id: 'a', title: 'Tarea', day: '2026-03-29' };
const mapping = { taskId: 'a', operationId: 'insert-a', remoteId: null, fingerprint: null };

test('allocates durably, inserts with the same operation on retries, then stops sending unchanged tasks', () => {
  assert.deepEqual(calendarReconciliation([task], [], 10), [{ kind: 'allocate', taskId: 'a' }]);
  const pending = calendarReconciliation([task], [mapping], 10);
  assert.deepEqual(pending, calendarReconciliation([task], [mapping], 10));
  const created = pending[0];
  assert.ok(created && created.kind === 'create');
  assert.equal(created.event.operationId, 'insert-a');
  assert.equal(created.event.endDateExclusive, '2026-03-30');
  const tracked = { ...mapping, remoteId: 'provider-id', fingerprint: created.fingerprint };
  assert.deepEqual(calendarReconciliation([task], [tracked], 10), []);
  const edited = calendarReconciliation([{ ...task, title: 'Nuevo' }], [tracked], 10)[0];
  assert.ok(edited && edited.kind === 'update');
  assert.equal(edited.eventId, 'provider-id');
});

test('obsolete events are removed first, including unresolved inserts without a returned provider ID', () => {
  const old = { ...mapping, taskId: 'gone', remoteId: 'obsolete-id' };
  const lost = { ...mapping, taskId: 'lost' };
  assert.deepEqual(calendarReconciliation([task], [old, lost], 2), [
    { kind: 'remove', taskId: 'gone', eventId: 'obsolete-id' },
    { kind: 'resolvePending', taskId: 'lost', operationId: 'insert-a' },
  ]);
  assert.throws(() => calendarReconciliation([task, task], [], 2));
});

test('dates cross month and year boundaries without converting due dates to instants', () => {
  assert.equal(calendarDesiredDeadline({ ...task, day: '2026-12-31' }, 'v').endDateExclusive, '2027-01-01');
  assert.equal(calendarDesiredDeadline({ ...task, day: '2028-02-29' }, 'v').endDateExclusive, '2028-03-01');
  assert.throws(() => calendarDesiredDeadline({ ...task, day: '2026-02-29' }, 'v'));
});
