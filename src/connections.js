import { randomUUID } from './crypto-compat.js';
import { credentialError, credentialFailure } from './credential-errors.js';
export const CONNECTION_PROVIDERS = ['novelai', 'openai', 'comfyui', 'sdwebui'];
// Never persist this UI choice as an ID: a preset always points to a real profile.
export const AUTO_BIND = '@current';
export const presetListKey = (provider) => ({ novelai: 'novelaiPresets', openai: 'openaiPresets',
  comfyui: 'comfyPresets', sdwebui: 'sdwebuiPresets' })[provider];
export const presetIdKey = (provider) => presetListKey(provider).slice(0, -1) + 'Id';
export const currentPreset = (state, provider) => state[presetListKey(provider)]
  ?.find((entry) => entry.id === state[presetIdKey(provider)]);
export function presetBinding(preset) {
  if (!preset || preset.id === 'default') return AUTO_BIND;
  if (preset.connectionProfileId && preset.autoBindConnection === true) return AUTO_BIND;
  // Existing unbound presets must continue to be parameter-only after an upgrade.
  return preset.connectionProfileId || (preset.connection ? 'legacy' : '');
}
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
const timeout = (value, fallback, max) => Math.max(5, Math.min(max, Math.round(Number(value) || fallback)));

export function validKeyRef(value) {
  return typeof value === 'string' && /^(?:account|tavern|browser):[a-f0-9-]{36}$/.test(value);
}

export function normalizeConnection(provider, value = {}) {
  const input = value && typeof value === 'object' ? value : {};
  const result = {
    keyRef: validKeyRef(input.keyRef) ? input.keyRef : '',
    endpoint: text(input.endpoint, 512),
  };
  if (provider === 'openai') {
    result.path = text(input.path, 200) || '/images/generations';
    result.timeout = timeout(input.timeout, 180, 600);
  } else if (provider === 'comfyui') {
    result.auth = input.auth === 'bearer' ? 'bearer' : 'none';
    result.timeout = timeout(input.timeout, 15, 120);
  } else if (provider === 'sdwebui') {
    result.auth = ['basic', 'bearer'].includes(input.auth) ? input.auth : 'none';
    result.username = text(input.username, 200);
    result.timeout = timeout(input.timeout, 600, 600);
    result.textTaskId = input.textTaskId === true;
    result.imageTaskId = input.imageTaskId === true;
    result.progressMode = ['internal', 'native'].includes(input.progressMode) ? input.progressMode : 'none';
  }
  return result;
}

export function normalizeConnections(state) {
  const saved = state.connections || {};
  state.connections = Object.fromEntries(CONNECTION_PROVIDERS.map((provider) => [
    provider, normalizeConnection(provider, saved[provider] || (provider === 'openai' ? {
      endpoint: state.openaiEndpoint, path: state.openaiPath, timeout: state.openaiTimeout,
    } : provider === 'comfyui' ? { timeout: state.comfyTimeout } : {})),
  ]));
  const migrated = state.connectionLibraryVersion === 1;
  const library = state.connectionProfiles || {};
  const selected = state.connectionProfileIds || {};
  state.connectionProfiles = {};
  state.connectionProfileIds = {};
  state.presetBindings = state.presetBindings && typeof state.presetBindings === 'object' && !Array.isArray(state.presetBindings) ? state.presetBindings : {};
  for (const provider of CONNECTION_PROVIDERS) {
    const ids = new Set(), names = new Set();
    const entries = (Array.isArray(library[provider]) ? library[provider] : []).slice(0, 50).flatMap((entry) => {
      const name = text(entry?.name, 40).trim();
      if (!entry || !validProfileId(entry.id) || !name || ids.has(entry.id) || names.has(name.toLocaleLowerCase())) return [];
      ids.add(entry.id); names.add(name.toLocaleLowerCase());
      return [{ id: entry.id, name, connection: normalizeConnection(provider, entry.connection),
        ...(entry.autoManaged === true ? { autoManaged: true } : {}) }];
    });
    if (!migrated && !entries.length) {
      const current = normalizeConnection(provider, state.connections[provider]);
      const add = (name, connection) => {
        const same = entries.find((entry) => JSON.stringify(entry.connection) === JSON.stringify(connection));
        if (same) return same.id;
        const entry = { id: randomUUID(), name: uniqueName(entries, name), connection };
        entries.push(entry);
        return entry.id;
      };
      state.connectionProfileIds[provider] = add('当前接口', current);
      const presets = state[presetListKey(provider)] || [];
      for (const preset of presets) {
        if (preset.connection && entries.length < 50) add(preset.name, normalizeConnection(provider, preset.connection));
      }
    } else state.connectionProfileIds[provider] = entries.some((entry) => entry.id === selected[provider]) ? selected[provider] : '';
    state.connectionProfiles[provider] = entries;
    state.presetBindings[provider] = presetBinding(currentPreset(state, provider));
  }
  state.connectionLibraryVersion = 1;
}

