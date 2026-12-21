import test from 'node:test';
import assert from 'node:assert/strict';
import { createCredentialVault } from './credential-vault.js';
import { credentialError, credentialFailure, credentialSavedMessage } from './credential-errors.js';
import { AUTO_BIND, editConnectionLibrary, normalizeConnections, normalizeConnection, preparePresetConnection, repairCredentialBindings, resolvePresetConnection,
  saveConnectionProfile, deleteConnectionProfile, setCurrentConnection, verifyConnectionKey } from './connections.js';
globalThis.window = { addEventListener() {} };
const { normalizeNovelAIState, saveNovelAIPreset, loadNovelAIPreset, novelAIPresetDirty } = await import('./ui/novelai.js');
const { normalizeOpenAIState, saveOpenAIPreset, loadOpenAIPreset } = await import('./ui/openai.js');
const { normalizeComfyState, saveComfyPreset, loadComfyPreset } = await import('./ui/comfyui.js');
const { normalizeSDWebUIState, saveSDWebUIPreset, loadSDWebUIPreset } = await import('./ui/sdwebui.js');
const { renderPresetBinding, presetSavedMessage } = await import('./ui/named-connections.js');
const { captureSnapshot } = await import('./ui/drawings.js');

const storage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) || null, setItem: (key, value) => data.set(key, value), data };
};
const fixture = () => {
  const state = {};
  normalizeNovelAIState(state); normalizeOpenAIState(state); normalizeComfyState(state); normalizeSDWebUIState(state);
  normalizeConnections(state);
  return state;
};
const ref = 'tavern:88fe3a4a-29e0-4f67-bcab-100cad406186';

test('normalization retains only connection fields and secret references', () => {
  assert.deepEqual(normalizeConnection('novelai', { keyRef: ref, key: 'hidden', endpoint: 'https://fixture.example', headers: {} }),
    { keyRef: ref, endpoint: 'https://fixture.example' });
  assert.equal(normalizeConnection('novelai', { keyRef: 'plain-secret' }).keyRef, '');
});

test('each provider preset survives normalization and restores its connection', () => {
  for (const [provider, normalize, save, load, list] of [
    ['novelai', normalizeNovelAIState, saveNovelAIPreset, loadNovelAIPreset, 'novelaiPresets'],
    ['openai', normalizeOpenAIState, saveOpenAIPreset, loadOpenAIPreset, 'openaiPresets'],
    ['comfyui', normalizeComfyState, saveComfyPreset, loadComfyPreset, 'comfyPresets'],
  ]) {
    const state = fixture();
    state.presetBindings[provider] = 'legacy';
    state.connections[provider] = normalizeConnection(provider, { keyRef: ref, endpoint: 'https://fixture.example',
      path: '/images/custom', timeout: 75, auth: 'bearer', key: 'must-not-be-saved' });
    const preset = save(state, 'Fixture');
    normalize(state);
    state.connections[provider] = normalizeConnection(provider);
    load(state, preset.id);
    assert.equal(state.connections[provider].keyRef, ref);
    assert.equal(state.connections[provider].endpoint, 'https://fixture.example');
    if (provider === 'openai') {
      assert.equal(state.openaiPath, '/images/custom');
      assert.equal(state.openaiTimeout, 75);
    }
    if (provider === 'comfyui') {
      assert.equal(state.connections.comfyui.auth, 'bearer');
      assert.equal(state.comfyTimeout, 75);
    }
    assert.ok(!JSON.stringify(state[list]).includes('must-not-be-saved'));
  }
});

test('legacy and built-in presets preserve the current connection', () => {
  const state = fixture();
  state.connections.novelai = { keyRef: ref, endpoint: 'https://fixture.example' };
  state.novelaiPresets = [{ id: 'legacy', name: 'Legacy', params: { ...state.novelai, steps: 12 } }];
  normalizeNovelAIState(state);
  loadNovelAIPreset(state, 'legacy');
  assert.equal(state.novelai.steps, 12);
  assert.equal(state.connections.novelai.keyRef, ref);
  loadNovelAIPreset(state, 'default');
  assert.equal(state.connections.novelai.keyRef, ref);
});

test('saving an existing preset records connection changes and preserves earlier keys in other presets', () => {
  const state = fixture();
  state.presetBindings.novelai = 'legacy';
  state.connections.novelai = { keyRef: ref, endpoint: '' };
  const first = saveNovelAIPreset(state, 'First');
  state.connections.novelai.keyRef = '';
  assert.equal(novelAIPresetDirty(state), true);
  const second = saveNovelAIPreset(state, 'Second');
  assert.equal(first.connection.keyRef, ref);
  assert.equal(second.connection.keyRef, '');
  state.connections.novelai.endpoint = 'https://fixture.example';
  saveNovelAIPreset(state);
  assert.equal(second.connection.endpoint, 'https://fixture.example');
});

