import { randomUUID } from './crypto-compat.js';
import { CONNECTION_PROVIDERS, validKeyRef } from './connections.js';
import { createCredentialStore } from './credential-store.js';
import { credentialError, credentialFailure } from './credential-errors.js';

function accountError(error, action) {
  if (error?.status === 403) return credentialError('CREDENTIAL_DENIED');
  if (error?.status === 401 || (error?.status === 409 && action !== 'write')) return credentialError('CREDENTIAL_ACCOUNT_SESSION');
  if (error?.status === 409) return credentialError('CREDENTIAL_ACCOUNT_CONFLICT');
  if (error?.status === 404) {
    // The 0.22.x component also uses 404 for provider mismatches. Only a
    // confirmed missing record permits a repair, never a missing HTTP route.
    if (action === 'read' && error.message === '此秘钥在当前酒馆账号中不存在') return credentialError('CREDENTIAL_ACCOUNT_MISSING');
    if (action === 'read' && error.message === '此秘钥不属于当前接口') return credentialError('CREDENTIAL_INVALID');
    return credentialError('CREDENTIAL_ACCOUNT_COMPONENT');
  }
  if (error?.name === 'TimeoutError') return credentialError('CREDENTIAL_TIMEOUT');
  if (error?.name === 'TypeError' && error.scope === 'tavern-storage') return credentialError('CREDENTIAL_ACCOUNT_NETWORK');
  return credentialError('CREDENTIAL_ACCOUNT_STORAGE');
}

