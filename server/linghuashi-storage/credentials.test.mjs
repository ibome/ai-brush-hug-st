import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStorageService } from './index.mjs';
import { loadOrCreateCredentialMasterKey } from './credentials.mjs';
import { createCredentialVault } from '../../src/credential-vault.js';
import { createStorageRequest, STORAGE_ACTIONS } from '../../src/server-storage.js';
import { normalizeConnection } from '../../src/connections.js';
import { normalizeAssistant } from '../../src/prompt-assistant.js';
import { frozenPlan } from './task-ledger.mjs';

async function setup(t) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'linghuashi-vault-test-'));
  t.after(() => fs.rm(dataRoot, { recursive: true, force: true }));
  const profile = (handle) => ({ profile: { handle }, directories: {
    root: path.join(dataRoot, handle), userImages: path.join(dataRoot, handle, 'user', 'images'),
  } });
  const open = async (options) => createStorageService({ credentialMasterKey: await loadOrCreateCredentialMasterKey(dataRoot), ...options });
  const serverRequest = (service, user, expected = user.profile.handle) => createStorageRequest(() => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture-csrf' }), {
    account: expected,
    request: async (url, init) => {
      assert.equal(init.credentials, 'same-origin');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.headers['X-CSRF-Token'], 'fixture-csrf');
      assert.equal(init.method, 'POST');
      assert.match(url, /^\/api\/plugins\/linghuashi-storage\/credential\/(read|write|status)$/);
      const action = url.slice('/api/plugins/linghuashi-storage/'.length);
      try { return Response.json(await service.dispatch(user, action, JSON.parse(init.body))); }
      catch (error) { return Response.json({ error: error.message }, { status: error.status || 500 }); }
    },
  });
  return { dataRoot, profile, open, serverRequest };
}

function browserStorage() {
  const data = new Map();
  return { data, getItem: (key) => data.get(key), setItem: (key, value) => data.set(key, value) };
}

const missingLocal = { async read() { return undefined; }, async write() { assert.fail('key fell back to IndexedDB'); } };

test('account reset: an already running server reopens the vault on the first write, even with a cached status', async (t) => {
  const { dataRoot, profile, open, serverRequest } = await setup(t);
  const account = '画师甲', user = profile(account), other = profile('画师乙');
  const service = await open(), storage = browserStorage();
  const page = () => createCredentialVault({ account, storage, database: missingLocal, serverRequest: serverRequest(service, user) });
  const original = page();
  const oldRef = await original.write('novelai', 'old-fixture');
  const otherRequest = serverRequest(service, other);
  const otherRecord = await otherRequest('credential/write', { provider: 'novelai', key: 'other-fixture' });
  await fs.rename(user.directories.root, path.join(dataRoot, 'retired'));
  await fs.mkdir(user.directories.userImages, { recursive: true });
  const refs = await Promise.all([original.write('novelai', 'new-fixture', oldRef), page().write('openai', 'second-fixture')]);
  assert.notEqual(refs[0], oldRef);
  assert.equal(await page().read('novelai', refs[0]), 'new-fixture');
  assert.equal(await page().read('openai', refs[1]), 'second-fixture');
  await assert.rejects(page().read('novelai', oldRef), { code: 'CREDENTIAL_ACCOUNT_MISSING' });
  assert.equal((await otherRequest('credential/read', { provider: 'novelai', id: otherRecord.id })).value, 'other-fixture');
  assert.equal(storage.data.size, 0);
  const metadata = path.join(user.directories.root, 'linghuashi');
  for (const dir of [path.join(metadata, 'references'), path.join(metadata, 'task-results'), path.join(user.directories.userImages, 'linghuashi')]) {
    assert.ok((await fs.stat(dir)).isDirectory());
  }
  assert.doesNotMatch(await fs.readFile(path.join(metadata, 'credentials.v1.json'), 'utf8'), /fixture/);
});