test('parameter-only presets preserve connections; named bindings use the latest saved service', () => {
  for (const [provider, save, load] of [
    ['novelai', saveNovelAIPreset, loadNovelAIPreset], ['openai', saveOpenAIPreset, loadOpenAIPreset],
    ['comfyui', saveComfyPreset, loadComfyPreset], ['sdwebui', saveSDWebUIPreset, loadSDWebUIPreset],
  ]) {
    const state = fixture();
    setCurrentConnection(state, provider, { endpoint: 'https://fixture.example/a', keyRef: ref });
    const named = saveConnectionProfile(state, provider, 'A');
    state.presetBindings[provider] = '';
    const params = save(state, 'Only parameters');
    assert.equal(params.connectionProfileId, '');
    assert.equal(params.connection, undefined);
    setCurrentConnection(state, provider, { endpoint: 'https://fixture.example/b' });
    load(state, params.id);
    assert.equal(state.connections[provider].endpoint, 'https://fixture.example/b');
    state.presetBindings[provider] = named.id;
    const bound = save(state, 'Bound');
    assert.match(presetSavedMessage(state, provider), /未带入当前修改/);
    load(state, bound.id);
    assert.equal(state.connections[provider].keyRef, ref);
    state.connections[provider].endpoint = 'https://fixture.example/updated';
    saveConnectionProfile(state, provider, 'A', named.id);
    load(state, bound.id);
    assert.equal(state.connections[provider].endpoint, 'https://fixture.example/updated');
    deleteConnectionProfile(state, provider, named.id);
    assert.equal(bound.connectionProfileId, '');
    load(state, bound.id);
    assert.equal(state.connections[provider].endpoint, 'https://fixture.example/updated');
  }
});

test('default save binds every provider to an actual interface and restores after a clean reload', () => {
  for (const [provider, normalize, save, load] of [
    ['novelai', normalizeNovelAIState, saveNovelAIPreset, loadNovelAIPreset],
    ['openai', normalizeOpenAIState, saveOpenAIPreset, loadOpenAIPreset],
    ['comfyui', normalizeComfyState, saveComfyPreset, loadComfyPreset],
    ['sdwebui', normalizeSDWebUIState, saveSDWebUIPreset, loadSDWebUIPreset],
  ]) {
    const state = fixture();
    state.provider = provider;
    const keyRef = `account:${crypto.randomUUID()}`;
    setCurrentConnection(state, provider, { endpoint: 'https://a.example', auth: 'bearer', keyRef, key: 'dummy-plaintext' });
    assert.equal(state.presetBindings[provider], AUTO_BIND);
    const first = save(state, '第一套');
    assert.equal(first.autoBindConnection, true);
    assert.equal(first.connectionProfileId, state.connectionProfileIds[provider]);
    assert.notEqual(first.connectionProfileId, AUTO_BIND);
    assert.equal(state.connectionProfiles[provider].length, 1);
    assert.match(presetSavedMessage(state, provider), /酒馆账号（加密）/);
    assert.ok(!JSON.stringify(state).includes('dummy-plaintext'));
    const fresh = JSON.parse(JSON.stringify(state));
    normalize(fresh); normalizeConnections(fresh);
    assert.equal(fresh.presetBindings[provider], AUTO_BIND);
    setCurrentConnection(fresh, provider, { endpoint: 'https://b.example' });
    load(fresh, first.id);
    assert.equal(fresh.connections[provider].keyRef, keyRef);
    assert.equal(fresh.connections[provider].endpoint, 'https://a.example');
    save(fresh);
    assert.equal(fresh.connectionProfiles[provider].length, 1);
    deleteConnectionProfile(fresh, provider, first.connectionProfileId);
    assert.equal(fresh.presetBindings[provider], '');
    assert.match(presetSavedMessage(fresh, provider), /仅保存了出图参数/);
  }
});

test('old unbound presets keep their behavior until explicitly upgraded, even on reload', () => {
  const state = fixture();
  state.provider = 'novelai';
  state.novelaiPresetId = 'old';
  state.novelaiPresets = [{ id: 'old', name: '旧预设', connectionProfileId: '', params: state.novelai }];
  state.connections.novelai.keyRef = ref;
  normalizeConnections(state);
  const old = saveNovelAIPreset(state);
  assert.equal(old.connectionProfileId, '');
  assert.match(renderPresetBinding(state, old), /绑定当前接口并保存/);
  state.presetBindings.novelai = AUTO_BIND;
  saveNovelAIPreset(state);
  assert.equal(resolvePresetConnection(state, 'novelai', old).keyRef, ref);
  assert.doesNotMatch(renderPresetBinding(state, old), /绑定当前接口并保存/);
  state.presetBindings.novelai = '';
  saveNovelAIPreset(state);
  normalizeConnections(state);
  assert.equal(state.presetBindings.novelai, '');
  assert.equal(resolvePresetConnection(state, 'novelai', old), null);
});

