import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const CREDENTIAL_ACTIONS = ['credential/status', 'credential/read', 'credential/write'];
const PROVIDERS = new Set(['novelai', 'openai', 'comfyui', 'sdwebui', 'assistant', 'localtools']);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);

async function atomicFile(target, bytes) {
  const temporary = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, target);
    await fs.chmod(target, 0o600).catch(() => {});
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

export async function loadOrCreateCredentialMasterKey(dataRoot) {
  if (typeof dataRoot !== 'string' || !path.isAbsolute(dataRoot)) throw fail('酒馆账号秘钥库未配置', 503);
  const directory = path.join(path.resolve(dataRoot), '.linghuashi');
  const target = path.join(directory, 'credential-master.key');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await fs.lstat(directory)).isSymbolicLink()) throw fail('酒馆账号秘钥库目录无效', 503);
  await fs.chmod(directory, 0o700);
  try {
    const encoded = crypto.randomBytes(32).toString('base64url');
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, encoded, { mode: 0o600, flag: 'wx' });
      await fs.link(temporary, target);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  } catch (error) {
    if (error.code !== 'EEXIST') throw fail('酒馆账号秘钥库初始化失败', 503);
  }
  let key;
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid master key file');
    const encoded = (await fs.readFile(target, 'utf8')).trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) throw new Error('invalid master key encoding');
    key = Buffer.from(encoded, 'base64url');
    await fs.chmod(target, 0o600).catch(() => {});
  } catch { throw fail('酒馆账号秘钥库无法读取', 503); }
  if (key.length !== 32) throw fail('酒馆账号秘钥库格式无效', 503);
  return key;
}

export function createAccountCredentialVault({ root, handle, masterKey }) {
  const file = path.join(root, 'credentials.v1.json');
  const key = Buffer.from(masterKey || []);
  const aad = (provider, id) => Buffer.from(`linghuashi:${handle}:${provider}:${id}`);
  const validate = (provider, id) => {
    if (!PROVIDERS.has(provider)) throw fail('秘钥接口类型无效');
    if (typeof id !== 'string' || !UUID.test(id || '')) throw fail('秘钥标识无效');
  };
  async function readRecords() {
    if (key.length !== 32) throw fail('酒馆账号秘钥库尚未启用', 503);
    let value;
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw fail('酒馆账号秘钥记录文件无效', 500);
      if (stat.size > 2 * 1024 * 1024) throw fail('酒馆账号秘钥记录过大', 500);
      const bytes = await fs.readFile(file);
      if (bytes.length > 2 * 1024 * 1024) throw fail('酒馆账号秘钥记录过大', 500);
      value = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { version: 1, records: {} };
      if (error.status) throw error;
      throw fail('酒馆账号秘钥记录无法读取', 500);
    }
    if (value?.version !== 1 || !object(value.records)) throw fail('酒馆账号秘钥记录格式无效', 500);
    return value;
  }
  async function saveRecords(value) {
    await atomicFile(file, JSON.stringify(value));
  }
  function encrypt(provider, id, value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad(provider, id));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { provider, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'), updatedAt: Date.now() };
  }
  function decrypt(provider, id, value) {
    if (!object(value) || value.provider !== provider) throw fail('此秘钥不属于当前接口', 404);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64url'));
      decipher.setAAD(aad(provider, id));
      decipher.setAuthTag(Buffer.from(value.tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(value.ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    } catch { throw fail('酒馆账号秘钥校验失败，请重新保存', 500); }
  }
  return {
    async dispatch(action, body = {}) {
      if (key.length !== 32) throw fail('酒馆账号秘钥库尚未启用', 503);
      if (action === 'credential/status') return { available: true, version: 1, encrypted: true };
      if (action === 'credential/write') {
        const provider = body.provider;
        const value = typeof body.key === 'string' ? body.key.trim() : '';
        if (!PROVIDERS.has(provider) || !value || Buffer.byteLength(value, 'utf8') > 4096) throw fail('秘钥内容无效');
        const saved = await readRecords();
        const id = body.id === undefined ? crypto.randomUUID() : body.id;
        validate(provider, id);
        if (Object.hasOwn(saved.records, id)) {
          const existing = saved.records[id];
          if (existing?.provider !== provider || decrypt(provider, id, existing) !== value) {
            throw fail('秘钥记录不可覆盖，请重新保存', 409);
          }
          return { id };
        }
        if (Object.keys(saved.records).length >= 300) throw fail('酒馆账号最多保存 300 条秘钥记录，请整理接口配置', 409);
        saved.records[id] = encrypt(provider, id, value);
        await saveRecords(saved);
        const check = await readRecords();
        if (decrypt(provider, id, check.records[id]) !== value) throw fail('秘钥写入校验失败', 500);
        return { id };
      }
      if (action === 'credential/read') {
        const { provider, id } = body;
        validate(provider, id);
        const saved = await readRecords();
        const record = saved.records[id];
        if (!record) throw fail('此秘钥在当前酒馆账号中不存在', 404);
        return { value: decrypt(provider, id, record) };
      }
      throw fail('未知秘钥操作');
    },
  };
}