test('re-entering the same key after reset must not reuse the missing record from a warm page', async (t) => {
  const { dataRoot, profile, open, serverRequest } = await setup(t);
  const account = 'fixture', user = profile(account), service = await open();
  const page = () => createCredentialVault({ account, storage: browserStorage(), database: missingLocal, serverRequest: serverRequest(service, user) });
  const current = page(), old = await current.write('novelai', 'same-fixture');
  await fs.rename(user.directories.root, path.join(dataRoot, 'retired'));
  await fs.mkdir(user.directories.userImages, { recursive: true });
  const { ref: saved, replacedMissing } = await current.save('novelai', 'same-fixture', old);
  assert.equal(replacedMissing, true);
  assert.notEqual(saved, old);
  assert.equal(await page().read('novelai', saved), 'same-fixture');
  assert.equal(await current.write('novelai', 'same-fixture', saved), saved);
  const rotation = await current.save('novelai', 'replacement-fixture', saved);
  assert.equal(rotation.replacedMissing, false);
  assert.equal(await page().read('novelai', saved), 'same-fixture');
  assert.equal(await page().read('novelai', rotation.ref), 'replacement-fixture');
});

test('account writes skip browser and native secrets, survive restart, and work on a fresh device', async (t) => {
  const { dataRoot, profile, open, serverRequest } = await setup(t);
  const account = 'alice', alice = profile(account), storage = browserStorage();
  const onDevice = (service, localStorage) => createCredentialVault({ account, storage: localStorage, database: missingLocal,
    request: () => assert.fail('native secret API must not be used'), serverRequest: serverRequest(service, alice) });
  const first = onDevice(await open(), storage);
  const ref = await first.write('novelai', 'first-fixture-value');
  const secondRef = await first.write('novelai', 'replacement-fixture-value', ref);
  assert.match(ref, /^account:/); assert.notEqual(secondRef, ref);
  assert.equal(storage.data.size, 0);
  const file = path.join(dataRoot, account, 'linghuashi', 'credentials.v1.json');
  const encoded = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(encoded, /first-fixture-value|replacement-fixture-value/);
  assert.equal(JSON.parse(encoded).records[ref.slice(8)].provider, 'novelai');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  const fresh = onDevice(await open(), browserStorage());
  assert.equal(await fresh.read('novelai', ref), 'first-fixture-value');
  assert.equal(await fresh.read('novelai', secondRef), 'replacement-fixture-value');
  assert.equal(await fresh.write('novelai', 'replacement-fixture-value', secondRef), secondRef);
  assert.equal(normalizeConnection('novelai', { keyRef: ref }).keyRef, ref);
  assert.equal(normalizeAssistant({ keyRef: ref }).keyRef, ref);
  assert.equal(frozenPlan({ provider: 'novelai', snapshot: {}, body: {}, url: 'https://example.test', keyRef: ref }).keyRef, ref);
  assert.ok(!STORAGE_ACTIONS.has('credential/read'));
});

test('browser migration is idempotent, preserves legacy preset references and never overwrites a key', async (t) => {
  const { profile, open, serverRequest } = await setup(t);
  const account = 'alice', alice = profile(account), storage = browserStorage(), service = await open();
  const legacy = await createCredentialVault({ account, storage }).write('novelai', 'legacy-fixture-value');
  const onDevice = (localStorage) => createCredentialVault({ account, storage: localStorage, database: missingLocal, serverRequest: serverRequest(service, alice) });
  const results = await Promise.all([onDevice(storage), onDevice(storage)].map((vault) => vault.write('novelai', 'legacy-fixture-value', legacy)));
  assert.deepEqual(results, [`account:${legacy.slice(8)}`, `account:${legacy.slice(8)}`]);
  assert.equal(await onDevice(browserStorage()).read('novelai', legacy), 'legacy-fixture-value');
  assert.equal(await onDevice(browserStorage()).read('novelai', results[0]), 'legacy-fixture-value');
  await assert.rejects(serverRequest(service, alice)('credential/write', { provider: 'novelai', id: legacy.slice(8), key: 'different-fixture-value' }), { status: 409 });
  assert.equal(await onDevice(browserStorage()).read('novelai', results[0]), 'legacy-fixture-value');
});