test('auto binding shares unchanged profiles but never overwrites a shared or manually named profile', () => {
  const state = fixture();
  state.connections.novelai.keyRef = ref;
  const first = saveNovelAIPreset(state, 'A'), second = saveNovelAIPreset(state, 'B');
  assert.equal(first.connectionProfileId, second.connectionProfileId);
  state.connections.novelai.keyRef = `account:${crypto.randomUUID()}`;
  assert.equal(novelAIPresetDirty(state), true);
  saveNovelAIPreset(state);
  assert.notEqual(first.connectionProfileId, second.connectionProfileId);
  assert.equal(resolvePresetConnection(state, 'novelai', first).keyRef, ref);
  const id = second.connectionProfileId;
  state.connections.novelai.endpoint = 'https://example.test';
  saveNovelAIPreset(state);
  assert.equal(second.connectionProfileId, id);
  assert.equal(novelAIPresetDirty(state), false);
  const manual = saveConnectionProfile(state, 'novelai', '手动接口');
  saveNovelAIPreset(state);
  assert.equal(second.connectionProfileId, manual.id);
  state.connections.novelai.endpoint = 'https://new.example';
  saveNovelAIPreset(state);
  assert.notEqual(second.connectionProfileId, manual.id);
  assert.equal(manual.connection.endpoint, 'https://example.test');
});

test('rejected settings and oversized workflow leave no new profiles or partial updates', async () => {
  const state = fixture();
  state.connections.novelai.keyRef = ref;
  saveNovelAIPreset(state, 'Existing');
  state.connections.novelai.keyRef = `account:${crypto.randomUUID()}`;
  state.novelai.steps = 8;
  const before = structuredClone(state);
  for (const name of [undefined, 'New']) {
    await assert.rejects(editConnectionLibrary(state, 'novelai', () => saveNovelAIPreset(state, name),
      async () => { throw new Error('host rejected'); }), /host rejected/);
    assert.deepEqual(state, before);
  }
  state.comfyPresets.push({ id: 'large', name: '已满', config: { graph: 'x'.repeat(1536 * 1024) } });
  state.connections.comfyui.endpoint = 'https://workflow.example';
  const full = structuredClone(state);
  await assert.rejects(editConnectionLibrary(state, 'comfyui', () => saveComfyPreset(state, 'Too large'),
    () => assert.fail('must not persist')), /空间已满/);
  assert.deepEqual(state, full);
});

test('a positive write response is not sufficient when read-back differs or access is denied', async () => {
  for (const deniedAt of ['', 'credential/status', 'credential/write', 'credential/read']) {
    const saved = storage();
    const vault = createCredentialVault({ account: 'alice', storage: saved, serverRequest: async (action) => {
      if (action === deniedAt) throw Object.assign(new Error('private server error'), { status: 403 });
      if (action === 'credential/status') return { available: true, version: 1, encrypted: true };
      if (action === 'credential/write') return { id: crypto.randomUUID() };
      assert.equal(action, 'credential/read');
      return { value: 'wrong' };
    } });
    await assert.rejects(vault.write('novelai', 'fixture-only'), { code: deniedAt ? 'CREDENTIAL_DENIED' : 'CREDENTIAL_VERIFY' });
    assert.equal(saved.data.size, 0);
  }
});

test('repair only relinks the selected matching profile and its dependent presets on all image providers', () => {
  for (const [provider, normalize, save, load] of [
    ['novelai', normalizeNovelAIState, saveNovelAIPreset, loadNovelAIPreset],
    ['openai', normalizeOpenAIState, saveOpenAIPreset, loadOpenAIPreset],
    ['comfyui', normalizeComfyState, saveComfyPreset, loadComfyPreset],
    ['sdwebui', normalizeSDWebUIState, saveSDWebUIPreset, loadSDWebUIPreset],
  ]) {
    const state = fixture();
    const keyRef = `account:${crypto.randomUUID()}`;
    const saved = { ref: `account:${crypto.randomUUID()}`, replacedMissing: true };
    setCurrentConnection(state, provider, { keyRef, endpoint: 'https://a.example', auth: 'bearer' });
    const previous = { ...state.connections[provider] };
    const other = saveConnectionProfile(state, provider, 'Other');
    const selected = saveConnectionProfile(state, provider, 'Shared');
    const first = save(state, 'A'), second = save(state, 'B');
    assert.equal(second.connectionProfileId, selected.id);
    state.presetBindings[provider] = '';
    const unbound = save(state, 'Params');
    load(state, first.id);
    const before = structuredClone(state);
    assert.equal(repairCredentialBindings(state, provider, previous, { ...saved, replacedMissing: false }), 0);
    assert.deepEqual(state, before);
    assert.equal(repairCredentialBindings(state, provider, previous, saved), 2);
    assert.equal(other.connection.keyRef, keyRef);
    assert.equal(resolvePresetConnection(state, provider, unbound), null);
    const fresh = structuredClone(state);
    normalize(fresh); normalizeConnections(fresh);
    for (const preset of [first, second]) {
      load(fresh, preset.id);
      assert.equal(fresh.connections[provider].keyRef, saved.ref);
    }
  }
});

