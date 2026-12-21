import { RELEASE } from './release.js';
import { readBrowserCache, writeBrowserCache } from './browser-cache.js';
import { readLimited } from './generation.js';

const branch = 'codex/user-answers';
export const ANSWERS_PAGE = `${RELEASE.url}/blob/${branch}/README.md`;
const sources = [
  `https://api.github.com/repos/${RELEASE.repository}/contents/README.md?ref=${encodeURIComponent(branch)}`,
  `https://raw.githubusercontent.com/${RELEASE.repository}/refs/heads/${branch}/README.md`,
];
const cacheKey = 'linghuashi-public-answers-v1';
const maxBytes = 256 * 1024;
export const ANSWERS_INTERVAL = 15 * 60 * 1000;

// Only understand the small, text-only subset used by the public GitHub page.
// A malformed update must never replace the last readable copy.
export function parseAnswers(markdown) {
  const invalid = () => { throw new Error('问答页面格式无效'); };
  if (typeof markdown !== 'string' || markdown.length > maxBytes
    || new TextEncoder().encode(markdown).length > maxBytes) invalid();
  const lines = markdown.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.shift() !== '# 灵画师 · 用户解答') invalid();
  const rows = [], ids = new Set();
  let item;
  for (const line of lines) {
    if (line.length > 4000) invalid();
    const heading = /^## (\d{3,5}) (.{1,160})$/.exec(line);
    if (heading) {
      const [, id, title] = heading;
      if (ids.has(id) || rows.length >= 300) invalid();
      item = { id, title, question: '', blocks: [] };
      ids.add(id);
      rows.push(item);
      continue;
    }
    if (!item) invalid();
    if (!item.question && line.startsWith('> ')) item.question = line.slice(2).trim();
    else if (line.startsWith('### ')) item.blocks.push({ kind: 'heading', text: line.slice(4) });
    else if (/^[#>]/.test(line)) invalid();
    else {
      const step = /^(\d{1,2})\. (.+)$/.exec(line);
      item.blocks.push(step ? { kind: 'step', number: step[1], text: step[2] } : { kind: 'paragraph', text: line });
    }
    if (item.blocks.length > 100) invalid();
  }
  if (!rows.length || rows.some((row) => !row.question || !row.blocks.some((block) => block.kind !== 'heading'))) invalid();
  return rows;
}

export function matchAnswers(rows, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter((row) => {
    const text = [row.id, row.title, row.question, ...row.blocks.map((block) => block.text)].join('\n').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

async function fetchAnswers(request) {
  for (const url of sources) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await request(url, {
        headers: { Accept: 'application/vnd.github.raw+json' },
        cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) continue;
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(response, maxBytes));
      return { markdown, rows: parseAnswers(markdown) };
    } catch {
      // A network block or rate limit may only affect one of the two GitHub hosts.
    } finally { clearTimeout(timer); }
  }
  throw new Error('未能同步问答');
}

export function createAnswerFeed(bundled, { request = fetch, read = readBrowserCache, write = writeBrowserCache, now = Date.now } = {}) {
  let current = { markdown: bundled, rows: parseAnswers(bundled), source: 'builtin', checked: 0 };
  try {
    const cached = JSON.parse(read(cacheKey));
    if (cached?.checked > 0 && Number.isSafeInteger(cached.checked) && cached.checked <= now()) {
      current = { markdown: cached.markdown, rows: parseAnswers(cached.markdown), source: 'cache', checked: cached.checked };
    }
  } catch { /* The built-in entry is always available. */ }
  let pending, retryAt = 0;
  return {
    get current() { return current; },
    refresh(force = false) {
      if (pending) return pending;
      const age = now() - current.checked;
      if (!force && (retryAt > now() || current.checked && age >= 0 && age < ANSWERS_INTERVAL)) return null;
      pending = fetchAnswers(request).then(({ markdown, rows }) => {
        const checked = now();
        const saved = write(cacheKey, JSON.stringify({ markdown, checked }));
        current = { markdown, rows, checked, source: 'github', saved };
        retryAt = 0;
      }).catch(() => {
        current = { ...current, failed: true };
        retryAt = now() + 60000;
      }).finally(() => { pending = null; });
      return pending;
    },
  };
}