export function presetConnection(provider, preset) {
  if (Object.hasOwn(preset || {}, 'connectionProfileId')) return {
    connectionProfileId: validProfileId(preset.connectionProfileId) ? preset.connectionProfileId : '',
    ...(validProfileId(preset.connectionProfileId) && preset.autoBindConnection === true ? { autoBindConnection: true } : {}),
  };
  return preset?.connection && typeof preset.connection === 'object'
    ? { connection: normalizeConnection(provider, preset.connection) } : {};
}

export function connectionDirty(state, provider, preset) {
  if (state.presetBindings?.[provider] !== undefined && state.presetBindings[provider] !== presetBinding(preset)) return true;
  if (preset?.autoBindConnection && preset.connectionProfileId) {
    const entry = state.connectionProfiles[provider].find((row) => row.id === preset.connectionProfileId);
    return !entry || !matchesCurrent(state, provider, entry);
  }
  if (Object.hasOwn(preset || {}, 'connectionProfileId')) return false;
  return Boolean(preset?.connection) && JSON.stringify(normalizeConnection(provider, state.connections?.[provider]))
    !== JSON.stringify(normalizeConnection(provider, preset.connection));
}

export function applyPresetConnection(state, provider, preset, { keepConnection = false } = {}) {
  const value = keepConnection ? null : resolvePresetConnection(state, provider, preset);
  if (state.presetBindings) state.presetBindings[provider] = presetBinding(preset);
  if (!value) return;
  setCurrentConnection(state, provider, value);
  if (state.connectionProfileIds) state.connectionProfileIds[provider] = preset.connectionProfileId
    || state.connectionProfiles[provider]?.find((entry) => JSON.stringify(entry.connection) === JSON.stringify(value))?.id || '';
}

export function setCurrentConnection(state, provider, value) {
  state.connections[provider] = normalizeConnection(provider, value);
  const connection = state.connections[provider];
  if (provider === 'openai') {
    state.openaiEndpoint = connection.endpoint;
    state.openaiPath = connection.path;
    state.openaiTimeout = connection.timeout;
  } else if (provider === 'comfyui') state.comfyTimeout = connection.timeout;
}

export const validProfileId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const assertProvider = (provider) => {
  if (!CONNECTION_PROVIDERS.includes(provider)) throw new Error('未知接口类型');
};
const uniqueName = (entries, value) => {
  let name = value.slice(0, 34), suffix = 1;
  while (entries.some((entry) => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase())) name = `${value.slice(0, 34)} ${++suffix}`;
  return name;
};

export function resolvePresetConnection(state, provider, preset) {
  if (preset?.connectionProfileId) {
    const entry = state.connectionProfiles?.[provider]?.find((item) => item.id === preset.connectionProfileId);
    if (!entry) throw new Error('预设绑定的接口已删除，请选择其他接口或取消绑定');
    return normalizeConnection(provider, entry.connection);
  }
  return Object.hasOwn(preset || {}, 'connectionProfileId') ? null
    : preset?.connection ? normalizeConnection(provider, preset.connection) : null;
}

export async function preparePresetConnection(state, provider, preset, readKey) {
  const connection = resolvePresetConnection(state, provider, preset);
  if (!connection?.keyRef) return { connection, key: '' };
  try {
    const key = await readKey(connection.keyRef);
    if (!key) throw credentialError('CREDENTIAL_MISSING');
    return { connection, key };
  } catch (error) {
    return { connection: null, warning: credentialFailure(error, 'read') };
  }
}

export function matchesCurrent(state, provider, entry) {
  return JSON.stringify(entry.connection) === JSON.stringify(normalizeConnection(provider, state.connections[provider]));
}

// Only a verified replacement of a missing account record can repair an
// existing binding. Normal key rotation must leave saved presets unchanged.
export function repairCredentialBindings(state, provider, previous, saved) {
  if (!saved.replacedMissing || !validKeyRef(saved.ref) || !saved.ref.startsWith('account:')
    || !validKeyRef(previous.keyRef) || !previous.keyRef.startsWith('account:') || saved.ref === previous.keyRef) return 0;
  const live = state.connections[provider];
  const sameService = (connection) => connection?.keyRef === previous.keyRef
    && ['endpoint', 'path', 'auth', 'username'].every((key) => connection[key] === previous[key]);
  if (!sameService(live)) return 0;
  const selected = state.connectionProfiles[provider].find((row) => row.id === state.connectionProfileIds[provider]);
  const presets = state[presetListKey(provider)] || [];
  let count = 0;
  if (selected && sameService(selected.connection)) {
    selected.connection.keyRef = saved.ref;
    count = presets.filter((row) => row.connectionProfileId === selected.id).length;
  }
  const preset = currentPreset(state, provider);
  if (presetBinding(preset) === 'legacy' && sameService(preset.connection)) {
    preset.connection.keyRef = saved.ref;
    count++;
  }
  return count;
}