test('repair rejects changed destinations, identities, different records and browser credentials', () => {
  const state = fixture(), provider = 'sdwebui';
  const old = `account:${crypto.randomUUID()}`;
  setCurrentConnection(state, provider, { keyRef: old, endpoint: 'https://a.example', auth: 'basic', username: 'one' });
  const previous = { ...state.connections[provider] };
  const saved = { ref: `account:${crypto.randomUUID()}`, replacedMissing: true };
  const preset = saveSDWebUIPreset(state, 'Original');
  for (const change of [{ endpoint: 'https://b.example' }, { username: 'two' }, { auth: 'bearer' },
    { keyRef: `account:${crypto.randomUUID()}` }, { keyRef: old.replace('account:', 'browser:') }]) {
    state.connections[provider] = { ...previous, ...change };
    for (const prior of [previous, state.connections[provider]]) {
      assert.equal(repairCredentialBindings(state, provider, prior, saved), 0);
      assert.equal(resolvePresetConnection(state, provider, preset).keyRef, old);
    }
  }
});

test('legacy snapshots repair only the selected preset, with rollback on settings failure', async () => {
  const state = fixture(), provider = 'novelai';
  const keyRef = `account:${crypto.randomUUID()}`;
  const saved = { ref: `account:${crypto.randomUUID()}`, replacedMissing: true };
  setCurrentConnection(state, provider, { keyRef, endpoint: 'https://a.example' });
  state.presetBindings.novelai = 'legacy';
  saveNovelAIPreset(state, 'First'); saveNovelAIPreset(state, 'Second');
  const repair = () => repairCredentialBindings(state, provider, state.connections[provider], saved);
  await assert.rejects(editConnectionLibrary(state, provider, repair, () => { throw new Error('rejected'); }), /rejected/);
  assert.deepEqual(state.novelaiPresets.map(p => p.connection.keyRef), [keyRef, keyRef]);
  assert.equal(repair(), 1);
  assert.deepEqual(state.novelaiPresets.map(p => p.connection.keyRef), [keyRef, saved.ref]);
});

test('unavailable routes and login, permission or network failures never trigger account repair', async () => {
  const keyRef = `account:${crypto.randomUUID()}`;
  const detail = 'private fixture detail';
  for (const [error, code] of [
    [{ status: 401 }, 'CREDENTIAL_ACCOUNT_SESSION'], [{ status: 409 }, 'CREDENTIAL_ACCOUNT_SESSION'],
    [{ status: 403 }, 'CREDENTIAL_DENIED'], [{ status: 404 }, 'CREDENTIAL_ACCOUNT_COMPONENT'],
    [{ status: 404, message: '此秘钥不属于当前接口' }, 'CREDENTIAL_INVALID'],
    [{ status: 503 }, 'CREDENTIAL_ACCOUNT_STORAGE'], [{ name: 'TimeoutError' }, 'CREDENTIAL_TIMEOUT'],
    [{ name: 'TypeError', scope: 'tavern-storage' }, 'CREDENTIAL_ACCOUNT_NETWORK'],
    [null, 'CREDENTIAL_ACCOUNT_STORAGE'],
  ]) {
    const calls = [], storageStub = storage();
    const vault = createCredentialVault({ account: 'test', storage: storageStub, serverRequest: async (action) => {
      calls.push(action);
      if (error) throw { message: detail, ...error };
      return {};
    } });
    await assert.rejects(vault.read('novelai', keyRef), { code });
    await assert.rejects(vault.save('novelai', 'fixture-only', keyRef), { code });
    assert.deepEqual(calls, ['credential/read', 'credential/read']);
    assert.equal(storageStub.data.size, 0);
    assert.ok(!credentialError(code).message.includes(detail));
  }
});

test('explicit save rechecks actual storage, detects stale cache and never accepts a different value', async () => {
  const saved = storage();
  const vault = createCredentialVault({ account: 'fixture', storage: saved, database: { read: async () => '' } });
  const keyRef = await vault.write('novelai', 'test-only');
  const request = (action, provider, options) => {
    assert.equal(action, 'read'); assert.equal(options.fresh, true);
    return vault.read(provider, options.ref, options);
  };
  await assert.rejects(verifyConnectionKey('novelai', { keyRef }, request, 'different'), { code: 'CREDENTIAL_VERIFY' });
  assert.equal(await vault.read('novelai', keyRef), 'test-only');
  saved.data.clear();
  await assert.rejects(verifyConnectionKey('novelai', { keyRef }, request), { code: 'CREDENTIAL_MISSING' });
  await assert.rejects(vault.read('novelai', keyRef), { code: 'CREDENTIAL_MISSING' });
});