test('Chinese account vault survives restart and keeps credentials isolated', async t => {
  const { open, profile, serverRequest } = await setup(t);
  const first = profile('甲用户'), second = profile('乙用户');
  const { id } = await serverRequest(await open(), first)('credential/write', { provider: 'novelai', key: 'fixture-only' });
  const restarted = await open();
  const body = { provider: 'novelai', id };
  assert.equal((await serverRequest(restarted, first)('credential/read', body)).value, 'fixture-only');
  await assert.rejects(serverRequest(restarted, second)('credential/read', body), { status: 404 });
  await assert.rejects(serverRequest(restarted, first, '乙用户')('credential/read', body), { status: 409 });
});

test('old components cannot downgrade new credentials; a verified unchanged local key is still usable', async () => {
  const account = '甲用户', storage = browserStorage();
  const ref = await createCredentialVault({ account, storage }).write('novelai', 'local-fixture');
  const before = [...storage.data];
  const serverRequest = createStorageRequest(() => ({}), { account, request: async url => {
    if (url === '/api/users/me') return Response.json({ handle: account });
    assert.match(url, /\/(credential|backup)\/status$/);
    return Response.json({ error: '请先登录酒馆账号' }, { status: 401 });
  } });
  const vault = createCredentialVault({ account, storage, database: missingLocal, serverRequest });
  assert.equal(await vault.write('novelai', 'local-fixture', ref), ref);
  await assert.rejects(vault.write('novelai', 'new-fixture', ref), { code: 'CREDENTIAL_LEGACY_ACCOUNT' });
  await assert.rejects(vault.write('novelai', 'new-fixture'), { code: 'CREDENTIAL_LEGACY_ACCOUNT' });
  assert.deepEqual([...storage.data], before);
});

test('credential routes require the current account and never return another account or provider key', async (t) => {
  const { dataRoot, profile, open, serverRequest } = await setup(t);
  const service = await open(), alice = profile('alice'), bob = profile('bob');
  const { id } = await serverRequest(service, alice)('credential/write', { provider: 'novelai', key: 'private-fixture-value' });
  await assert.rejects(serverRequest(service, bob)('credential/read', { provider: 'novelai', id }), { status: 404 });
  await assert.rejects(serverRequest(service, bob, 'alice')('credential/read', { provider: 'novelai', id }), { status: 409 });
  await assert.rejects(serverRequest(service, alice)('credential/read', { provider: 'openai', id }), { status: 404 });
  await assert.rejects(service.dispatch({}, 'credential/read', { provider: 'novelai', id, expectedAccount: 'alice' }), { status: 401 });
  await assert.rejects(serverRequest(await open({ allowedAccounts: ['alice'] }), bob)('credential/status'), { status: 403 });
  await assert.rejects(serverRequest(service, alice)('credential/read', { provider: 'novelai', id: [id] }), { status: 400 });
  await fs.copyFile(path.join(dataRoot, 'alice', 'linghuashi', 'credentials.v1.json'), path.join(dataRoot, 'bob', 'linghuashi', 'credentials.v1.json'));
  await assert.rejects(serverRequest(service, bob)('credential/read', { provider: 'novelai', id }), { status: 500 });
});

test('absent component permits browser-only compatibility; a server outage never downgrades a supported vault', async () => {
  const account = 'alice', storage = browserStorage();
  const missing = createStorageRequest(() => ({}), { account, request: async () => new Response(null, { status: 404 }) });
  const legacy = createCredentialVault({ account, storage, serverRequest: missing });
  assert.match(await legacy.write('novelai', 'legacy-fixture-value'), /^browser:/);
  const before = [...storage.data];
  const offline = createCredentialVault({ account, storage, database: missingLocal, serverRequest: async () => { throw new TypeError('private upstream details'); } });
  await assert.rejects(offline.write('novelai', 'pending-fixture-value'), { code: 'CREDENTIAL_ACCOUNT_STORAGE' });
  const failedWrite = createCredentialVault({ account, storage, database: missingLocal, serverRequest: async (action) => {
    if (action === 'credential/status') return { available: true, version: 1, encrypted: true };
    throw new Error('private write details');
  } });
  await assert.rejects(failedWrite.write('novelai', 'pending-fixture-value'), { code: 'CREDENTIAL_ACCOUNT_STORAGE' });
  await assert.rejects(offline.read('novelai', `account:${crypto.randomUUID()}`), { code: 'CREDENTIAL_ACCOUNT_STORAGE' });
  assert.deepEqual([...storage.data], before);
});
