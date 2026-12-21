import test from 'node:test';
import assert from 'node:assert/strict';
import { openChatStore } from './chat-storage.js';
import { createAssistantHost } from './assistant-host.js';

test('branch lookup still finds ancestor images independently in each store', async (t) => {
  const result = (value) => {
    const request = { result: value };
    queueMicrotask(() => request.onsuccess());
    return request;
  };
  const rows = (name) => ['parent', 'unrelated'].map((chatKey) =>
    name === 'meta' ? { binding: { chatKey } } : { id: chatKey, chatBinding: { chatKey } });
  let available = true;
  const db = { transaction(name) {
    if (!available) throw new Error('browser unavailable');
    return { objectStore: () => ({ getAllKeys: () => result([]), getAll: () => result(rows(name)) }) };
  }, close() {} };
  const { indexedDB, IDBKeyRange } = globalThis;
  t.after(() => Object.assign(globalThis, { indexedDB, IDBKeyRange }));
  globalThis.indexedDB = { open: () => result(db) };
  globalThis.IDBKeyRange = { bound() {} };
  const request = async (action, body) => {
    if (action === 'list') return { rows: rows('drawings') };
    if (body.chatKey === 'missing') throw new Error('missing ancestor');
    return rows('meta');
  };
  const store = await openChatStore('fixture', { request });
  const local = await openChatStore('fixture', { request: async () => { throw new Error('offline'); } });
  const sources = async (value) => {
    const { records, images } = await value.branchData(['parent', 'missing']);
    assert.ok(records.every((row) => row.binding.chatKey === 'parent'));
    assert.ok(images.every((row) => row.chatBinding.chatKey === 'parent'));
    const result = records.map((row) => row.storageLocation).sort();
    assert.deepEqual(images.map((row) => row.storageLocation).sort(), result);
    return result;
  };
  assert.deepEqual(await store.branchData([]), { records: [], images: [] });
  assert.deepEqual(await sources(store), ['browser', 'server']);
  assert.deepEqual(await sources(local), ['browser']);
  available = false;
  assert.deepEqual(await sources(store), ['server']);
  store.close();
  local.close();
});

test('retired reader operations cannot request chat text or images from the assistant bridge', async () => {
  const replies = [];
  const host = createAssistantHost({ getContext: () => { throw new Error('unexpected chat access'); },
    settings: () => ({}), post: (_, result) => replies.push(result) });
  for (const action of ['reader-read', 'reader-validate', 'reader-image']) {
    await host.receive({ action, requestId: action });
    assert.equal(replies.at(-1).error, '未知助手操作');
    assert.equal(replies.at(-1).value, undefined);
  }
  host.destroy();
});
