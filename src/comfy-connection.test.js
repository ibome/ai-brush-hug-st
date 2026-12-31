import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMFY_LOCAL, normalizeComfyEndpoint, inspectComfyAddress, comfyCorsArgument } from './comfy-connection.js';
import { parseAnswers, matchAnswers } from './user-answers.js';

globalThis.window = { addEventListener() {} };
const { probeComfyUI } = await import('./ui/comfyui.js');
const { runNetworkDiagnostics, formatNetworkDiagnostics, explainComfyNetworkError, comfyNeedsCorsHelp } = await import('./network-diagnostics.js');
const environment = { location: new URL('http://127.0.0.1:8000/private/page'), navigator: { userAgent: 'Windows' } };
const context = { provider: 'comfyui', endpoint: `${COMFY_LOCAL}/comfyui`, auth: 'none' };
const stats = () => Response.json({ system: { os: 'private-os' }, devices: [{ name: 'private-device' }] });
const inspect = (url) => inspectComfyAddress(url, environment);
const diagnose = (fetcher, config = context, options = {}) => runNetworkDiagnostics(config, {
  environment, fetcher: (url, init) => url.startsWith(environment.location.origin) ? new Response('page') : fetcher(url, init), ...options,
});

test('local suggestions are opt-in; production roots and port choices stay intact', () => {
  assert.equal(normalizeComfyEndpoint('  http://127.0.0.1:8188/comfyui/// '), context.endpoint);
  assert.equal(inspect(context.endpoint).suggestion, COMFY_LOCAL);
  assert.equal(inspect('localhost:8288/comfyUI').suggestion, 'http://localhost:8288');
  assert.equal(inspect('[::1]:8188').suggestion, 'http://[::1]:8188');
  assert.equal(inspect('127.0.0.1:8188').suggestion, COMFY_LOCAL);
  assert.equal(inspect('192.168.1.2:8188').suggestion, 'http://192.168.1.2:8188');
  assert.match(inspect('http://localhost').hint, /端口/);
  assert.match(inspect('http://127.0.0.1:8000').hint, /酒馆/);
  for (const root of ['https://draw.test/comfyui', 'http://127.0.0.1:8188/service/comfyui', 'https://draw.test/prefix/api']) {
    assert.equal(inspect(root).suggestion, '');
    for (const path of ['prompt', 'system_stats', 'system_stats/system_stats', 'index.html', 'queue', 'object_info']) {
      assert.equal(inspect(`${root}/${path}/`).suggestion, root);
    }
  }
});

test('malformed addresses never get rebuilt or probed with a credential', async () => {
  for (const endpoint of ['http://u:p@host.test', 'https://draw.test/?key=private', 'https://draw.test/#',
    'http://127.0.0.1:99999', 'ftp://draw.test', 'https://a.test\\private', 'http://127.0.0.1:8188/path name']) {
    assert.throws(() => normalizeComfyEndpoint(endpoint));
    assert.equal(inspect(endpoint).suggestion, undefined);
    await assert.rejects(probeComfyUI(endpoint, 'private', { auth: 'bearer', fetcher: () => assert.fail() }), /地址/);
  }
  for (const key of ['', 'one\ntwo', '错误']) {
    await assert.rejects(probeComfyUI(COMFY_LOCAL, key, { auth: 'bearer', fetcher: () => assert.fail() }), /令牌/);
  }
});

test('CORS copy is scoped to the tavern origin and never includes a custom path, query or wildcard', () => {
  for (const origin of ['http://127.0.0.1:8000', 'http://localhost:8000', 'http://[::1]:8000', 'https://tavern.test:8443']) {
    assert.equal(comfyCorsArgument(`${origin}/private?secret=x`), `--enable-cors-header ${origin}`);
  }
  for (const value of ['*', 'null', 'file:///app', 'tauri://localhost', 'https://*.test', 'https://a&b.test']) {
    assert.equal(comfyCorsArgument(value), '');
  }
  assert.equal(inspectComfyAddress(COMFY_LOCAL, { navigator: { userAgent: 'iPhone' } }).mobile, true);
  const https = { location: new URL('https://tavern.test/') };
  assert.equal(inspectComfyAddress('http://192.168.1.2:8188', https).mixed, true);
  assert.equal(inspectComfyAddress(COMFY_LOCAL, https).mixed, false);
});

test('a valid proxied root is used verbatim for all three read-only checks even with a local hint', async () => {
  const urls = [];
  const result = await probeComfyUI(context.endpoint, 'fixture', { auth: 'bearer', fetcher: async (url, init) => {
    urls.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Bearer fixture');
    assert.equal(init.redirect, 'error');
    return url.endsWith('system_stats') ? stats() : Response.json({ queue_running: [], queue_pending: [] });
  } });
  assert.deepEqual(urls, ['system_stats', 'object_info', 'queue'].map(path => `${context.endpoint}/${path}`));
  assert.deepEqual(result.warnings, []);
  const report = await diagnose(stats);
  assert.equal(report.checks.at(-1).systemInfo, true);
  assert.doesNotMatch(report.conclusions.join(' '), /不需要|跨域/);
  assert.doesNotMatch(formatNetworkDiagnostics(report), /private-os|private-device|127\.0\.0\.1/);
});