test('credentials are optional only for supported keyless connections', async () => {
  const never = () => assert.fail('no credential lookup without a reference');
  for (const provider of ['comfyui', 'sdwebui', 'openai']) {
    assert.equal(await verifyConnectionKey(provider, { endpoint: 'http://127.0.0.1:8123', auth: 'none' }, never), '');
    await assert.rejects(verifyConnectionKey(provider, { endpoint: 'https://image.example', auth: 'bearer' }, never),
      { code: 'CREDENTIAL_REQUIRED' });
  }
  await assert.rejects(verifyConnectionKey('novelai', {}, never), { code: 'CREDENTIAL_REQUIRED' });
  await assert.rejects(verifyConnectionKey('openai', { endpoint: 'https://image.example' }, never), { code: 'CREDENTIAL_REQUIRED' });
});

test('connection migration is idempotent, deduplicates saved connections, and preserves legacy snapshots', () => {
  const state = { novelaiPresets: [{ id: 'old', name: 'Cake', connection: { endpoint: 'https://fixture.example', keyRef: ref } }],
    connections: { novelai: { endpoint: 'https://fixture.example', keyRef: ref } } };
  normalizeConnections(state);
  assert.equal(state.connectionProfiles.novelai.length, 1);
  const first = JSON.stringify(state.connectionProfiles);
  normalizeConnections(state);
  assert.equal(JSON.stringify(state.connectionProfiles), first);
  assert.equal(state.novelaiPresets[0].connection.keyRef, ref);
});

test('missing bindings reject before changing generation parameters', () => {
  const state = fixture();
  const original = structuredClone(state.novelai);
  state.novelaiPresets.push({ id: 'missing', name: 'Missing', params: { ...state.novelai, steps: 2 }, connectionProfileId: 'missing-service' });
  assert.throws(() => loadNovelAIPreset(state, 'missing'), /已删除/);
  assert.deepEqual(state.novelai, original);
});

test('preset parameters load independently when the bound key is unavailable', async () => {
  for (const [provider, save, load, field] of [
    ['novelai', saveNovelAIPreset, loadNovelAIPreset, 'novelai'],
    ['openai', saveOpenAIPreset, loadOpenAIPreset, 'openai'],
    ['comfyui', saveComfyPreset, loadComfyPreset, 'comfyui'],
    ['sdwebui', saveSDWebUIPreset, loadSDWebUIPreset, 'sdwebui'],
  ]) {
    const state = fixture();
    state.provider = provider;
    const workingRef = 'browser:fb6ddca3-b81b-4461-86c6-2c4e1da68004';
    setCurrentConnection(state, provider, { endpoint: 'https://unavailable.example', keyRef: ref });
    const binding = provider === 'novelai' ? 'legacy' : saveConnectionProfile(state, provider, 'Other service').id;
    state.presetBindings[provider] = binding;
    const params = () => state[field].params || state[field];
    params().positive = 'preset prompt';
    const preset = save(state, 'Other parameters');
    setCurrentConnection(state, provider, { endpoint: 'https://working.example', keyRef: workingRef });
    const working = saveConnectionProfile(state, provider, 'Working service');
    load(state, 'default');

    const result = await preparePresetConnection(state, provider, preset, (keyRef) => {
      assert.equal(keyRef, ref);
      throw credentialError('CREDENTIAL_MISSING');
    });
    assert.equal(result.connection, null);
    assert.equal(result.warning.code, 'CREDENTIAL_MISSING');
    load(state, preset.id, { keepConnection: Boolean(result.warning) });
    assert.equal(params().positive, 'preset prompt');
    assert.deepEqual(state.connections[provider], working.connection);
    assert.equal(state.connectionProfileIds[provider], working.id);
    assert.equal(state.presetBindings[provider], binding);
    assert.match(renderPresetBinding(state, preset), /当前使用接口配置中的接口/);

    const restored = await preparePresetConnection(state, provider, preset, () => 'fixture-key');
    assert.equal(restored.key, 'fixture-key');
    assert.equal(restored.connection.keyRef, ref);
    assert.equal(restored.warning, undefined);
    load(state, preset.id);
    assert.deepEqual(state.connections[provider], restored.connection);
    assert.doesNotMatch(renderPresetBinding(state, preset), /当前使用接口配置中的接口/);
  }
});