function autoProfile(state, provider, preset) {
  const entries = state.connectionProfiles[provider];
  const selected = entries.find((row) => row.id === state.connectionProfileIds[provider]);
  const same = selected && matchesCurrent(state, provider, selected) ? selected
    : entries.find((row) => matchesCurrent(state, provider, row));
  if (same) {
    state.connectionProfileIds[provider] = same.id;
    return same.id;
  }
  // Never replace a shared service or a different manually maintained profile.
  const shared = selected && state[presetListKey(provider)]?.some((row) =>
    row.id !== preset.id && row.connectionProfileId === selected.id);
  const own = selected?.autoManaged && preset.autoBindConnection && preset.connectionProfileId === selected.id;
  const initial = normalizeConnection(provider);
  if (provider === 'openai' && selected?.connection.endpoint === 'https://api.openai.com/v1') initial.endpoint = selected.connection.endpoint;
  const empty = selected?.name === '当前接口' && JSON.stringify(selected.connection) === JSON.stringify(initial);
  const entry = !shared && (own || empty)
    ? saveConnectionProfile(state, provider, selected.name, selected.id)
    : saveConnectionProfile(state, provider, uniqueName(entries, `${preset.name} 接口`));
  entry.autoManaged = true;
  return entry.id;
}

export function savePresetBinding(state, provider, preset) {
  const binding = state.presetBindings?.[provider];
  const id = binding === AUTO_BIND ? autoProfile(state, provider, preset) : binding;
  if (id && id !== 'legacy' && !state.connectionProfiles[provider].some((entry) => entry.id === id)) {
    throw new Error('绑定接口不存在');
  }
  delete preset.connection;
  delete preset.connectionProfileId;
  delete preset.autoBindConnection;
  if (id === 'legacy' || id === undefined) preset.connection = normalizeConnection(provider, state.connections[provider]);
  else {
    preset.connectionProfileId = id || '';
    if (binding === AUTO_BIND) preset.autoBindConnection = true;
  }
  return preset;
}

export function saveConnectionProfile(state, provider, name, id = '') {
  assertProvider(provider);
  const entries = state.connectionProfiles[provider];
  const title = String(name || '').trim();
  if (!title || title.length > 40) throw new Error('接口名称需为 1 至 40 个字符');
  if (entries.some((entry) => entry.id !== id && entry.name.toLocaleLowerCase() === title.toLocaleLowerCase())) throw new Error('已有同名接口');
  const previous = entries.find((entry) => entry.id === id);
  if (id && !previous) throw new Error('接口配置不存在');
  if (!previous && entries.length >= 50) throw new Error('每种模式最多保存 50 个接口');
  const entry = { id: previous?.id || randomUUID(), name: title, connection: normalizeConnection(provider, state.connections[provider]) };
  if (previous) entries.splice(entries.indexOf(previous), 1, entry);
  else entries.push(entry);
  state.connectionProfileIds[provider] = entry.id;
  return entry;
}

export function deleteConnectionProfile(state, provider, id) {
  assertProvider(provider);
  state.connectionProfiles[provider] = state.connectionProfiles[provider].filter((entry) => entry.id !== id);
  if (state.connectionProfileIds[provider] === id) state.connectionProfileIds[provider] = '';
  for (const preset of state[presetListKey(provider)] || []) {
    if (preset.connectionProfileId === id) {
      if (preset.autoBindConnection && preset.id === state[presetIdKey(provider)]) state.presetBindings[provider] = '';
      preset.connectionProfileId = '';
      delete preset.autoBindConnection;
    }
  }
  if (state.presetBindings[provider] === id) state.presetBindings[provider] = '';
}

// Keep the live interface (and any freshly verified credential) separate from the
// preset library. A failed size check or host save must not leave a half-bound preset.
export async function editConnectionLibrary(state, provider, edit, commit) {
  const list = presetListKey(provider), id = presetIdKey(provider);
  const previous = { presets: state[list], id: state[id], profiles: state.connectionProfiles[provider],
    selected: state.connectionProfileIds[provider], binding: state.presetBindings[provider] };
  state[list] = structuredClone(previous.presets);
  state.connectionProfiles[provider] = structuredClone(previous.profiles);
  try {
    const result = edit();
    await commit();
    return result;
  } catch (error) {
    state[list] = previous.presets;
    state[id] = previous.id;
    state.connectionProfiles[provider] = previous.profiles;
    state.connectionProfileIds[provider] = previous.selected;
    state.presetBindings[provider] = previous.binding;
    throw error;
  }
}

export async function verifyConnectionKey(provider, connection, request, expected = '') {
  const { keyRef, endpoint, auth } = connection;
  if (!keyRef) {
    if (expected.trim()) throw credentialError('CREDENTIAL_VERIFY');
    let local = false;
    try { local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname); } catch {}
    if (provider === 'novelai' || (provider === 'openai' && !local) || (auth && auth !== 'none')) {
      throw credentialError('CREDENTIAL_REQUIRED');
    }
    return '';
  }
  const value = await request('read', provider, { ref: keyRef, fresh: true });
  if (!value) throw credentialError('CREDENTIAL_MISSING');
  if (expected.trim() && value !== expected.trim()) throw credentialError('CREDENTIAL_VERIFY');
  return value;
}