test('failed optional routes do not negate working ComfyUI system info', async () => {
  const result = await probeComfyUI(COMFY_LOCAL, '', { fetcher: async url =>
    url.endsWith('/system_stats') ? stats() : new Response(null, { status: 404 }) });
  assert.equal(result.warnings.length, 2);
});

test('status-specific errors distinguish auth, routing, busy services and bad gateways', async () => {
  for (const [status, expected] of [[401, /令牌/], [403, /权限/], [404, /根地址/], [405, /根地址/], [429, /频率/], [502, /日志/]]) {
    const fetcher = async () => new Response('private', { status });
    await assert.rejects(probeComfyUI(COMFY_LOCAL, '', { fetcher }), expected);
    const report = await diagnose(fetcher);
    assert.equal(report.checks.at(-1).httpStatus, status);
    assert.match(report.conclusions.join(' '), expected);
    assert.equal(comfyNeedsCorsHelp(report), false);
  }
});

test('HTML, null, malformed and oversized stats are not accepted as working APIs and do not leak bodies', async () => {
  for (const body of ['<html>private-marker</html>', 'null', '{}', '{"system":[],"devices":[]}', 'x'.repeat(1024 * 1024 + 1)]) {
    const fetcher = async () => new Response(body);
    await assert.rejects(probeComfyUI(COMFY_LOCAL, '', { fetcher }), /不是 ComfyUI 系统信息/);
    const report = await diagnose(fetcher);
    assert.equal(report.checks.at(-1).systemInfo, false);
    assert.match(report.conclusions.join(' '), /网页/);
    assert.doesNotMatch(formatNetworkDiagnostics(report), /private-marker|Unexpected token/);
  }
});

test('Windows report: opaque response remains ambiguous, and the secondary request is anonymous and on the original route', async () => {
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push(url);
    if (init.mode === 'no-cors') {
      assert.deepEqual(init.headers, {});
      assert.equal(init.credentials, 'omit');
      assert.equal(init.referrerPolicy, 'no-referrer');
      assert.equal(init.method, 'GET');
      return { type: 'opaque', status: 0 };
    }
    throw new TypeError('private-marker');
  };
  const report = await diagnose(fetcher);
  assert.equal(comfyNeedsCorsHelp(report), true);
  assert.match(report.conclusions.join(' '), /疑似跨域.*重定向.*无法确认.*本机直连/);
  assert.doesNotMatch(formatNetworkDiagnostics(report), /private-marker|手机|127\.0\.0\.1|\/comfyui\/system_stats/);
  assert.equal((await explainComfyNetworkError(context.endpoint, { environment, fetcher })).showCors, true);
  assert.deepEqual(requests, Array(3).fill(`${context.endpoint}/system_stats`));
});

test('no response, timeout and cancellation do not assert CORS or credentials as cause', async () => {
  const fetcher = async () => { throw new TypeError('offline'); };
  const report = await diagnose(fetcher);
  assert.match(report.conclusions.join(' '), /服务是否启动、端口/);
  assert.equal(comfyNeedsCorsHelp(report), false);
  assert.match((await explainComfyNetworkError(COMFY_LOCAL, { environment, fetcher })).message, /端口/);
  const controller = new AbortController();
  controller.abort();
  await explainComfyNetworkError(COMFY_LOCAL, { environment, signal: controller.signal, fetcher: () => assert.fail() });
  await explainComfyNetworkError(environment.location.origin, { environment, fetcher: () => assert.fail() });
  const timeout = await diagnose((_url, { signal }) => new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))), context, { timeout: 5 });
  assert.match(timeout.conclusions.join(' '), /超时/);
});

test('a public challenge followed by valid Bearer auth is successful, without exposing the supplied secret or private proxy path', async () => {
  const withKey = { ...context, auth: 'bearer', key: 'fixture-credential', endpoint: 'http://127.0.0.1:8188/private-route' };
  const report = await diagnose(async (_url, init) => init.headers.Authorization ? stats() : new Response(null, { status: 401 }), withKey);
  assert.match(report.checks[1].detail, /未携带令牌/);
  assert.match(report.conclusions.join(' '), /已验证/);
  assert.doesNotMatch(report.conclusions.join(' '), /被拒绝/);
  assert.doesNotMatch(formatNetworkDiagnostics(report), /private-route|fixture-credential|private-device/);
  const blocked = await diagnose(async (_url, init) => {
    if (init.headers.Authorization) throw new TypeError();
    return new Response(null, { status: 401 });
  }, withKey);
  assert.match(blocked.conclusions.join(' '), /预检/);
  assert.equal(comfyNeedsCorsHelp(blocked), true);
});

test('the offline ComfyUI answer is searchable by the symptom', () => {
  const rows = parseAnswers(readFileSync(new URL('./data/user-answers.md', import.meta.url), 'utf8'));
  assert.deepEqual(matchAnswers(rows, 'ComfyUI 跨域 8188').map(row => row.id), ['004']);
});