test('preset credential resolution distinguishes an absent binding, a keyless interface, and a missing key', async () => {
  const state = fixture();
  const readUnexpectedly = () => assert.fail('should not read a secret');
  const paramsOnly = await preparePresetConnection(state, 'novelai', { connectionProfileId: '' }, readUnexpectedly);
  assert.deepEqual(paramsOnly, { connection: null, key: '' });
  const keyless = await preparePresetConnection(state, 'novelai', { connection: { endpoint: 'https://fixture.example' } }, readUnexpectedly);
  assert.deepEqual(keyless, { connection: { endpoint: 'https://fixture.example', keyRef: '' }, key: '' });
  const missing = await preparePresetConnection(state, 'novelai', { connection: { keyRef: ref } }, () => '');
  assert.equal(missing.connection, null);
  assert.ok(missing.warning);
});

test('image parameter snapshots exclude every provider connection and secret reference', () => {
  const state = fixture();
  for (const provider of ['novelai', 'openai', 'comfyui']) {
    state.provider = provider;
    state.connections[provider].keyRef = ref;
    const snapshot = JSON.stringify(captureSnapshot(state));
    assert.ok(!snapshot.includes(ref));
    assert.ok(!snapshot.includes('keyRef'));
    assert.ok(!snapshot.includes('connection'));
  }
});

test('browser vault survives recreation and isolates accounts and providers', async () => {
  const saved = storage();
  const a = createCredentialVault({ account: 'a', storage: saved });
  const keyRef = await a.write('novelai', 'fixture-key');
  assert.equal(await createCredentialVault({ account: 'a', storage: saved }).read('novelai', keyRef), 'fixture-key');
  await assert.rejects(createCredentialVault({ account: 'b', storage: saved }).read('novelai', keyRef));
  await assert.rejects(a.read('openai', keyRef));
  await assert.rejects(a.write('unknown', 'fixture-key'));
});

test('keys are immutable for preset references; unchanged keys reuse references; clearing keeps older keys', async () => {
  const vault = createCredentialVault({ account: 'a', storage: storage() });
  const first = await vault.write('novelai', 'first-key');
  assert.equal(await vault.write('novelai', 'first-key', first), first);
  const second = await vault.write('novelai', 'second-key', first);
  assert.notEqual(first, second);
  assert.equal(await vault.read('novelai', first), 'first-key');
  assert.equal(await vault.write('novelai', '', second), '');
  assert.equal(await vault.read('novelai', second), 'second-key');
});

test('Tavern vault uses its supported generic namespace, provider label and immutable ID', async () => {
  const store = new Map();
  const saved = storage();
  const request = async (action, body) => {
    if (action === 'settings') return { allowKeysExposure: true };
    if (action === 'read') return { api_key_generic: [...store.values()] };
    assert.equal(body.key, 'api_key_generic');
    if (action === 'write') {
      const id = crypto.randomUUID();
      store.set(id, { id, value: body.value, label: body.label, active: true });
      return { id };
    }
    return { value: store.get(body.id)?.value };
  };
  const keyRef = await createCredentialVault({ account: 'a', storage: saved, request }).write('novelai', 'fixture-key');
  assert.ok(keyRef.startsWith('tavern:'));
  assert.equal(saved.data.size, 0);
  assert.equal(await createCredentialVault({ account: 'a', storage: saved, request }).read('novelai', keyRef), 'fixture-key');
});

test('built-in-only Tavern find restores inactive presets by exact ID without the flattened view endpoint', async () => {
  const firstId = crypto.randomUUID();
  const secondId = crypto.randomUUID();
  const actions = [];
  const records = {
    api_key_generic: [
      { id: firstId, value: 'old-preset-key', label: '灵画师 · NovelAI', active: false },
      { id: secondId, value: 'current-key', label: '灵画师 · NovelAI', active: true },
      { id: crypto.randomUUID(), value: 'other-provider-key', label: '灵画师 · OpenAI', active: false },
    ],
  };
  const request = async (action, body) => {
    actions.push(action);
    if (action === 'settings') return { allowKeysExposure: true };
    if (action === 'read') return records;
    if (action === 'find') {
      if (body.key !== 'api_key_generic') throw new Error('404: custom namespace absent from built-in secret state');
      return { value: records.api_key_generic.find(item => item.id === body.id)?.value || '' };
    }
    if (action === 'view') return { api_key_generic: 'current-key' };
    throw new Error('Unexpected write');
  };
  const saved = storage();
  const vault = createCredentialVault({ account: 'a', storage: saved, request });
  assert.equal(await vault.read('novelai', `tavern:${firstId}`), 'old-preset-key');
  assert.equal(await vault.read('novelai', `tavern:${secondId}`), 'current-key');
  assert.equal(await vault.write('novelai', 'current-key', `tavern:${secondId}`), `tavern:${secondId}`);
  assert.deepEqual(actions, ['read', 'find', 'read', 'find']);
  assert.equal(saved.data.size, 0);
  assert.equal(records.api_key_generic[0].active, false);
  await assert.rejects(vault.read('openai', `tavern:${firstId}`));
  await assert.rejects(vault.read('novelai', `tavern:${crypto.randomUUID()}`));
});

