import test from 'node:test';
import assert from 'node:assert/strict';
import { bindImageSlots, CHAT_SLOT_LIMIT } from './chat.js';
import { chatDrawingMode, createChatReplyPrompt, fixedReplyCount, replyTagPolicy, selectChatDrawingMode } from './chat-reply-prompt.js';
import { CHAT_REPLY_WORLDBOOK } from './data/chat-reply-prompt-worldbook.js';
import { requestSingleImage } from './single-image.js';

globalThis.window ||= { addEventListener() {} };
const { normalizeSettings, renderSettings } = await import('./ui/settings.js');
const { normalizeBackupConfig } = await import('./backup-config.js');
const { settingsResetPatch } = await import('./settings-reset.js');

function fixture(overrides = {}) {
  const state = { ...normalizeSettings(overrides), assistant: {}, connections: { novelai: { keyRef: 'fixture' } }, history: [] };
  const calls = [];
  const context = { chatId: 'local', characterId: 0, chat: [], setExtensionPrompt: (_, text) => calls.push(text) };
  const prompt = createChatReplyPrompt(() => context, () => state);
  return { state, context, calls, prompt };
}

test('pre-selector settings ignore stale tavern fields until the user explicitly changes modes', () => {
  const { state, prompt, calls } = fixture({ chatTagSource: 'tavern', chatReplyCount: '2' });
  state.settingsVersion = 1;
  assert.equal(chatDrawingMode(state), 'tags');
  assert.equal(fixedReplyCount(state), 0);
  prompt.start('normal');
  assert.deepEqual(calls, []);
  assert.doesNotMatch(renderSettings(state), /data-choice="chatReplyCount"/);
  assert.equal(chatDrawingMode({ ...state, assistant: { autoPrompt: true } }), 'assistant');
  selectChatDrawingMode(state, 'tavern');
  assert.equal(state.settingsVersion, 2);
  assert.equal(chatDrawingMode(state), 'tavern');
  assert.equal(fixedReplyCount(state), 2);
  prompt.start('normal');
  assert.equal(calls.length, 1);
  assert.equal(chatDrawingMode({ settingsVersion: 2, chatTagSource: 'tags' }), 'tags');
  assert.equal(chatDrawingMode({ settingsVersion: 2, chatTagSource: 'tavern' }), 'tavern');
});

test('old settings preserve the default prompt, custom format and original batch size', () => {
  const { state, prompt, calls } = fixture();
  assert.equal(state.chatReplyCount, 'auto');
  prompt.start('normal');
  assert.equal(calls[0] === CHAT_REPLY_WORLDBOOK, true);
  assert.equal(replyTagPolicy(state, { slot: 0 }, true), 'preset');
  state.triggerPrefix = '[draw]';
  prompt.start('regenerate');
  assert.match(calls.at(-1), /一个适合绘制的场景/);
});

test('fixed targets replace both stock quantity fields, including on reroll or swipe', () => {
  const { state, prompt, calls } = fixture();
  for (const n of [1, 2, 3, 4, 7, CHAT_SLOT_LIMIT]) {
    state.chatReplyCount = n > 4 ? 'custom' : String(n);
    state.chatReplyCustomCount = n;
    for (const type of ['normal', 'regenerate', 'swipe', 'continue']) {
      prompt.start(type);
      const text = calls.at(-1);
      assert.ok(text.includes(`恰好输出 ${n} 个配图标签`));
      assert.ok(text.includes(`{{setvar::图片总数::${n}}}`));
      assert.ok(!text.includes('至少包含{{getvar::图片总数}}') && !text.includes('图片总数::1~2'));
    }
  }
  state.chatReplyCount = 'auto';
  prompt.start('normal');
  assert.ok(calls.at(-1) === CHAT_REPLY_WORLDBOOK);
});

