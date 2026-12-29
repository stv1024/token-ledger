import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notifyLedgerFeed, runFeed } from './feed.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('aborting a quiet feed wakes it without waiting for its safety timer', async () => {
  const controller = new AbortController();
  const done = runFeed({ signal: controller.signal, push: async () => {} }, async () => 1);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.equal(await Promise.race([done.then(() => true), wait(200).then(() => false)]), true);
});

test('runFeed pushes the first event, coalesced changes, and nothing after abort', async () => {
  const events: number[] = [];
  const controller = new AbortController();
  let value = 0;
  const done = runFeed({
    push: async (event) => { events.push(event); },
    signal: controller.signal,
  }, async () => value, { debounceMs: 5, safetyMs: 50 });
  await wait(30);
  assert.deepEqual(events, [0], 'the first push does not wait for a change');
  value = 1;
  notifyLedgerFeed();
  await wait(30);
  assert.deepEqual(events, [0, 1]);
  value = 2;
  notifyLedgerFeed(); notifyLedgerFeed(); notifyLedgerFeed();
  await wait(40);
  assert.deepEqual(events, [0, 1, 2], 'wakes in one window become one push');
  controller.abort();
  await done;
  value = 3;
  notifyLedgerFeed();
  await wait(20);
  assert.deepEqual(events, [0, 1, 2], 'an aborted feed stops');
});

test('runFeed stays silent when the computed event is unchanged', async () => {
  const events: string[] = [];
  const controller = new AbortController();
  const done = runFeed({
    push: async (event) => { events.push(event); },
    signal: controller.signal,
  }, async () => 'same', { debounceMs: 5, safetyMs: 10 });
  await wait(40);
  assert.deepEqual(events, ['same'], 'the safety tick does not repeat an unchanged event');
  controller.abort();
  await done;
});