test('Tavern secret lookup failure cannot bypass disabled exposure or a rejected account view', async () => {
  let views = 0;
  const disabled = createCredentialVault({ account: 'a', storage: storage(), request: async (action) => {
    if (action === 'settings') return { allowKeysExposure: false };
    if (action === 'read') return { api_key_generic: [{ id: ref.split(':')[1], label: '灵画师 · NovelAI', value: '**********' }] };
    if (action === 'view') views++;
    throw new Error('403');
  } });
  await assert.rejects(disabled.read('novelai', ref));
  assert.equal(views, 0);
  const rejected = createCredentialVault({ account: 'a', storage: storage(), request: async (action) => {
    if (action === 'settings') return { allowKeysExposure: true };
    throw new Error('403');
  } });
  await assert.rejects(rejected.read('novelai', ref));
});

test('saving a generic secret preserves another extension active selection and provider isolation', async () => {
  const originalId = crypto.randomUUID();
  const records = [{ id: originalId, value: 'another-extension-key', label: 'Another extension', active: true }];
  const request = async (action, body) => {
    if (action === 'settings') return { allowKeysExposure: true };
    if (action === 'read') return { api_key_generic: structuredClone(records) };
    assert.equal(body.key, 'api_key_generic');
    if (action === 'write') {
      records.forEach(item => { item.active = false; });
      const id = crypto.randomUUID();
      records.push({ id, value: body.value, label: body.label, active: true });
      return { id };
    }
    if (action === 'rotate') {
      records.forEach(item => { item.active = item.id === body.id; });
      return {};
    }
    if (action === 'find') return { value: records.find(item => item.id === body.id)?.value || '' };
    throw new Error('Unsupported operation');
  };
  const saved = storage();
  const keyRef = await createCredentialVault({ account: 'a', storage: saved, request }).write('novelai', 'fixture-key');
  assert.equal(records.find(item => item.active).id, originalId);
  assert.equal(records.find(item => item.id === keyRef.split(':')[1]).active, false);
  const fresh = createCredentialVault({ account: 'a', storage: saved, request });
  assert.equal(await fresh.read('novelai', keyRef), 'fixture-key');
  await assert.rejects(fresh.read('openai', keyRef));
  await assert.rejects(fresh.read('novelai', `tavern:${originalId}`));
});

test('disabled exposure and unavailable server secret endpoints save an explicitly entered key locally', async () => {
  const saved = storage();
  const fallback = createCredentialVault({ account: 'a', storage: saved,
    request: async () => ({ allowKeysExposure: false }) });
  assert.ok((await fallback.write('novelai', 'fixture-key')).startsWith('browser:'));
  const serverStorage = storage();
  const request = async (action) => {
    if (action === 'settings') return { allowKeysExposure: true };
    throw new Error('write failed');
  };
  const fallbackRef = await createCredentialVault({ account: 'b', storage: serverStorage, request }).write('novelai', 'fixture-key');
  assert.ok(fallbackRef.startsWith('browser:'));
  assert.equal(await createCredentialVault({ account: 'b', storage: serverStorage, request }).read('novelai', fallbackRef), 'fixture-key');
  assert.match(credentialSavedMessage(fallbackRef), /当前浏览器/);
});

test('browser credential quota failures preserve existing references and never claim a new key was saved', async () => {
  const saved = storage();
  const first = await createCredentialVault({ account: 'a', storage: saved }).write('novelai', 'existing-fixture-key');
  const previous = [...saved.data.entries()];
  saved.setItem = () => { throw new DOMException('Fixture quota exceeded', 'QuotaExceededError'); };
  const vault = createCredentialVault({ account: 'a', storage: saved });
  assert.equal(await vault.read('novelai', first), 'existing-fixture-key');
  assert.equal(await vault.write('novelai', 'existing-fixture-key', first), first);
  await assert.rejects(vault.write('novelai', 'new-fixture-key', first), { code: 'CREDENTIAL_QUOTA' });
  assert.deepEqual([...saved.data.entries()], previous);
});

const databaseFixture = () => {
  const accounts = new Map();
  return (account) => {
    if (!accounts.has(account)) accounts.set(account, new Map());
    const values = accounts.get(account);
    return {
      async read(provider, id) { return values.get(`${provider}:${id}`); },
      async write(provider, id, key) {
        assert.ok(!values.has(`${provider}:${id}`));
        values.set(`${provider}:${id}`, key);
      },
    };
  };
};