test('custom delimiters honor the chosen quantity and continuation does not duplicate existing tags', () => {
  const { context, prompt, calls } = fixture({ triggerPrefix: '[画]', triggerSuffix: '[/画]', chatReplyCount: '3' });
  prompt.start('normal');
  assert.match(calls.at(-1), /恰好输出 3 个配图标签.*\n.*\[画\].*\[\/画\]/);
  context.chat.push({ mes: '下雨了。[画]spring rain[/画]' });
  prompt.start('continue');
  assert.equal(calls.at(-1), '');
  assert.equal(calls.length, 2);
});

test('excess tags remain manual; fewer tags never produce duplicate jobs', async () => {
  const { state, context } = fixture({ chatReplyCount: '2' });
  const message = { mes: 'image###bridge### image###stream### image###rain###' };
  context.chat.push(message);
  const slots = await bindImageSlots(context, message);
  assert.deepEqual(slots.map(s => replyTagPolicy(state, s.binding, true)), ['single', 'single', 'manual']);
  assert.equal(replyTagPolicy(state, slots[2].binding, false), 'preset');
  assert.equal(replyTagPolicy(state, { slot: 6, kind: 'smart' }, true), 'preset');
  message.mes = 'image###rain###';
  assert.deepEqual((await bindImageSlots(context, message)).map(s => replyTagPolicy(state, s.binding, true)), ['single']);
});

test('worldbook and assistant modes hide the control, retain the selection and use their own budgets', () => {
  const { state, prompt, calls } = fixture({ chatReplyCount: 'custom', chatReplyCustomCount: 8 });
  const html = renderSettings(state);
  assert.equal(html.match(/data-choice="chatReplyCount"/g)?.length, 6);
  assert.match(html, /aria-label="自定义张数".*max="16".*value="8"/);
  for (const mode of ['tags', 'assistant']) {
    selectChatDrawingMode(state, mode);
    prompt.start('normal');
    assert.equal(calls.length, 0);
    assert.equal(replyTagPolicy(state, { slot: 9 }, true), 'preset');
    assert.doesNotMatch(renderSettings(state), /data-choice="chatReplyCount"/);
  }
  selectChatDrawingMode(state, 'tavern');
  assert.equal(fixedReplyCount(state), 8);
});

test('settings sanitize invalid counts, back up and reset without touching image presets', () => {
  for (const bad of [null, '', true, '7', 0, 1.5, -2, CHAT_SLOT_LIMIT + 1, Infinity, NaN, {}]) {
    const state = normalizeSettings({ chatReplyCount: 'custom', chatReplyCustomCount: bad });
    assert.equal(fixedReplyCount(state), 1);
  }
  assert.equal(normalizeSettings({ chatReplyCount: '15' }).chatReplyCount, 'auto');
  const { state } = fixture({ chatReplyCount: 'custom', chatReplyCustomCount: 11 });
  const saved = normalizeBackupConfig(state, ['general']);
  assert.equal(fixedReplyCount(saved), 11);
  const patch = settingsResetPatch(saved, ['general']);
  assert.equal(patch.chatReplyCount, 'auto');
  assert.equal(patch.chatReplyCustomCount, 1);
  assert.equal(patch.novelai, undefined);
});

test('one request per fixed slot overrides only the task batch, not saved settings or custom seed', () => {
  for (const [provider, key] of [['novelai', 'nSamples'], ['openai', 'n'], ['sdwebui', 'batch']]) {
    const saved = { provider, params: { [key]: 4, extra: '{"n_samples":4,"batch_count":3,"seed":21}' } };
    const task = structuredClone(saved);
    requestSingleImage(task);
    assert.equal(task.params[key], 1);
    assert.equal(saved.params[key], 4);
    if (provider === 'openai') assert.deepEqual(JSON.parse(task.params.extra), { n_samples: 1, batch_count: 1, seed: 21 });
  }
  const comfy = { provider: 'comfyui', config: { params: { batch: 4 }, mapping: {}, graph: { a: { inputs: { batch_size: 4 } } } } };
  assert.throws(() => requestSingleImage(structuredClone(comfy)), /ComfyUI/);
  comfy.config.mapping.batch = { node: 'a', input: 'batch_size' };
  requestSingleImage(comfy);
  assert.equal(comfy.config.params.batch, 1);
});
