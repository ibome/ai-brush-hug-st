import { passageLines } from '../chat-render.js';
import { selectedPassage } from '../chat-passage.js';
import { quickTheme } from './chat-quick.js';
import { icon, paintIcons } from '../icons.js';

// A single transient toolbar for the entire chat. It lives outside the message
// DOM so showing it cannot invalidate the user's selection or trigger rendering.
export function createPassageToolbar({ resolve, settings, submit, notice }) {
  let host, timer, pressed = false;
  const controller = new AbortController();
  const listen = (node, type, action, capture = false) => node?.addEventListener(type, action,
    { capture, passive: true, signal: controller.signal });
  const hide = () => { clearTimeout(timer); host?.remove(); host = null; pressed = false; };
  function show() {
    if (pressed) return;
    hide();
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !settings().enabled) return;
    const range = selection.getRangeAt(0);
    const start = range.startContainer;
    const root = (start.nodeType === 1 ? start : start.parentElement)?.closest('#chat .mes[mesid] .mes_text');
    if (!root || !root.contains(range.endContainer)) return;
    const entry = resolve(root);
    if (!entry) return;
    const rect = range.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop || 0, left = viewport?.offsetLeft || 0;
    const width = viewport?.width || innerWidth, height = viewport?.height || innerHeight;
    if ((!rect.width && !rect.height) || rect.bottom < top || rect.top > top + height) return;
    const options = settings();
    const rows = passageLines(root, range, options.triggerPrefix, options.triggerSuffix);
    if (!rows.length) return;
    const bar = document.createElement('div'); host = bar;
    bar.className = 'linghuashi-selection-tools'; quickTheme(bar, options.characterTheme);
    const shadow = bar.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>
      :host {position:fixed;z-index:2147483500;font:14px/1.4 system-ui,sans-serif;max-width:calc(100vw - 16px)}
      div {display:flex;gap:3px;align-items:center;background:var(--quick-bg);color:var(--quick-text);border:1px solid var(--quick-border);
        border-radius:15px;box-shadow:0 5px 22px #11182735;padding:4px;user-select:none;-webkit-user-select:none}
      button {font:inherit;color:inherit;cursor:pointer;border:0;border-radius:11px;display:flex;gap:5px;min-height:40px;
        align-items:center;justify-content:center;padding:6px 10px;background:none;touch-action:manipulation}
      button:first-child {background:var(--chat-accent);color:#fff;font-weight:600}
      button:hover {filter:brightness(.93)} svg {width:16px;height:16px;flex:none}
      @media(max-width:360px){button{padding:5px 7px} button:not(:last-child) svg{display:none}}
    </style><div role="group" aria-label="为选中内容配图">
      <button type="button" title="只画选中文字，参考出场角色档案">${icon('image-plus')}选段生图</button>
      <button type="button" title="先检查提示词再生成">${icon('pencil')}先编辑</button>
      <button type="button" aria-label="关闭选段工具">${icon('x')}</button></div>`;
    bar.addEventListener('pointerdown', () => { pressed = true; });
    bar.addEventListener('pointercancel', hide);
    bar.addEventListener('mousedown', (event) => event.preventDefault());
    const [draw, edit, close] = shadow.querySelectorAll('button');
    const run = (editor) => {
      if (!bar.isConnected) return;
      hide();
      if (resolve(root)?.binding.id !== entry.binding.id) { notice('当前回复已变化，请重新选择'); return; }
      try {
        const passage = selectedPassage(rows);
        selection.removeAllRanges();
        submit(entry, passage, editor);
      } catch (error) { notice(error.message); }
    };
    draw.onclick = () => run(false); edit.onclick = () => run(true); close.onclick = hide;
    document.body.append(bar); paintIcons(shadow);
    const size = bar.getBoundingClientRect();
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    bar.style.left = `${clamp((rect.left + rect.right - size.width) / 2, left + 8, left + width - size.width - 8)}px`;
    const y = rect.bottom + 26 + size.height < top + height ? rect.bottom + 22 : rect.top - size.height - 12;
    bar.style.top = `${clamp(y, top + 8, top + height - size.height - 8)}px`;
  }
  const schedule = () => { if (!pressed) { clearTimeout(timer); timer = setTimeout(show, 120); } };
  listen(document, 'selectionchange', schedule);
  listen(document, 'pointerdown', (event) => { if (host && !event.composedPath().includes(host)) hide(); }, true);
  listen(document, 'pointerup', (event) => {
    if (pressed && host && !event.composedPath().includes(host)) hide();
  }, true);
  listen(document, 'keydown', (event) => { if (event.key === 'Escape') hide(); });
  listen(window, 'scroll', () => { if (host) schedule(); }, true);
  listen(window, 'resize', hide);
  return { hide, destroy() { controller.abort(); hide(); } };
}
