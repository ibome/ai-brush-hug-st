import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANSWERS_INTERVAL, ANSWERS_PAGE, createAnswerFeed, matchAnswers, parseAnswers } from './user-answers.js';
import { navigation } from './ui/sample-data.js';

const bundled = readFileSync(new URL('./data/user-answers.md', import.meta.url), 'utf8');
const count = parseAnswers(bundled).length;
const next = `${bundled}\n## 99001 测试另一条问题\n\n> 换设备后在哪里找？\n\n### 先检查\n\n查看 **ABC** 设置。\n`;
function fixture() {
  const state = { time: 1800000000000, cache: null, calls: [], answer: next };
  state.open = () => createAnswerFeed(bundled, {
    now: () => state.time, read: () => state.cache,
    write: (key, value) => { state.cache = value; return true; },
    request: async (url, init) => {
      state.calls.push({ url, init });
      if (state.answer instanceof Error) throw state.answer;
      return new Response(state.answer);
    },
  });
  return state;
}

test('the public Q&A replaces the reader with a useful, searchable offline entry', () => {
  assert.equal(navigation.find((item) => item.id === 'reader'), undefined);
  assert.equal(navigation.find((item) => item.id === 'answers').title, '用户解答');
  const [row] = parseAnswers(bundled);
  assert.equal(row.id, '001');
  assert.match(row.question, /黑发/);
  for (const term of ['锁定固定外貌', '锁定所选服装', '保存并加入出场', '当前聊天', '人物参考 · V4.5', '文生图']) {
    assert.deepEqual(matchAnswers([row], term), [row]);
  }
  const rows = parseAnswers(next.replaceAll('\n', '\r\n'));
  assert.deepEqual(matchAnswers(rows, '换设备 abc').map((row) => row.id), ['99001']);
  for (const terms of ['角色卡 搜索', '严格提取 智能补全', '角色世界书 预览资料', '没有可读取的设定']) {
    assert.ok(matchAnswers(rows, terms).some(row => row.id === '002'));
  }
  for (const term of ['聊天 图片数量', '自定义 1～16', '世界书标签 画面数']) {
    assert.ok(matchAnswers(rows, term).some(row => row.id === '003'));
  }
  assert.deepEqual(matchAnswers(rows, '没有匹配'), []);
  assert.equal(matchAnswers(rows, '  ').length, count + 1);
});

test('invalid, truncated, duplicate and oversized documents never replace answers', () => {
  for (const text of ['', '<html>blocked</html>', '# 灵画师 · 用户解答', `${next}\n## 99002 未写完`,
    next.replace('## 99001', '## 001'), next.replace('> 换设备', '换设备'), `${next}\n## 问题`,
    `${next}\n${'太长'.repeat(2100)}`, `${next}\n${('字'.repeat(3000) + '\n').repeat(35)}`]) {
    assert.throws(() => parseAnswers(text));
  }
});

test('requests are anonymous, on demand, coalesced and use only the answer branch', async () => {
  const state = fixture(), feed = state.open();
  assert.equal(state.calls.length, 0);
  assert.equal(feed.current.source, 'builtin');
  const loading = feed.refresh();
  assert.equal(feed.refresh(true), loading);
  await loading;
  assert.equal(feed.current.rows.length, count + 1);
  assert.equal(state.calls.length, 1);
  const { url, init } = state.calls[0];
  assert.equal(new URL(url).searchParams.get('ref'), 'codex/user-answers');
  assert.match(ANSWERS_PAGE, /\/blob\/codex\/user-answers\/README\.md$/);
  assert.equal(new URL(url).host, 'api.github.com');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.redirect, 'error');
  assert.equal(init.body, undefined);
  assert.deepEqual(Object.keys(init.headers), ['Accept']);
  const reopened = state.open();
  assert.equal(reopened.current.source, 'cache');
  assert.equal(reopened.current.rows.length, count + 1);
  assert.equal(reopened.refresh(), null);
  await reopened.refresh(true);
  state.time += ANSWERS_INTERVAL;
  await reopened.refresh();
  assert.equal(state.calls.length, 3);
});

test('offline, malformed and oversized updates keep the last good page and allow retry', async () => {
  const state = fixture(), feed = state.open();
  await feed.refresh();
  const valid = state.cache;
  for (const answer of [new Error('offline'), '<html>unavailable</html>', 'x'.repeat(262145)]) {
    state.answer = answer;
    await feed.refresh(true);
    assert.equal(feed.current.failed, true);
    assert.equal(feed.current.rows.length, count + 1);
    assert.equal(feed.refresh(), null);
    assert.equal(state.cache, valid);
  }
  state.answer = bundled;
  await feed.refresh(true);
  assert.equal(feed.current.rows.length, count);
  assert.ok(!feed.current.failed);
});

test('a broken cache, unavailable local storage and a throttled first host do not block the page', async () => {
  const seen = [];
  const feed = createAnswerFeed(bundled, {
    read: () => '{oops', write: () => false, request: async (url) => {
      seen.push(new URL(url).hostname);
      return seen.length === 1 ? new Response(null, { status: 429 }) : new Response(next);
    },
  });
  assert.equal(feed.current.source, 'builtin');
  await feed.refresh();
  assert.deepEqual(seen, ['api.github.com', 'raw.githubusercontent.com']);
  assert.equal(feed.current.saved, false);
  assert.equal(feed.current.rows.length, count + 1);
});