export function createCredentialVault({ account, storage, request, serverRequest, database }) {
  const storageName = `linghuashi-credential-vault:${encodeURIComponent(account)}`;
  const durable = database || createCredentialStore(account);
  let legacyMode, accountVaultStatus;
  const cache = new Map();
  const secretName = 'api_key_generic';
  const secretLabel = (provider) => `灵画师 · ${{ novelai: 'NovelAI', openai: 'OpenAI', comfyui: 'ComfyUI', sdwebui: 'SDWebUI', assistant: '提示词助手', localtools: '本地组件' }[provider]}`;
  const assertProvider = (provider) => {
    if (![...CONNECTION_PROVIDERS, 'assistant', 'localtools'].includes(provider)) throw new Error('未知接口类型');
  };
  const browserSecrets = () => {
    if (!storage) throw credentialError('CREDENTIAL_UNAVAILABLE');
    let saved;
    try { saved = JSON.parse(storage.getItem(storageName) || '{}'); }
    catch (error) {
      if (error instanceof SyntaxError) throw credentialError('CREDENTIAL_CORRUPT');
      throw error;
    }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw credentialError('CREDENTIAL_CORRUPT');
    return saved;
  };
  async function serverVaultAvailable() {
    if (!serverRequest) return false;
    // Positive discovery is cached for this page. Retry failed or unsupported discovery
    // after a short interval, so installing the component does not require a new login.
    if (!accountVaultStatus || Date.now() >= accountVaultStatus.until) {
      const probe = { until: Infinity };
      probe.result = Promise.resolve().then(() => serverRequest('credential/status', {})).then((status) => {
        if (status?.available === false && !status.encrypted) { probe.until = Date.now() + 30000; return false; }
        if (status?.available === true && status.encrypted === true && status.version === 1) return true;
        throw credentialError('CREDENTIAL_ACCOUNT_STORAGE');
      }).catch((error) => {
        if (accountVaultStatus === probe) accountVaultStatus = null;
        if (error?.code === 'CREDENTIAL_LEGACY_ACCOUNT') throw credentialError(error.code);
        throw accountError(error, 'status');
      });
      accountVaultStatus = probe;
    }
    return accountVaultStatus.result;
  }
  async function storageMode() {
    if (await serverVaultAvailable()) return 'account';
    legacyMode ||= request
      ? Promise.resolve().then(() => request('settings', {})).then((data) => data.allowKeysExposure ? 'tavern' : 'browser').catch(() => 'browser')
      : Promise.resolve('browser');
    return legacyMode;
  }
  async function readAccount(provider, id) {
    if (!serverRequest) throw credentialError('CREDENTIAL_ACCOUNT_STORAGE');
    let result;
    try { result = await serverRequest('credential/read', { provider, id }); }
    catch (error) { throw accountError(error, 'read'); }
    if (typeof result?.value !== 'string' || !result.value.trim()) throw credentialError('CREDENTIAL_ACCOUNT_STORAGE');
    return result.value;
  }
  async function read(provider, ref, { fresh = false } = {}) {
    assertProvider(provider);
    if (!ref) return '';
    if (!validKeyRef(ref)) throw credentialError('CREDENTIAL_INVALID');
    const cacheId = `${provider}:${ref}`;
    if (fresh) cache.delete(cacheId);
    else if (cache.has(cacheId)) return cache.get(cacheId);
    const [store, id] = ref.split(':');
    let value;
    if (store === 'account') {
      value = await readAccount(provider, id);
    } else if (store === 'tavern') {
      if (!request) throw credentialError('CREDENTIAL_MISSING');
      const state = await request('read', {});
      const records = state?.[secretName];
      const record = Array.isArray(records)
        ? records.find((item) => item.id === id && item.label === secretLabel(provider)) : null;
      if (!record) throw credentialError('CREDENTIAL_MISSING');
      const data = await request('find', { key: secretName, id });
      value = data?.value;
    } else {
      let failure;
      try { value = browserSecrets()[id]?.[provider]; } catch (error) { failure = error; }
      if (typeof value !== 'string' || !value) {
        try { value = await durable.read(provider, id); }
        catch (error) { failure ||= error; }
      }
      if (typeof value !== 'string' || !value) {
        // An old settings/preset/task reference can still resolve to its migrated record.
        if (await serverVaultAvailable()) {
          try { value = await readAccount(provider, id); }
          catch (error) { if (error.code !== 'CREDENTIAL_ACCOUNT_MISSING') throw error; }
        }
        if (!value && failure) throw credentialError(credentialFailure(failure, 'read').code);
      }
    }
    if (typeof value !== 'string' || !value) throw credentialError('CREDENTIAL_MISSING');
    if (!fresh) cache.set(cacheId, value);
    return value;
  }
  async function save(provider, value, ref = '') {
    assertProvider(provider);
    if (typeof value !== 'string' || value.length > 4096) throw credentialError('CREDENTIAL_INVALID');
    const key = value.trim();
    if (!key) return { ref: '' };
    let sameReference = false, replacedMissing = false;
    if (ref) {
      // A reset can remove the server record while an older page still has its value.
      try { sameReference = await read(provider, ref, { fresh: ref.startsWith('account:') }) === key; }
      catch (error) {
        if (ref.startsWith('account:')) {
          if (error.code !== 'CREDENTIAL_ACCOUNT_MISSING') throw error;
          replacedMissing = true;
        }
      }
    }
    if (sameReference && !ref.startsWith('browser:')) return { ref };
    let store;
    try { store = await storageMode(); }
    catch (error) {
      // Reusing an existing local key is not a new save. Do not downgrade a
      // new or changed secret to plaintext when the account vault is unavailable.
      if (sameReference && ref.startsWith('browser:') && error.code === 'CREDENTIAL_LEGACY_ACCOUNT') return { ref };
      throw error;
    }
    let id;
    if (replacedMissing && store !== 'account') throw credentialError('CREDENTIAL_ACCOUNT_COMPONENT');
    if (sameReference && store !== 'account') return { ref };
    if (store === 'browser') return { ref: await saveInBrowser(provider, key) };
    if (store === 'account') {
      const legacyId = sameReference && ref.startsWith('browser:') ? ref.slice('browser:'.length) : '';
      let saved;
      try {
        saved = await serverRequest('credential/write', {
          provider, key, ...(legacyId ? { id: legacyId } : {}),
        });
      } catch (error) { throw accountError(error, 'write'); }
      if (!validKeyRef(`account:${saved?.id}`) || (legacyId && saved.id !== legacyId)) throw credentialError('CREDENTIAL_SERVER');
      const result = `account:${saved.id}`;
      try {
        if (await readAccount(provider, saved.id) !== key) throw credentialError('CREDENTIAL_VERIFY');
      } catch (error) {
        if (error.code === 'CREDENTIAL_ACCOUNT_MISSING') throw credentialError('CREDENTIAL_VERIFY');
        throw error;
      }
      cache.set(`${provider}:${result}`, key);
      return { ref: result, replacedMissing };
    }
    if (store === 'tavern') {
      const save = async () => {
        const state = await request('read', {});
        const records = state?.[secretName];
        const previous = Array.isArray(records) ? records.find((item) => item.active) : null;
        const data = await request('write', { key: secretName, value: key, label: secretLabel(provider) });
        if (!validKeyRef(`tavern:${data?.id}`)) throw credentialError('CREDENTIAL_SERVER');
        // Preserve another extension's selected generic secret. Our presets
        // always read their immutable IDs, including inactive records.
        if (previous) await request('rotate', { key: secretName, id: previous.id });
        const confirmed = await request('find', { key: secretName, id: data.id });
        if (confirmed?.value !== key) throw credentialError('CREDENTIAL_SERVER');
        return data.id;
      };
      try {
        id = globalThis.navigator?.locks
          ? await navigator.locks.request(`linghuashi-secret-write:${encodeURIComponent(account)}`, save)
          : await save();
      } catch {
        // Only the key explicitly supplied for this write can use local fallback.
        // Reading a denied Tavern reference never borrows another saved secret.
        return { ref: await saveInBrowser(provider, key) };
      }
    }
    const result = `${store}:${id}`;
    if (!validKeyRef(result)) throw credentialError('CREDENTIAL_INVALID');
    cache.set(`${provider}:${result}`, key);
    return { ref: result };
  }
  async function write(provider, value, ref) {
    return (await save(provider, value, ref)).ref;
  }
  async function saveInBrowser(provider, key) {
    const id = randomUUID();
    let failure;
    try {
      const saved = browserSecrets();
      saved[id] = { [provider]: key };
      storage.setItem(storageName, JSON.stringify(saved));
      if (browserSecrets()[id]?.[provider] !== key) throw credentialError('CREDENTIAL_UNAVAILABLE');
    } catch (error) { failure = error; }
    if (failure) {
      try { await durable.write(provider, id, key); }
      catch (error) {
        const local = credentialFailure(failure), backup = credentialFailure(error);
        throw credentialError(backup.code === 'CREDENTIAL_UNAVAILABLE' ? local.code : backup.code);
      }
    }
    const result = `browser:${id}`;
    if (!validKeyRef(result)) throw credentialError('CREDENTIAL_INVALID');
    cache.set(`${provider}:${result}`, key);
    return result;
  }
  return { read, write, save };
}
