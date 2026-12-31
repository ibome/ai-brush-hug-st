import bundled from '../data/user-answers.md?raw';
import { ANSWERS_PAGE, ANSWERS_INTERVAL, createAnswerFeed, matchAnswers } from '../user-answers.js';
import { escapeHtml as esc } from '../config.js';
import { icon, paintIcons } from '../icons.js';
import '../styles/answers.css';

// Remote text never supplies HTML, URLs, icons, action names or page routes.
function inline(text) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return esc(part);
    if (part.startsWith('**')) return `<strong>${esc(part.slice(2, -2))}</strong>`;
    const value = part.slice(1, -1);
    return value.includes(',') ? `<span class="answer-example"><code>${esc(value)}</code>
      <button type="button" data-copy-example aria-label="复制示例标签">${icon('copy')}复制</button></span>` : `<code>${esc(value)}</code>`;
  }).join('');
}

function answerHTML(row, open) {
  return `<details class="answer-item" data-answer-id="${row.id}" ${open ? 'open' : ''}>
    <summary><span class="answer-id">${row.id}</span><strong>${esc(row.title)}</strong>${icon('chevron-down')}</summary>
    <div class="answer-body">
      <blockquote>${esc(row.question)}</blockquote>
      ${row.blocks.map((block) => {
        if (block.kind === 'heading') return `<h2>${esc(block.text)}</h2>`;
        if (block.kind === 'step') return `<div class="answer-step"><span>${block.number}</span><p>${inline(block.text)}</p></div>`;
        return `<p>${inline(block.text)}</p>`;
      }).join('')}
      ${['001', '002'].includes(row.id) ? `<div class="answer-shortcuts">
        <button type="button" class="ui-button primary" data-page="characters">${icon('users-round')}打开角色档案</button>
        <button type="button" class="ui-button secondary" data-page="generate">${icon('wand-sparkles')}进入生图工坊</button>
      </div>` : row.id === '003' ? `<div class="answer-shortcuts">
        <button type="button" class="ui-button primary" data-guide-action="chat-settings">${icon('sliders-horizontal')}打开聊天配图设置</button>
      </div>` : row.id === '004' ? `<div class="answer-shortcuts">
        <button type="button" class="ui-button primary" data-page="connection">${icon('plug')}打开接口配置</button>
        <button type="button" class="ui-button secondary" data-page="debug">${icon('scan')}打开调试工具</button>
      </div>` : ''}
    </div>
  </details>`;
}

export class AnswersPanel {
  query = '';
  expanded = new Set();
  html() {
    if (!this.feed) {
      this.feed = createAnswerFeed(bundled);
      this.expanded.add(this.feed.current.rows[0].id);
    }
    return `<section class="answers-page" data-answers-root aria-label="用户解答">
      <div class="page-heading"><div><h1>用户解答</h1><p>来自大家的提问与操作示例</p></div>
        <div class="answer-actions">
          <a class="ui-button secondary" href="${ANSWERS_PAGE}" target="_blank" rel="noopener noreferrer">${icon('external-link')}GitHub 原文</a>
          <button class="ui-button secondary" type="button" data-answers-refresh>${icon('refresh-cw')}刷新问答</button>
        </div>
      </div>
      <label class="answer-search">${icon('search')}<input type="search" value="${esc(this.query)}" maxlength="120" placeholder="搜索问答，例如发色、参考图" aria-label="搜索用户解答"></label>
      <div class="answer-info"><span data-answers-count></span><span data-answers-status role="status"></span></div>
      <div data-answers-list>${this.list()}</div>
    </section>`;
  }
  list(rows = matchAnswers(this.feed.current.rows, this.query)) {
    this.count = rows.length;
    return rows.map((row) => answerHTML(row, this.expanded.has(row.id))).join('') ||
      `<div class="answer-empty"><p>没有找到匹配的问答，试试更短的关键词。</p>
        <button type="button" class="ui-button secondary" data-clear-search>查看全部</button></div>`;
  }
  status() {
    const { source, checked, failed, saved, rows } = this.feed.current;
    const time = checked ? new Date(checked).toLocaleString('zh-CN', { hour12: false }) : '';
    this.root.querySelector('[data-answers-count]').textContent = this.query.trim()
      ? `找到 ${this.count} / ${rows.length} 条` : `共 ${rows.length} 条`;
    this.root.querySelector('[data-answers-refresh]').disabled = this.busy;
    const label = this.root.querySelector('[data-answers-status]');
    label.textContent = this.busy ? '正在同步…'
      : failed ? `同步失败，显示${source === 'builtin' ? '内置问答' : '上次的问答'}`
      : source === 'builtin' ? '内置问答'
      : saved === false ? '已同步，当前设备无法缓存' : `${source === 'cache' ? '上次同步' : '已同步'} · ${time}`;
  }
  updateList(rows) {
    const list = this.root.querySelector('[data-answers-list]');
    list.innerHTML = this.list(rows);
    paintIcons(list);
    this.status();
  }
  async refresh(force = false) {
    if (this.busy || !this.root?.isConnected) return;
    const previous = this.feed.current;
    const pending = this.feed.refresh(force);
    if (!pending) return this.schedule();
    this.busy = true;
    this.status();
    await pending;
    this.busy = false;
    if (!this.root?.isConnected) return;
    this.schedule();
    if (previous.markdown === this.feed.current.markdown) return this.status();
    const rows = matchAnswers(this.feed.current.rows, this.query);
    if (rows.length && !rows.some((row) => this.expanded.has(row.id)) && this.expanded.size) {
      this.expanded.add(rows[0].id);
    }
    this.updateList(rows);
  }
  schedule() {
    clearTimeout(this.timer);
    if (!this.visible) return;
    const { failed, checked } = this.feed.current;
    const delay = failed ? ANSWERS_INTERVAL : Math.max(1000, checked + ANSWERS_INTERVAL - Date.now());
    this.timer = setTimeout(() => this.refresh(), delay);
  }
  bind(container) {
    this.observer?.disconnect();
    clearTimeout(this.timer);
    this.visible = false;
    const root = this.root = container.querySelector('[data-answers-root]');
    if (!root) return;
    const search = root.querySelector('input');
    const filter = () => {
      this.query = search.value;
      const rows = matchAnswers(this.feed.current.rows, this.query);
      if (rows.length) this.expanded.add(rows[0].id);
      this.updateList(rows);
    };
    search.addEventListener('input', filter);
    root.addEventListener('toggle', (event) => {
      const node = event.target;
      if (!node.dataset.answerId || !root.contains(node)) return;
      if (node.open) this.expanded.add(node.dataset.answerId);
      else this.expanded.delete(node.dataset.answerId);
    }, true);
    root.addEventListener('click', async (event) => {
      const target = event.target.closest('button');
      if (!target) return;
      if (target.hasAttribute('data-answers-refresh')) void this.refresh(true);
      if (target.hasAttribute('data-clear-search')) { search.value = ''; filter(); search.focus(); }
      if (target.hasAttribute('data-copy-example')) {
        const value = target.parentElement.querySelector('code').textContent;
        try { await navigator.clipboard.writeText(value); target.textContent = '已复制'; }
        catch { target.textContent = '请长按标签复制'; }
      }
    });
    this.status();
    // The Tavern can keep its iframe mounted and hidden while generating a reply.
    if (!globalThis.IntersectionObserver) { void this.refresh(); return; }
    this.observer = new IntersectionObserver(([entry]) => {
      if (root !== this.root) return;
      this.visible = entry.isIntersecting;
      if (this.visible) void this.refresh();
      else clearTimeout(this.timer);
    });
    this.observer.observe(root);
  }
}
