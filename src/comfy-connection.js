import { readLimited } from './generation.js';

export const COMFY_LOCAL = 'http://127.0.0.1:8188';
export const comfyLoopback = (host) => /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(host);
export const COMFY_OPAQUE = '浏览器收到响应但读不到内容，疑似跨域限制或重定向。无法确认地址是否正确，请先核对地址。';
export const COMFY_UNREACHABLE = '未取得 ComfyUI 响应。请在当前设备的浏览器打开服务地址，检查服务是否启动、端口和网络是否可达。';
export const COMFY_TIMEOUT = '等待 ComfyUI 超时。请检查服务、端口和网络；服务繁忙时可在「访问认证与连接选项」调长超时。';
export const COMFY_INVALID = '返回的不是 ComfyUI 系统信息。请检查是否填了网页地址、登录页或错误的反向代理路径。';

export function normalizeComfyEndpoint(value) {
  const raw = String(value ?? '').trim();
  let url;
  try { url = new URL(raw); } catch { throw new Error(`请输入完整服务地址，例如 ${COMFY_LOCAL}`); }
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\\?#\s]/.test(raw) || url.username || url.password) {
    throw new Error('服务地址需以 http:// 或 https:// 开头，不包含账号、空格、查询参数或片段');
  }
  return url.href.replace(/\/+$/, '');
}

// Suggestions never participate in request construction. A prefix can be a real proxy mount.
export function inspectComfyAddress(value, environment = globalThis) {
  const raw = String(value ?? '').trim();
  const missingScheme = /^(?:localhost|\[::1\]|(?:127|10)\.\d+\.\d+\.\d+|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+)(?::\d+)?(?:\/|$)/i.test(raw);
  let base;
  try { base = normalizeComfyEndpoint(missingScheme ? `http://${raw}` : raw); }
  catch (error) { return { invalid: raw ? error.message : '' }; }
  const url = new URL(base), page = environment.location || {};
  const local = comfyLoopback(url.hostname);
  const mobile = local && /Android|iPhone|iPad|Mobile/i.test(environment.navigator?.userAgent || '');
  const mixed = page.protocol === 'https:' && url.protocol === 'http:' && !local;
  const crossOrigin = page.origin && page.origin !== url.origin;
  const path = url.pathname.replace(/\/+$/, '');
  const prefix = path.replace(/(?:\/(?:system_stats|prompt|object_info|queue|history|view|index\.html))+$/i, '');
  let suggestion = '', hint = '';
  if (prefix !== path) {
    suggestion = url.origin + prefix;
    hint = '地址末尾像是单个接口或网页。插件会自动添加 /system_stats 等路径。';
  } else if (local && /^\/comfyui$/i.test(path)) {
    suggestion = url.origin;
    hint = '本机直连通常不需要 /comfyui。反向代理要求此前缀时请保留。';
  } else if (missingScheme) {
    suggestion = base;
    hint = '地址缺少协议。若是 HTTP 服务，可补上 http://。';
  } else if (url.origin === page.origin && !path) {
    hint = '这里填的是酒馆本身的地址。请确认 ComfyUI 的端口或反向代理前缀。';
  } else if (local && !url.port && !path) {
    hint = '请核对启动窗口显示的端口，本机常用 8188。';
  }
  return { base, suggestion, hint, mobile, mixed, crossOrigin };
}

// Only a serialized HTTP(S) origin is suitable for the copyable CLI argument.
export function comfyCorsArgument(origin) {
  try {
    const url = new URL(origin);
    if (!/^https?:$/.test(url.protocol) || !/^[a-z0-9.[\]:_-]+$/i.test(url.host)) return '';
    return `--enable-cors-header ${url.origin}`;
  } catch { return ''; }
}

export function comfyHttpHint(status) {
  if (status === 404 || status === 405) return `HTTP ${status}：找不到可用的 /system_stats 接口。请核对端口和服务根地址，反向代理需保留正确前缀。`;
  if (status === 401 || status === 403) return `HTTP ${status}：访问被拒绝，请检查「访问认证与连接选项」中的令牌和服务访问权限。`;
  if (status === 429) return 'HTTP 429：服务限制了请求频率，请稍后重试。';
  return `ComfyUI 返回 HTTP ${status}，请检查服务或反向代理日志。`;
}

export async function readComfyStats(response) {
  try {
    const data = JSON.parse(new TextDecoder().decode(await readLimited(response, 1024 * 1024)));
    if (data?.system && typeof data.system === 'object' && !Array.isArray(data.system) && Array.isArray(data.devices)) return data;
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    // JSON.parse errors can contain a slice of the response. Never surface it in logs or UI.
    void response.body?.cancel().catch(() => {});
  }
  throw new Error(COMFY_INVALID);
}