test('full localStorage falls back durably and preserves immutable old preset keys and isolation', async () => {
  const saved = storage(), databases = databaseFixture();
  const original = createCredentialVault({ account: 'a', storage: saved, database: databases('a') });
  const first = await original.write('openai', 'original-fixture-key');
  const previous = [...saved.data.entries()];
  saved.setItem = () => { throw new DOMException('private detail', 'QuotaExceededError'); };
  const second = await original.write('openai', 'replacement-fixture-key', first);
  assert.notEqual(second, first);
  assert.ok(second.startsWith('browser:'));
  assert.deepEqual([...saved.data.entries()], previous);
  const fresh = createCredentialVault({ account: 'a', storage: saved, database: databases('a') });
  assert.equal(await fresh.read('openai', first), 'original-fixture-key');
  assert.equal(await fresh.read('openai', second), 'replacement-fixture-key');
  assert.equal(await fresh.write('openai', 'replacement-fixture-key', second), second);
  await assert.rejects(fresh.read('assistant', second));
  await assert.rejects(createCredentialVault({ account: 'b', storage: saved, database: databases('b') }).read('openai', second));
  assert.equal(await fresh.write('openai', '', second), '');
  assert.equal(await fresh.read('openai', second), 'replacement-fixture-key');
});

test('blocked, missing, malformed and silently discarded local storage can use independent durable storage', async () => {
  for (const kind of ['blocked', 'missing', 'malformed', 'discarded']) {
    const databases = databaseFixture(), saved = storage();
    const name = 'linghuashi-credential-vault:a';
    if (kind === 'blocked') saved.getItem = () => { throw new DOMException('private detail', 'SecurityError'); };
    if (kind === 'malformed') saved.setItem(name, '{invalid');
    if (kind === 'discarded') saved.setItem = () => {};
    const options = { account: 'a', storage: kind === 'missing' ? null : saved, database: databases('a') };
    const keyRef = await createCredentialVault(options).write('assistant', 'fixture-private-key');
    assert.equal(await createCredentialVault(options).read('assistant', keyRef), 'fixture-private-key');
    if (kind === 'malformed') assert.equal(saved.getItem(name), '{invalid');
  }
});

test('unreadable server writes never claim server persistence and do not reuse another provider secret', async () => {
  const saved = storage(), id = crypto.randomUUID();
  const request = async (action) => action === 'settings' ? { allowKeysExposure: true }
    : action === 'read' ? { api_key_generic: [] }
      : action === 'write' ? { id } : { value: 'different-fixture-key' };
  const options = { account: 'a', storage: saved, request };
  const keyRef = await createCredentialVault(options).write('openai', 'entered-fixture-key');
  assert.ok(keyRef.startsWith('browser:'));
  assert.equal(await createCredentialVault(options).read('openai', keyRef), 'entered-fixture-key');
  await assert.rejects(createCredentialVault(options).read('novelai', keyRef));
  await assert.rejects(createCredentialVault(options).read('openai', `tavern:${id}`));
});

test('failure of both local stores never caches a new key or overwrites the old reference', async () => {
  const saved = storage(), databases = databaseFixture();
  const options = { account: 'a', storage: saved, database: databases('a') };
  const original = await createCredentialVault(options).write('novelai', 'older-fixture-key');
  saved.setItem = () => { throw new DOMException('private detail', 'QuotaExceededError'); };
  const failing = createCredentialVault({ ...options, database: {
    read: options.database.read,
    async write() { throw new DOMException('private detail', 'QuotaExceededError'); },
  } });
  await assert.rejects(failing.write('novelai', 'unsaved-fixture-key', original), { code: 'CREDENTIAL_QUOTA' });
  assert.equal(await failing.read('novelai', original), 'older-fixture-key');
  await assert.rejects(failing.write('novelai', 'unsaved-fixture-key', original), { code: 'CREDENTIAL_QUOTA' });
});

test('credential failures expose only an allowlisted cause and actionable text', () => {
  const privateDetail = 'sk-private-fixture-key https://private.example/token';
  for (const error of [
    new DOMException(privateDetail, 'QuotaExceededError'),
    new DOMException(privateDetail, 'SecurityError'),
    new DOMException(privateDetail, 'TimeoutError'),
    new Error(privateDetail), { code: privateDetail, message: privateDetail },
    credentialError('CREDENTIAL_CORRUPT'),
  ]) {
    const failure = credentialFailure(error);
    assert.ok(!JSON.stringify(failure).includes(privateDetail));
    assert.ok(failure.code.startsWith('CREDENTIAL_'));
    assert.equal(credentialError(failure.code).message, failure.message);
  }
  assert.equal(credentialFailure(new Error(privateDetail), 'read').code, 'CREDENTIAL_READ');
  assert.match(credentialSavedMessage(ref), /酒馆账号/);
});
